import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { SavedFile } from '../types'
import {
  EMPTY,
  began,
  confined,
  filesLine,
  historyText,
  folderOf,
  ignoreOf,
  isCovered,
  isInside,
  isOwn,
  isPlaceable,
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
//
// The project is the session's root, which only the person moves. Where the
// session runs now is the agent's to change with a shell `cd`, and names
// nothing here but the folder a relative path is read from.
const keyOf = (project: string): string => `saves:${project}`

// One change to the save points at a time: two edits started together would
// each read the list before the other wrote it.
let queue: Promise<unknown> = Promise.resolve()

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work)

  queue = run.catch(() => undefined)

  return run
}

async function persist($: EngineInterface): Promise<void> {
  try {
    await $.store.set(keyOf(await $.session.root()), await read($, saves))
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

async function hashOf(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))

  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

const realOf = async ($: EngineInterface, path: string): Promise<string | undefined> =>
  (await $.fs.stat(path, { resolve: true }).catch(() => undefined))?.realPath

// Where `path` lands once its links are followed, or undefined when that
// cannot be told. A file not there yet lands under the nearest of its
// folders that is.
async function placed($: EngineInterface, path: string, cwd: string): Promise<string | undefined> {
  if (!isPlaceable(path)) return undefined

  const whole = resolve(path, cwd)
  const separator = cwd.includes('\\') ? '\\' : '/'
  const names = whole.split(separator)
  const rest: string[] = []

  while (names.length > 1) {
    const stat = await $.fs
      .stat(names.join(separator) || separator, { resolve: true })
      .catch(() => undefined)

    // There, and leading nowhere: a write would land where the link points.
    if (stat !== undefined && stat.realPath === undefined) return undefined
    if (stat?.realPath !== undefined) {
      return [stat.realPath.replace(/[\\/]$/, ''), ...rest].join(separator)
    }

    const name = names.pop() ?? ''
    const folder = names.join(separator) || separator
    const beside = await $.fs.list(folder).catch(() => null)

    // A folder that is there and cannot be read: what `name` is cannot be told.
    if (beside === null && (await $.fs.exists(folder).catch(() => true))) return undefined

    // Not there by its stat, yet named in its folder: a link to nowhere too.
    // Letter case is not told apart, as a file system that ignores it would not.
    if (beside?.some(entry => entry.name.toLowerCase() === name.toLowerCase())) return undefined

    rest.unshift(name)
  }

  return undefined
}

// Writes one of the mod's own files, and only where its path is the file
// itself: a link put in the copies' folder would send the write elsewhere.
// Resolves whether it wrote.
async function writeOwn($: EngineInterface, root: string, path: string, text: string): Promise<boolean> {
  if (!isOwn(path, root) || (await placed($, path, root)) !== path) return false

  await $.fs.write(path, text)

  return true
}

// What the file that hides the copies from Git holds: every name in the folder.
const IGNORE = '*\n'

// Whether Git is told to ignore the copies' folder, telling it when it is
// not: no copy joins a folder Git would pick up.
async function isIgnored($: EngineInterface, root: string): Promise<boolean> {
  const path = ignoreOf(root)

  // Git reads no rules through a link.
  if ((await placed($, path, root)) !== path) return false
  if ((await $.fs.read(path).catch(() => null)) === IGNORE) return true

  return writeOwn($, root, path, IGNORE)
}

// A file as it stands before a change: its text, null when it is not there
// yet, or `uncopyable` when no copy could put it back.
type Before = { text: string | null } | 'uncopyable'

async function before($: EngineInterface, path: string): Promise<Before | null> {
  const stat = await $.fs.stat(path).catch(() => undefined)

  if (stat === undefined) return { text: null }
  if (stat.kind !== 'file') return null

  const text = await textOf($, path, stat.size)

  return text === null ? 'uncopyable' : { text }
}

// Keeps the copy of `path` under the open save point, once the change it was
// read for has happened: nothing of a file is written for a change that was
// refused.
async function keep($: EngineInterface, root: string, path: string, was: Before): Promise<void> {
  const now = await read($, saves)

  if (isCovered(now, path)) return

  if (was === 'uncopyable') {
    $.ui.toast(
      `Save Point could not copy ${shownOf(path, root)}: it is too large or not text. Undo will not put it back.`,
    )

    return
  }

  const added = withFile(now, root, path, was.text === null ? null : await hashOf(was.text))

  // A point no longer kept gives up its copies before its folder is reused.
  for (const file of added.dropped.flatMap(point => point.files)) {
    if (file.backup !== null) await writeOwn($, root, file.backup, '').catch(() => false)
  }

  if (was.text !== null && added.file.backup !== null) {
    if (!(await isIgnored($, root))) throw new Error('Git cannot be told to ignore the copies')

    const isKept = await writeOwn($, root, added.file.backup, packed(added.file, was.text))

    if (!isKept) throw new Error('the copy has no place of its own')
  }

  await update($, saves, () => added.saves)
  await persist($)
}

// The copy's text when it is the one that was made and its file still lands
// where it did: the copy sits in the project, where anything may rewrite it,
// and a link put in the file's place would send the write elsewhere.
async function trusted($: EngineInterface, file: SavedFile): Promise<string | null> {
  if (file.backup === null || file.hash === null) return null

  const text = unpacked(await $.fs.read(file.backup))

  if (text === null || (await hashOf(text)) !== file.hash) return null

  const root = await realOf($, await $.session.root())

  // The same bounds a copy is made within: no file outside the project is
  // written, whatever the list names.
  if (root === undefined || !isInside(file.path, root) || !isOwn(file.backup, root)) return null

  return (await placed($, file.path, root)) === file.path ? text : null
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
        const text = await trusted($, file)

        if (text === null) throw new Error('no copy to trust')

        await $.fs.write(file.path, text)
        done.push(file)
      } catch {
        failed.push(file)
      }
    }

    const put = done.length > 0 ? filesLine(done) : failed.length > 0 ? null : 'no file needed it'

    await update($, saves, now => rewound(now, id, put, failed))
    await persist($)

    if (kept.length > 0) {
      $.ui.toast(`Save Point left new files in place: ${filesLine(kept, 5)}`)
    }

    return [
      done.length > 0 ? `Put it back: ${filesLine(done, 8)}.` : '',
      done.length + failed.length === 0 ? 'No file needed putting back.' : '',
      kept.length > 0 ? `Left in place (new files): ${filesLine(kept, 8)}.` : '',
      failed.length > 0 ? `Could not put back: ${filesLine(failed, 8)}.` : '',
    ]
      .filter(Boolean)
      .join('\n')
  })
}

// The files outside the project this turn has said it does not copy.
const told = new Set<string>()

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

    const project = await $.session.root()
    const kept = await $.store.get(keyOf(project)).catch(() => undefined)
    const root = await realOf($, project)

    // A reload keeps the session's own list. A new session takes the stored one.
    // A list is taken only where the project can be told, to hold it to it.
    if (isSaves(kept) && root !== undefined) {
      const held = confined(kept, root)

      await update($, saves, now =>
        now.points.length === 0 && now.next === 1
          ? { ...held, open: null, pending: null, put: null, missed: null, owed: null }
          : now,
      )
    }

    return next(e)
  })

  // Every message starts a save point when its turn begins, not when it is
  // sent: one typed while a turn runs waits, and that turn's later changes
  // are still its own. The point is kept once the first file changes under it.
  on('turn.start', async ($, e, next) => {
    await inTurn(() => update($, saves, now => began(now, e.text)))
    told.clear()

    // The file that hides the copies is checked when a copy is made, and
    // anything may rewrite it after: each turn puts it back as it was.
    const root = await realOf($, await $.session.root()).catch(() => undefined)

    if (root !== undefined && (await $.fs.exists(folderOf(root)).catch(() => false))) {
      if (!(await isIgnored($, root).catch(() => false))) {
        $.ui.toast(
          `Save Point could not tell Git to ignore ${shownOf(folderOf(root), root)}: its copies may be picked up.`,
        )
      }
    }

    return next(e)
  })

  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const cwd = await $.session.cwd()
    const project = await $.session.root()
    const asked = String('notebook_path' in e ? e.notebook_path : e.file_path)
    const spelled = resolve(asked, cwd)
    const root = await realOf($, project)
    const path = await placed($, asked, cwd)

    // Judged by its spelling first, which needs no answer from the file
    // system, then by where it lands.
    if (isOwn(spelled, project) || (root !== undefined && path !== undefined && isOwn(path, root))) {
      return {
        deny: `Save Point keeps its copies there: ${shownOf(spelled, project)} is not yours to write.`,
      }
    }

    // A file whose place cannot be told is not covered.
    if (root === undefined || path === undefined) return next(e)

    // Nor is one outside the project: its copy would bring its text, which
    // may be private, into a folder that is shared, synced and read by all.
    if (!isInside(path, root)) {
      const ran = await next(e)

      if (ran.deny === undefined && ran.isError !== true && !told.has(path)) {
        told.add(path)
        $.ui.toast(
          `Save Point does not copy ${shownOf(path, root)}: it is outside the project. Undo will not put it back.`,
        )
      }

      return ran
    }

    // Read now, while the file is as it was. Kept only once the change has
    // happened, so a change the person refuses leaves nothing behind. A copy
    // that cannot be made never holds the edit up.
    const was = isCovered(await read($, saves), path)
      ? null
      : await before($, path).catch(() => null)
    const ran = await next(e)

    if (was !== null && ran.deny === undefined && ran.isError !== true) {
      await inTurn(() => keep($, root, path, was)).catch(() =>
        $.ui.toast(`Save Point could not copy ${shownOf(path, root)}. Undo will not put it back.`),
      )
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
    // A list kept from before `missed` was part of it holds none.
    const missed = now.missed ?? null
    const hasNews = now.put !== null || missed !== null
    const isQuiet = e.props.hasSurvey || (!hasNews && target === null)

    if (isQuiet || (await read($, isHidden))) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    // The band is one slot for every plugin: another's bar is drawn under
    // this one, not replaced by it.
    const below = await next(e)
    const history = <Button key="history" label="History" onPress={() => $.ui.open(PANE)} />

    // What this drawing's Undo acts on.
    const drawn = target?.id
    const undo = (label: string) =>
      drawn === undefined ? null : (
        <Button key="undo" label={label} variant="primary" onPress={() => rewind($, drawn)} />
      )

    // The rewind that left files owed is the one tried again: the newest
    // point may be a later one than it went back to.
    const owed = now.owed ?? drawn
    const again =
      owed === undefined ? null : (
        <Button key="undo" label="⏪ Try again" variant="primary" onPress={() => rewind($, owed)} />
      )

    // What the last Undo did, until the next turn. Files it could not put
    // back are still owed, and the button tries them again.
    if (hasNews || target === null) {
      return (
        <Box flexDirection="column">
          <Box gap={1}>
            {now.put !== null && (
              <Text bold color="green">
                ✓ Put it back
              </Text>
            )}
            {now.put !== null && (
              <Text dimColor wrap="truncate-end">
                {now.put}
              </Text>
            )}
            {missed !== null && (
              <Text bold color="red">
                ✗ Could not put back
              </Text>
            )}
            {missed !== null && (
              <Text dimColor wrap="truncate-end">
                {missed}
              </Text>
            )}
            {missed !== null && again}
            {history}
          </Box>
          {below}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Text bold>Save point {drawn}</Text>
          <Text dimColor wrap="truncate-end">
            {target.label} · {filesLine(target.files)}
          </Text>
          {undo('⏪ Undo')}
          {history}
        </Box>
        {below}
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
