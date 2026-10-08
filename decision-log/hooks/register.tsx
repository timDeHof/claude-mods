import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Change, Decision, Log } from '../types'
import {
  REVERSAL_NOTES,
  amend,
  attach,
  changeOf,
  closeLoop,
  createdOf,
  emptyLog,
  formatCounts,
  labelOf,
  nameOf,
  noEditsNote,
  ordered,
  overturnText,
  parseGiven,
  record,
  statusOf,
  tallyOf,
  toggleDiff,
} from './log'

const PANE = 'decisions'
const PANE_TITLE = 'Decisions'
const DECIDE_TOOL = 'mcp__decision-log__decide'
// The main loop's key among the open decisions. A subagent's is its agent id.
const MAIN = ''

const log = atom({ plugin: 'decision-log', key: 'log' } as const, emptyLog('', ''))

// Writes the log, which redraws the panel, and keeps the status line's count.
const save = async ($: EngineInterface, change: (last: Log) => Log) => {
  const saved = await update($, log, change)

  $.ui.status(statusOf(saved))

  return saved
}

const file = ($: EngineInterface, loop: string | undefined, change: Change) =>
  save($, last => attach(last, loop ?? MAIN, change))

// Asks for the other option in the prompt box. The person sends it, or does not.
const overturn = async ($: EngineInterface, decision: Decision) => {
  const filled = await $.prompt.fill({ text: overturnText(decision), mode: 'append' })

  if (!filled.isFilled) {
    $.ui.toast(`${labelOf(decision)} was not put in the prompt box.`)

    return
  }

  await save($, last => amend(last, decision.id, { verdict: 'overturned' }))
  $.ui.toast(`${labelOf(decision)} is in the prompt box. Send it to overturn.`)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'decisions', description: 'Review the decisions the agent made this session' })
    await $.tool.register({
      name: 'decide',
      description:
        'Records a judgment call for the user to review, without interrupting ' +
        'them. Call it at the moment you choose between real alternatives and ' +
        'before you edit: which of two approaches or APIs, how to read an ' +
        'ambiguous requirement, whether to touch a file outside the obvious ' +
        'scope, what to leave out. Do not call it for a step with one sensible ' +
        'way to do it. Name in files every file the choice will change: your ' +
        'edits to those files, until your turn ends, are shown to the user ' +
        'under the decision, and your edits to any other file are shown under ' +
        'no decision. It does not replace asking: a choice the user must make ' +
        'is still a question.',
      inputSchema: {
        type: 'object',
        properties: {
          choice: { type: 'string', description: 'What you chose, in one sentence.' },
          alternative: {
            type: 'string',
            description: 'The option you rejected, in one sentence, exact enough to act on if the user picks it.',
          },
          reason: { type: 'string', description: 'Why you chose it over the alternative.' },
          files: {
            type: 'array',
            items: { type: 'string' },
            description:
              'The files this choice will change and no others, each an absolute path or one relative ' +
              'to the working directory. Empty when the choice changes no file.',
          },
          reversal: {
            type: 'string',
            enum: ['easy', 'moderate', 'hard'],
            description:
              'How hard the choice is to undo later: easy (a local edit), moderate ' +
              '(several files or callers), hard (data, a public interface, or something already sent).',
          },
        },
        required: ['choice', 'alternative', 'reason', 'files', 'reversal'],
      },
      isDeferred: false,
    })

    // A reload starts the session again under the same id and keeps the log.
    // Another id is another session, which starts a new one.
    const sessionId = await $.session.id()

    await save($, last => {
      if (last.sessionId === sessionId) return last

      return last.sessionId === '' ? { ...last, sessionId, cwd: e.cwd } : emptyLog(sessionId, e.cwd)
    })

    return next(e)
  })

  // A /clear starts a new session with no session.start after it.
  on('session.end', { reason: 'clear' }, async ($, e, next) => {
    const ended = await next(e)

    await save($, last => emptyLog('', last.cwd))

    return ended
  })

  // The tool only writes the log, so it needs no permission of its own.
  on('tool.call', { tool: DECIDE_TOOL }, async ($, e) => {
    const given = parseGiven(e as unknown as Record<string, unknown>, (await read($, log)).cwd)

    if ('error' in given) return { deny: given.error }

    const saved = await save($, last => record(last, given, e.agentId ?? MAIN))
    const label = labelOf(saved.decisions[saved.decisions.length - 1]!)
    const count = given.files.length

    return {
      result:
        count === 0
          ? `Recorded ${label}. It names no files, so no edit is listed under it.`
          : `Recorded ${label}. Your edits to the ${count === 1 ? 'file' : `${count} files`} it names are listed under it until your turn ends.`,
    }
  }).catch(() => ({ deny: 'The decision could not be recorded.' }))

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)

    if (ran.deny === undefined && ran.isError !== true && ran.result?.staged !== true) {
      await file($, e.agentId, changeOf(e.file_path, ran.result?.structuredPatch ?? []))
    }

    return ran
  })

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const ran = await next(e)

    if (ran.deny === undefined && ran.isError !== true && ran.result?.staged !== true) {
      const change =
        ran.result?.type === 'update'
          ? changeOf(e.file_path, ran.result.structuredPatch ?? [])
          : createdOf(e.file_path, e.content)

      await file($, e.agentId, change)
    }

    return ran
  })

  // A notebook's edit comes back with no patch, so it is listed with no diff.
  on('tool.call', { tool: 'NotebookEdit' }, async ($, e, next) => {
    const ran = await next(e)

    if (ran.deny === undefined && ran.isError !== true) {
      await file($, e.agentId, changeOf(e.notebook_path, []))
    }

    return ran
  })

  // A helper's turns end here too, each under its own agent id.
  on('turn.complete', async ($, e, next) => {
    await save($, last => closeLoop(last, e.agentId ?? MAIN))

    return next(e)
  })

  on('command.run', { command: 'decisions' }, async $ => {
    const opened = await $.ui.open({ id: PANE, title: PANE_TITLE, focus: true })

    return { text: opened.isPlaced ? 'Decisions opened.' : `The decisions could not be shown: ${opened.reason}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Code, Text } = $.ui.resolve(e)
    const shown = await read($, log)
    const list = ordered(shown.decisions)
    // The hotkeys answer the first decision still open, which is the top one.
    const first = list.find(one => one.verdict === 'open')

    const files = (changes: readonly Change[], isExpanded: boolean) =>
      changes.map(change => (
        <Box flexDirection="column" paddingLeft={2}>
          <Box justifyContent="space-between" gap={2}>
            <Text dimColor>{nameOf(change.path, shown.cwd)}</Text>
            <Text dimColor>{formatCounts(change)}</Text>
          </Box>
          {isExpanded && change.hunks.length > 0 && (
            <Code format="diff" path={change.path} source={change.hunks.join('\n')} />
          )}
          {isExpanded && change.cut > 0 && <Text dimColor>{`${change.cut} more lines not shown`}</Text>}
        </Box>
      ))

    const row = (decision: Decision) => {
      const label = labelOf(decision)
      const hasKeys = decision === first

      return (
        <Box flexDirection="column" marginTop={1}>
          <Box gap={2}>
            <Text bold>{label}</Text>
            <Text color={decision.reversal === 'hard' ? 'warning' : undefined} dimColor={decision.reversal !== 'hard'}>
              {REVERSAL_NOTES[decision.reversal]}
            </Text>
            {decision.verdict !== 'open' && <Text dimColor>{decision.verdict}</Text>}
          </Box>
          <Text bold={decision.verdict === 'open'}>{decision.choice}</Text>
          <Text>{`Instead of: ${decision.alternative}`}</Text>
          <Text>{`Why: ${decision.reason}`}</Text>
          {decision.changes.length === 0 && (
            <Box paddingLeft={2}>
              <Text dimColor>{noEditsNote(decision)}</Text>
            </Box>
          )}
          {files(decision.changes, decision.isExpanded)}
          <Box gap={1} marginTop={decision.isExpanded ? 1 : 0}>
            {decision.verdict === 'open' && (
              <Button
                key={`accept-${decision.id}`}
                hotkey={hasKeys ? 'a' : undefined}
                variant="primary"
                onPress={() => void save($, last => amend(last, decision.id, { verdict: 'accepted' }))}
              >
                Accept
              </Button>
            )}
            {decision.verdict === 'open' && (
              <Button
                key={`overturn-${decision.id}`}
                hotkey={hasKeys ? 'o' : undefined}
                onPress={() => void overturn($, decision)}
              >
                Overturn
              </Button>
            )}
            {decision.changes.some(change => change.hunks.length > 0) && (
              <Button
                key={`diff-${decision.id}`}
                hotkey={hasKeys ? 'd' : undefined}
                onPress={() => void save($, last => toggleDiff(last, decision.id))}
              >
                {decision.isExpanded ? 'Hide diff' : 'Show diff'}
              </Button>
            )}
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" paddingX={1}>
        <Text dimColor>{tallyOf(shown)}</Text>
        {list.length === 0 && (
          <Box marginTop={1}>
            <Text>No decisions recorded yet.</Text>
          </Box>
        )}
        {list.map(row)}
        {shown.loose.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Text bold>Edits under no decision</Text>
            {files(shown.loose, false)}
          </Box>
        )}
      </Box>
    )
  })
}
