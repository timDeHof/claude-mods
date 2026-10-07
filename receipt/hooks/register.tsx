import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderSurface } from 'claude-code'

import type { Changed } from '../types'
import {
  EMPTY_BILL,
  WIDTH,
  addChange,
  countLines,
  countPatch,
  emptyTally,
  formatLine,
  formatText,
  linesOf,
} from './receipt'

const PANE = 'receipt'
const PANE_TITLE = 'Receipt'
const TICK_MS = 30_000
const SEARCHES = ['Grep', 'Glob', 'WebSearch']
// The prompts a person sent: typed here, from a phone or the web, or through the SDK.
const PERSON = ['composer', 'bridge', 'sdk']

const tally = atom({ plugin: 'receipt', key: 'tally' } as const, emptyTally('', ''))
const bill = atom({ plugin: 'receipt', key: 'bill' } as const, EMPTY_BILL)

// Reads the session's length and price from the engine, which redraws the panel.
const ring = async ($: EngineInterface) => {
  const usage = await $.session.usage()
  const now = await $.clock.now()

  return update($, bill, () => ({ startedAt: usage.startedAt, now, usd: usage.cost?.usd ?? null }))
}

const change = ($: EngineInterface, file: Changed) =>
  update($, tally, last => ({ ...last, changed: addChange(last.changed, file) }))

const copy = async ($: EngineInterface, surface: RenderSurface) => {
  const text = formatText(linesOf(await read($, tally), await ring($)))
  const copied = await $.ui.copy({ text, surface })

  $.ui.toast(copied.isCopied ? 'Receipt copied.' : `The receipt was not copied: ${copied.reason}`)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'receipt', description: 'Open the receipt for this session' })

    // A reload starts the session again under the same id and keeps the
    // receipt. Another id is another session, which starts a new one.
    const sessionId = await $.session.id()

    await update($, tally, last => {
      if (last.sessionId === sessionId) return last

      return last.sessionId === '' ? { ...last, sessionId, cwd: e.cwd } : emptyTally(sessionId, e.cwd)
    })
    await ring($)
    $.clock.every(TICK_MS, () => {
      void ring($).catch(error => $.ui.log(`could not refresh: ${String(error)}`, { to: 'debug' }))
    })

    return next(e)
  })

  // A /clear starts a new session with no session.start after it.
  on('session.end', { reason: 'clear' }, async ($, e, next) => {
    const ended = await next(e)

    await update($, tally, last => emptyTally('', last.cwd))

    return ended
  })

  on('session.measure', async ($, e, next) => {
    await ring($)

    return next(e)
  })

  on('prompt.submit', async ($, e, next) => {
    const sent = await next(e)

    if (PERSON.includes(e.origin.kind) && !('drop' in sent)) {
      await update($, tally, last => ({ ...last, prompts: last.prompts + 1 }))
    }

    return sent
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    const tool = String(e.tool)

    if (ran.deny !== undefined) return ran

    if (tool === 'Bash') await update($, tally, last => ({ ...last, commands: last.commands + 1 }))
    if (SEARCHES.includes(tool)) await update($, tally, last => ({ ...last, searches: last.searches + 1 }))

    return ran
  })

  on('tool.call', { tool: 'Read' }, async ($, e, next) => {
    const ran = await next(e)

    if (ran.deny === undefined && ran.isError !== true) {
      await update($, tally, last =>
        last.read.includes(e.file_path) ? last : { ...last, read: [...last.read, e.file_path] },
      )
    }

    return ran
  })

  on('tool.call', { tool: 'Edit' }, async ($, e, next) => {
    const ran = await next(e)

    if (ran.deny === undefined && ran.isError !== true && ran.result?.staged !== true) {
      await change($, { path: e.file_path, ...countPatch(ran.result?.structuredPatch ?? []) })
    }

    return ran
  })

  on('tool.call', { tool: 'Write' }, async ($, e, next) => {
    const ran = await next(e)

    if (ran.deny === undefined && ran.isError !== true && ran.result?.staged !== true) {
      // A new file comes back with no patch: every line of it was written.
      const counted =
        ran.result?.type === 'update'
          ? countPatch(ran.result.structuredPatch ?? [])
          : { added: countLines(e.content), removed: 0 }

      await change($, { path: e.file_path, ...counted })
    }

    return ran
  })

  on('tool.call', { tool: 'NotebookEdit' }, async ($, e, next) => {
    const ran = await next(e)

    if (ran.deny === undefined && ran.isError !== true) {
      await change($, { path: e.notebook_path, added: 0, removed: 0 })
    }

    return ran
  })

  on('agent.spawn', async ($, e, next) => {
    const spawned = await next(e)

    await update($, tally, last => ({ ...last, helpers: last.helpers + 1 }))

    return spawned
  })

  // A helper's turns end here too, so its tokens are on the receipt.
  on('turn.complete', async ($, e, next) => {
    const { usage } = e

    if (usage !== undefined) {
      await update($, tally, last => ({
        ...last,
        tokens: {
          input: last.tokens.input + usage.input_tokens,
          output: last.tokens.output + usage.output_tokens,
          cacheRead: last.tokens.cacheRead + usage.cache_read_input_tokens,
          cacheWrite: last.tokens.cacheWrite + usage.cache_creation_input_tokens,
        },
      }))
    }

    await ring($)

    return next(e)
  })

  on('command.run', { command: 'receipt' }, async $ => {
    await ring($)

    const opened = await $.ui.open({ id: PANE, title: PANE_TITLE })

    return { text: opened.isPlaced ? 'Receipt opened.' : `The receipt could not be shown: ${opened.reason}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const lines = linesOf(await read($, tally), await read($, bill))
    const width = Math.max(24, Math.min(WIDTH, e.props.bodyColumns - 2))
    const button = (
      <Box marginTop={1}>
        <Button key="copy" hotkey="c" variant="primary" onPress={press => void copy($, press.surface)}>
          Copy receipt
        </Button>
      </Box>
    )

    // The terminal's cells are all one width, so the dots line up as printed.
    if (e.surface === 'terminal') {
      return (
        <Box flexDirection="column" paddingX={1}>
          {lines.map(line => (
            <Text
              bold={line.kind === 'title' || (line.kind === 'row' && line.isTotal === true)}
              dimColor={line.kind === 'rule' || line.kind === 'note'}
            >
              {formatLine(line, width)}
            </Text>
          ))}
          {button}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" paddingX={1}>
        {lines.map(line => {
          if (line.kind === 'rule') return <Text dimColor>{'- '.repeat(width / 2).trim()}</Text>

          if (line.kind !== 'row') {
            return (
              <Box justifyContent="center">
                <Text bold={line.kind === 'title'} dimColor={line.kind === 'note'}>
                  {line.text}
                </Text>
              </Box>
            )
          }

          return (
            <Box justifyContent="space-between" gap={2} paddingLeft={line.isItem === true ? 2 : 0}>
              <Text bold={line.isTotal === true} dimColor={line.isItem === true}>
                {line.label}
              </Text>
              <Text bold={line.isTotal === true}>{line.value}</Text>
            </Box>
          )
        })}
        {button}
      </Box>
    )
  })
}
