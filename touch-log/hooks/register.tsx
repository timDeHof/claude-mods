import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Touch, TouchLog } from '../types'
import {
  MOST_LOGS,
  RECORD_TOOL,
  appended,
  countsOf,
  dateOf,
  diffOf,
  emptyLog,
  exportText,
  flagText,
  flagged,
  inputOf,
  keyOf,
  lastEntryIn,
  logIn,
  openFileOf,
  outwardOf,
  parseGiven,
  plain,
  rangeText,
  resolve,
  savedAtOf,
  shownOf,
  toFlagOf,
  touchLine,
  uncoveredOf,
  withDiff,
  withRecord,
  withTouch,
} from './touches'

const PANE = 'touches'
const PANE_TITLE = 'Touches'
// A file larger than this gets no copy, so its touch shows no diff.
const MOST_BYTES = 1_000_000
// The origins that are the person's own gesture: Enter at the prompt, the
// Remote Control bridge, and the host's own turn under `claude -p`.
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk'])
const USAGE = [
  '/touches                 list the records and the touches without one',
  '/touches export <path>   append the records to <path> as a work log',
].join('\n')

const log = atom({ plugin: 'touch-log', key: 'log' } as const, emptyLog('', ''))
const snapshots = atom({ plugin: 'touch-log', key: 'snapshots' } as const, {} as Record<string, string | null>)

// One change to the log at a time: two tool calls finishing together would
// each read the log before the other wrote it.
let queue: Promise<unknown> = Promise.resolve()

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work, work)

  queue = run.catch(() => undefined)

  return run
}

// Whether the log is saved as it changes. Off until the session's start has
// looked for a saved one, so a log that was not loaded is never written over.
let isSaving = false
// Whether the person has been told that saving fails, since it last worked.
let isWarned = false

// `$.state` ends with the process, so each change is saved to the store too.
async function save($: EngineInterface, change: (last: TouchLog) => TouchLog): Promise<TouchLog> {
  const sessionId = isSaving ? await $.session.id() : ''

  // The log keeps the session it has: the process can go on under another one
  // with no start, and that one's saved log is not this one. After a /clear
  // the log has none, and its first change names it.
  const saved = await update($, log, last => {
    const next = change(last)

    return next.sessionId === '' ? { ...next, sessionId } : next
  })

  if (!isSaving) return saved

  try {
    await $.store.set(keyOf(saved.sessionId), { savedAt: await $.clock.now(), log: saved })
    isWarned = false
  } catch {
    if (!isWarned) $.ui.toast('Touch Log could not save the log. Run /touches export <path> before you restart.')
    isWarned = true
  }

  return saved
}

// Removes the logs saved longest ago, and never the session's own.
async function dropOldLogs($: EngineInterface, sessionId: string): Promise<void> {
  const others: { key: string; savedAt: number }[] = []

  for (const key of await $.store.keys()) {
    if (!key.startsWith(keyOf('')) || key === keyOf(sessionId)) continue
    others.push({ key, savedAt: savedAtOf(await $.store.get(key)) })
  }
  others.sort((one, other) => other.savedAt - one.savedAt)

  for (const { key } of others.slice(MOST_LOGS - 1)) await $.store.delete(key)
}

const sizeOf = (text: string): number => new TextEncoder().encode(text).length

// The file's text when it is text a write can put back whole, else undefined.
// Null: the file is not there.
async function textOf($: EngineInterface, path: string): Promise<string | null | undefined> {
  const stat = await $.fs.stat(path).catch(() => undefined)

  if (stat === undefined) return null
  if (stat.kind !== 'file' || stat.size > MOST_BYTES) return undefined

  const text = await $.fs.read(path).catch(() => undefined)

  if (typeof text !== 'string') return undefined

  // A read that dropped the byte-order mark the file opens with.
  if (sizeOf(text) + 3 === stat.size) return `﻿${text}`

  return sizeOf(text) === stat.size ? text : undefined
}

// Diffs the file against the copy its touch took before its first change.
async function rediff($: EngineInterface, touch: number, path: string): Promise<void> {
  const copies = await read($, snapshots)
  const key = String(touch)
  const now = key in copies ? await textOf($, path) : undefined
  const diff = now === undefined || !(key in copies) ? null : diffOf(copies[key] ?? null, now ?? '')

  await save($, last => withDiff(last, touch, diff))
}

async function exportTo($: EngineInterface, asked: string): Promise<string> {
  const shown = await read($, log)

  if (shown.records.length === 0) return 'Nothing to export: no change has a record yet.'

  let path = asked.trim().replace(/^(['"])(.*)\1$/, '$2')

  if (path === '~' || path.startsWith('~/')) {
    const home = await $.env.get('HOME')

    if (home === undefined || home === '') return 'Nothing was written: HOME is not set, so ~ cannot be read.'
    path = `${home}${path.slice(1)}`
  }
  path = resolve(path, await $.session.cwd())

  // Read whole, or not written: an append must keep every byte already there.
  const existing = await textOf($, path)

  if (existing === undefined) return `Nothing was written: ${path} is not a text file that can be read whole.`

  const before = existing ?? ''

  await $.fs.write(path, appended(before, exportText(shown, dateOf(await $.clock.now()), before)))

  const start = lastEntryIn(before)

  return `Appended ${rangeText(start + 1, start + shown.records.length)} to ${path}.`
}

const summaryOf = (shown: TouchLog): string => {
  const loose = uncoveredOf(shown).length

  return `${shown.records.length} ${shown.records.length === 1 ? 'record' : 'records'} · ${shown.touches.length} ${shown.touches.length === 1 ? 'touch' : 'touches'} · ${loose} without a record`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'touches',
      description: 'List what the agent changed this session, or append it to a work log',
      argumentHint: '[export <path>]',
    })
    await $.tool.register({
      name: 'record_touch',
      description:
        'Writes up one logical change you made, for the user to review and add to a work log. ' +
        'The session tracks every touch: each file you change, and each outward action (a git ' +
        'commit or push; creating, editing, commenting on, merging, closing or readying a GitHub ' +
        'PR or issue, gh api writes included; sending a message or email; publishing or deleting ' +
        'an artifact; creating, updating or deleting a remote document). Call this once per ' +
        'logical change, as soon as it is done and before your turn ends: one call covers every ' +
        'touch that serves the same purpose. Do not call it for reads. File diffs are captured ' +
        'for you. For an outward action, state before and after: what was there, and what is ' +
        'there now (the PR number, the commit, the message sent).',
      inputSchema: {
        type: 'object',
        properties: {
          title: { type: 'string', description: 'What changed, in one line.' },
          why: { type: 'string', description: 'Why you made the change: the request, finding or decision behind it.' },
          covers: {
            type: 'array',
            items: { type: 'string' },
            description:
              'The touches this record covers, by id (#3) as a refusal or turn-end notice lists them. ' +
              'Without an id, give a file path you changed, or words copied from a command you ran ' +
              '(a commit sha or other result does not match).',
          },
          before: {
            type: 'string',
            description: 'The state before. Required when the record covers an outward action.',
          },
          after: {
            type: 'string',
            description: 'The state after. Required when the record covers an outward action.',
          },
        },
        required: ['title', 'why', 'covers'],
      },
      isDeferred: false,
    })

    // A reload starts the session again under the same id and keeps the log.
    // Another id is another session, or a new process: its log is the one
    // saved for it, or a new one.
    const sessionId = await $.session.id()

    await inTurn(async () => {
      const last = await read($, log)

      isSaving = last.sessionId === sessionId

      if (!isSaving) {
        // Undefined: none is saved. Null: one is there, or may be, but is not
        // one this session can use.
        const found = await $.store.get(keyOf(sessionId)).then(
          saved => (saved === undefined ? undefined : logIn(saved, sessionId)),
          () => null,
        )
        // Touches made while the saved log could not be loaded. They are kept,
        // and not merged with it.
        const isHeld = last.sessionId === '' && last.touches.length > 0
        const held = isHeld ? last : (found ?? emptyLog('', ''))

        isSaving = found === undefined || (found !== null && !isHeld)
        // With no session, a reload looks for the saved log again.
        await update($, log, () => ({ ...held, sessionId: isSaving ? sessionId : '', cwd: e.cwd }))
        await update($, snapshots, () => ({}))

        if (!isSaving) {
          $.ui.toast(
            'Touch Log could not load the log saved for this session, so nothing new is saved. Run /touches export <path> before you restart.',
          )
        }
      }
    })

    // A log that could not be removed only takes room. If the store fills up,
    // the next save warns.
    await dropOldLogs($, sessionId).catch(() => undefined)

    return next(e)
  })

  // A /clear starts a new session with no session.start after it.
  on('session.end', { reason: 'clear' }, async ($, e, next) => {
    const ended = await next(e)

    await inTurn(async () => {
      // Not saved: the ended session keeps its saved log.
      await update($, log, last => emptyLog('', last.cwd))
      await update($, snapshots, () => ({}))
      isSaving = true
    })

    return ended
  })

  // The tool only writes the log, so it needs no permission of its own.
  on('tool.call', { tool: 'mcp__touch-log__record_touch' }, async ($, e) => {
    const cwd = await $.session.cwd()

    return inTurn(async () => {
      const given = parseGiven(await read($, log), e as unknown as Record<string, unknown>, cwd)

      if ('error' in given) return { deny: given.error }

      let id = 0

      const saved = await save($, last => {
        const added = withRecord(last, given)

        id = added.record.id

        return added.log
      })
      const left = uncoveredOf(saved)

      return {
        result:
          `Recorded T${id}, covering ${given.covers.map(one => `#${one}`).join(', ')}.` +
          (left.length === 0 ? '' : ` Still without a record: ${left.map(touch => touchLine(touch, cwd)).join('; ')}.`),
      }
    })
  }).catch(() => ({ deny: 'The touch could not be recorded.' }))

  // A file's first change while no record covers it opens a touch, with a copy
  // of the file as it was. Later changes join that touch, and its diff is
  // taken again against the copy.
  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const cwd = await $.session.cwd()
    const path = resolve(String('notebook_path' in e ? e.notebook_path : e.file_path), cwd)
    // Read now, while the file is as it was. Kept only once the change has happened.
    const was = openFileOf(await read($, log), path) === null ? await textOf($, path) : undefined
    const ran = await next(e)
    const isStaged = (ran.result as { staged?: unknown } | undefined)?.staged === true

    if (ran.deny !== undefined || ran.isError === true || isStaged) return ran

    await inTurn(async () => {
      let touch = openFileOf(await read($, log), path)?.id

      if (touch === undefined) {
        await save($, last => {
          const added = withTouch(last, { kind: 'file', tool: String(e.tool), target: path, label: '', input: '', diff: null })

          touch = added.id

          return added.log
        })
        // A file too large or not text gets no copy, and so no diff.
        if (was !== undefined && touch !== undefined) {
          const key = String(touch)

          await update($, snapshots, copies => ({ ...copies, [key]: was }))
        }
      }

      if (touch !== undefined) await rediff($, touch, path)
    }).catch(() => $.ui.toast(`Touch Log could not track ${shownOf(path, cwd)}.`))

    return ran
  })

  // Outward actions: what the tables in touches.ts name. Reads are not touches.
  on('tool.call', async ($, e, next) => {
    const tool = String(e.tool)
    const input = e as unknown as Record<string, unknown>
    const label = tool === RECORD_TOOL ? null : outwardOf(tool, input)
    const ran = await next(e)

    // A command that failed may still have done part of its work, so only a
    // call that never ran is left out.
    if (label === null || ran.deny !== undefined) return ran

    await inTurn(() =>
      save(
        $,
        last =>
          withTouch(last, {
            kind: 'action',
            tool,
            target: tool === 'Bash' ? String(input.command) : tool,
            label,
            input: tool === 'Bash' ? '' : inputOf(input),
            diff: null,
          }).log,
      ),
    ).catch(() => $.ui.toast(`Touch Log could not track a ${tool} call.`))

    return ran
  })

  // Before the turn ends, the agent is asked once about each touch no record
  // covers. A touch it was asked about is not asked about again, so the
  // turn always ends.
  on('classic.Stop', async ($, e, next) => {
    const done = await next(e)

    // Another hook is already sending the agent back: ask at the next stop.
    if (done.block !== undefined) return done

    const touches = await inTurn(async () => {
      const found = toFlagOf(await read($, log))

      if (found.length > 0) await save($, last => flagged(last, found.map(touch => touch.id)))

      return found
    })

    if (touches.length === 0) return done

    const cwd = (await read($, log)).cwd

    $.ui.toast(
      `Touch Log: ${touches.length === 1 ? '1 touch has' : `${touches.length} touches have`} no record. Asked the agent to write ${touches.length === 1 ? 'it' : 'them'} up.`,
    )

    return { ...done, block: flagText(touches, cwd) }
  })

  on('command.run', { command: 'touches' }, async ($, e) => {
    const args = e.args.trim()
    const asked = /^export(?:\s+([\s\S]*))?$/i.exec(args)

    if (asked !== null) {
      // An export writes a file: the model, a peer session or another plugin may not.
      if (!PERSON.has(e.origin.kind)) return { text: 'Only the person can export the touch log.' }
      if ((asked[1] ?? '').trim() === '') return { text: USAGE }

      try {
        return { text: await exportTo($, asked[1] ?? '') }
      } catch (error) {
        return { text: `Nothing was written: ${error instanceof Error ? error.message : String(error)}` }
      }
    }

    if (args !== '') return { text: USAGE }

    const opened = await $.ui.open({ id: PANE, title: PANE_TITLE, focus: true }).catch(() => null)
    const summary = summaryOf(await read($, log))

    return { text: opened?.isPlaced === true ? `Touches opened: ${summary}.` : `${summary}.` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Code, Text } = $.ui.resolve(e)
    const shown = await read($, log)
    const byId = new Map(shown.touches.map(touch => [touch.id, touch]))

    // What ran, beside the agent's words: the command, the tool and its
    // arguments, or the file and its diff.
    const touchRow = (touch: Touch) => (
      <Box flexDirection="column" paddingLeft={2}>
        <Box gap={2}>
          <Text dimColor>{`#${touch.id} ${touch.tool}`}</Text>
          <Text>{touch.kind === 'file' ? shownOf(touch.target, shown.cwd) : plain(touch.target)}</Text>
          <Text dimColor>
            {touch.kind === 'action'
              ? touch.label
              : touch.diff === null
                ? 'not diffed'
                : countsOf(touch.diff)}
          </Text>
        </Box>
        {touch.input !== '' && <Text dimColor>{touch.input}</Text>}
        {touch.diff !== null && touch.diff.lines.length > 0 && (
          <Code format="diff" path={touch.target} source={touch.diff.lines.join('\n')} />
        )}
        {touch.diff !== null && touch.diff.cut > 0 && <Text dimColor>{`${touch.diff.cut} more lines not shown`}</Text>}
      </Box>
    )
    const loose = uncoveredOf(shown)

    return (
      <Box flexDirection="column" paddingX={1}>
        <Text dimColor>{summaryOf(shown)}</Text>
        {shown.touches.length === 0 && (
          <Box marginTop={1}>
            <Text>Nothing touched yet.</Text>
          </Box>
        )}
        {shown.records.map(record => (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>{`T${record.id}. ${record.title}`}</Text>
            <Text>{`Why: ${record.why}`}</Text>
            {record.before !== null && <Text>{`Before: ${record.before}`}</Text>}
            {record.after !== null && <Text>{`After: ${record.after}`}</Text>}
            {record.covers.flatMap(id => byId.get(id) ?? []).map(touchRow)}
          </Box>
        ))}
        {loose.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Without a record</Text>
            {loose.map(touchRow)}
          </Box>
        )}
      </Box>
    )
  })
}
