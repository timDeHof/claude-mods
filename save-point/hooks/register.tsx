import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { SavedFile } from '../types'
import {
  EMPTY,
  began,
  filesLine,
  historyText,
  ignoreOf,
  isCovered,
  isOwn,
  isSaves,
  packed,
  resolve,
  rewindPlan,
  rewound,
  shownOf,
  targetOf,
  titleOf,
  unpacked,
  withFile,
  withoutFile,
} from './core'

const PANE = { id: 'save-point', title: 'History' } as const

const saves = atom({ plugin: 'save-point', key: 'saves' } as const, EMPTY)
const isHidden = atom({ plugin: 'save-point', key: 'isHidden' } as const, false)

const USAGE = [
  '/undo              put back the files of the newest save point',
  '/savepoints        list the save points and open the History panel',
  '/savepoints hide   hide the bar',
  '/savepoints show   show the bar',
].join('\n')

// The origins that are the person's own gesture: Enter at the prompt, the
// Remote Control bridge, and the host's own turn under `claude -p`.
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk'])

// The save points outlive the session in the host's store, one list per
// project. Not in the project: a list a repository shipped would name the
// files an Undo writes.
const keyOf = (cwd: string): string => `saves:${cwd}`

// One change to the save points at a time: two edits started together would
// each read the list before the other wrote it.
let queue: Promise<unknown> = Promise.resolve()

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work)

  queue = run.catch(() => undefined)

  return run
}

async function persist($: EngineInterface, cwd: string): Promise<void> {
  try {
    await $.store.set(keyOf(cwd), await read($, saves))
  } catch {
    // The store is full or absent: the save points last for the session.
  }
}

// The file's text when a copy of it can put the same bytes back, else null: a
// file over what one read takes, or one that is not text.
async function textOf($: EngineInterface, path: string, size: number): Promise<string | null> {
  try {
    const text = await $.fs.read(path)
    const bytes = new TextEncoder().encode(text).length

    if (bytes === size) return text

    // A read that dropped the byte-order mark the file opens with.
    return bytes + 3 === size ? `﻿${text}` : null
  } catch {
    return null
  }
}

// Copies `path` as it stands, before its first change under the open save
// point. Resolves the point's id when the file joined it, else null.
async function keep($: EngineInterface, cwd: string, path: string): Promise<number | null> {
  const now = await read($, saves)

  if (isCovered(now, path)) return null

  const stat = await $.fs.stat(path).catch(() => undefined)

  if (stat !== undefined && stat.kind !== 'file') return null

  const text = stat === undefined ? null : await textOf($, path, stat.size)

  if (stat !== undefined && text === null) {
    $.ui.toast(
      `Save Point could not copy ${shownOf(path, cwd)}: it is too large or not text. Undo will not put it back.`,
    )

    return null
  }

  const added = withFile(now, cwd, path, text === null)

  // A point no longer kept gives up its copies before its folder is reused.
  for (const file of added.dropped.flatMap(point => point.files)) {
    if (file.backup !== null) await $.fs.write(file.backup, '').catch(() => undefined)
  }

  if (text !== null && added.file.backup !== null) {
    if (!(await $.fs.exists(ignoreOf(cwd)))) await $.fs.write(ignoreOf(cwd), '*\n')

    await $.fs.write(added.file.backup, packed(added.file, text))
  }

  await update($, saves, () => added.saves)
  await persist($, cwd)

  return added.saves.open
}

// Puts back every file changed since save point `id` started, and says what
// it did. Files that were new are left where they are, and a toast names them.
function rewind($: EngineInterface, id: number): Promise<string> {
  return inTurn(async () => {
    const { restore, kept } = rewindPlan(await read($, saves), id)

    if (restore.length + kept.length === 0) return 'Nothing to undo.'

    const done: SavedFile[] = []
    const failed: SavedFile[] = []

    for (const file of restore) {
      try {
        const text = file.backup === null ? null : unpacked(await $.fs.read(file.backup))

        if (text === null) throw new Error('no copy')

        await $.fs.write(file.path, text)
        done.push(file)
      } catch {
        failed.push(file)
      }
    }

    const put = done.length === 0 ? 'no file needed putting back' : filesLine(done)

    await update($, saves, now => rewound(now, id, put))
    await persist($, await $.session.cwd())

    if (kept.length > 0) {
      $.ui.toast(`Save Point left new files in place: ${filesLine(kept, 5)}`)
    }

    return [
      done.length > 0 ? `Put it back: ${filesLine(done, 8)}.` : 'No file needed putting back.',
      kept.length > 0 ? `Left in place (new files): ${filesLine(kept, 8)}.` : '',
      failed.length > 0 ? `Could not put back: ${filesLine(failed, 8)}.` : '',
    ]
      .filter(Boolean)
      .join('\n')
  })
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'undo',
      description: 'Put back the files of the newest save point',
    })
    await $.command.register({
      name: 'savepoints',
      description: 'List the save points, or hide or show the bar',
      argumentHint: '[hide | show]',
    })

    const kept = await $.store.get(keyOf(await $.session.cwd())).catch(() => undefined)

    // A reload keeps the session's own list. A new session takes the stored one.
    if (isSaves(kept)) {
      await update($, saves, now =>
        now.points.length === 0 && now.next === 1
          ? { ...kept, open: null, pending: null, put: null }
          : now,
      )
    }

    return next(e)
  })

  // Every message the person sends starts a save point. It is kept once the
  // first file changes under it.
  on('prompt.submit', async ($, e, next) => {
    if (PERSON.has(e.origin.kind) && !e.text.trimStart().startsWith('/')) {
      await inTurn(() => update($, saves, now => began(now, e.text)))
    }

    return next(e)
  })

  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const cwd = await $.session.cwd()
    const path = resolve(String('notebook_path' in e ? e.notebook_path : e.file_path), cwd)

    if (isOwn(path, cwd)) return next(e)

    // A copy that cannot be made never holds the edit up.
    const id = await inTurn(() => keep($, cwd, path)).catch(() => null)
    const ran = await next(e)

    if (id !== null && (ran.deny !== undefined || ran.isError === true)) {
      await inTurn(async () => {
        await update($, saves, now => withoutFile(now, id, path))
        await persist($, cwd)
      })
    }

    return ran
  })

  on('command.run', { command: 'undo' }, async ($, e) => {
    // Undo writes files: the model, a peer session or another plugin may not.
    if (!PERSON.has(e.origin.kind)) return { text: 'Only the person can undo.' }

    const target = targetOf(await read($, saves))

    if (target === null) return { text: 'Nothing to undo.' }

    return {
      text: await rewind($, target.id),
      context: [
        'The person used /undo: files you changed were put back as they were before. Read a file again before you edit it.',
      ],
    }
  })

  on('command.run', { command: 'savepoints' }, async ($, e) => {
    const wanted = e.args.trim().toLowerCase()

    if (wanted === 'hide' || wanted === 'show') {
      await update($, isHidden, () => wanted === 'hide')

      return { text: `Save Point bar ${wanted === 'hide' ? 'hidden' : 'shown'}.` }
    }

    if (wanted !== '') return { text: USAGE }

    try {
      await $.ui.open(PANE)
    } catch {
      // Nothing draws a pane here.
    }

    return { text: historyText(await read($, saves)) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, saves)
    const target = targetOf(now)
    const isQuiet = e.props.hasSurvey || (now.put === null && target === null)

    if (isQuiet || (await read($, isHidden))) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    const history = <Button key="history" label="History" onPress={() => $.ui.open(PANE)} />

    if (now.put !== null || target === null) {
      return (
        <Box gap={1}>
          <Text bold color="green">
            ✓ Put it back
          </Text>
          <Text dimColor wrap="truncate-end">
            {now.put}
          </Text>
          {history}
        </Box>
      )
    }

    // What this drawing's Undo acts on.
    const drawn = target.id

    return (
      <Box gap={1}>
        <Text bold>Save point {drawn}</Text>
        <Text dimColor wrap="truncate-end">
          {target.label} · {filesLine(target.files)}
        </Text>
        <Button key="undo" label="⏪ Undo" variant="primary" onPress={() => rewind($, drawn)} />
        {history}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: 'save-point' }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const now = await read($, saves)

    if (now.points.length === 0) {
      return (
        <Box flexDirection="column" padding={1}>
          <Text dimColor>No save points yet. One starts when a file is first changed.</Text>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1} padding={1}>
        {now.points.toReversed().map(point => (
          <Box flexDirection="column">
            <Box gap={1}>
              <Text bold dimColor={point.isUndone}>
                {titleOf(point)}
              </Text>
              {point.isUndone && <Text dimColor>put back</Text>}
            </Box>
            <Text dimColor>{filesLine(point.files, 6)}</Text>
            {!point.isUndone && (
              <Box>
                <Button
                  key={`rewind-${point.id}`}
                  label="Rewind to here"
                  onPress={() => rewind($, point.id)}
                />
              </Box>
            )}
          </Box>
        ))}
      </Box>
    )
  })
}
