import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Filter, Play } from '../types'
import { lineFor } from './describe'
import { IDLE, countOf, droppedOf, endStep, failedNote, rowsOf, startStep, summaryOf, tookNote } from './steps'

const PANE = 'play-by-play'
const PANE_TITLE = 'Steps'

const play = atom({ plugin: 'play-by-play', key: 'play' } as const, IDLE)
const isOn = atom({ plugin: 'play-by-play', key: 'isOn' } as const, true)
const filter = atom({ plugin: 'play-by-play', key: 'filter' } as const, 'all' as Filter)

// The origins that are the person's own gesture: Enter at the prompt, the
// Remote Control bridge, and the host's own turn under `claude -p`.
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk'])

const USAGE =
  '/play-by-play       open the list of steps\n' +
  '/play-by-play on    show the bar\n' +
  '/play-by-play off   hide the bar'

const MARKS = { ok: '✓', failed: '✗', running: '▶' } as const
const MARK_COLORS = { ok: 'success', failed: 'error', running: 'suggestion' } as const

// The panel's newest step is its last row. A window that cannot be moved is
// left where it stands: the panel is no less open for it.
const showLatest = ($: EngineInterface) =>
  $.ui.scroll({ in: PANE, to: 'end' }).then(
    () => {},
    () => {},
  )

const openSteps = async ($: EngineInterface) => {
  const opened = await $.ui.open({ id: PANE, title: PANE_TITLE })

  if (opened.isPlaced) await showLatest($)

  return opened
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'play-by-play',
      description: 'Open the list of steps, or show or hide the bar that says what the agent is doing',
      argumentHint: '[on | off]',
    })

    return next(e)
  })

  on('command.run', { command: 'play-by-play' }, async ($, e) => {
    const wanted = e.args.trim().toLowerCase()
    const isPerson = PERSON.has(e.origin.kind)

    if (wanted !== 'on' && wanted !== 'off') {
      // The panel opens for the person who asked, never unasked.
      if (isPerson) await openSteps($)

      return { text: `Play-by-Play is ${(await read($, isOn)) ? 'on' : 'off'}.\n\n${USAGE}` }
    }

    // The bar is the person's view of the agent: the model, a peer session or
    // another plugin may not take it away.
    if (!isPerson) return { text: 'Only the person can hide or show the bar.' }

    await update($, isOn, () => wanted === 'on')

    return { text: `Play-by-Play is ${wanted}.` }
  })

  // A task is one turn of the main conversation. A helper's run raises no
  // `turn.start`, so its steps join the task that started it.
  on('turn.start', async ($, e, next) => {
    await update($, play, (): Play => ({ ...IDLE, status: 'working' }))

    return next(e)
  })

  // The steps are kept while the bar is off, so turning it on mid-task shows
  // where the task stands.
  on('tool.call', async ($, e, next) => {
    const text = lineFor(e, e.agentId)
    const id = e.tool_use_id
    let isOk = false

    await update($, play, now => startStep(now, id, text))

    try {
      const ran = await next(e)

      isOk = ran.deny === undefined && ran.isError !== true

      return ran
    } finally {
      await update($, play, now => endStep(now, id, isOk))
    }
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)

    if (e.agentId !== undefined) return done

    await update($, play, (now): Play => ({
      ...now,
      status: e.reason === 'answer' ? 'done' : 'stopped',
      durationMs: e.durationMs,
    }))

    return done
  })

  // One row: what the agent is doing now, or how the task ended. The steps
  // themselves are in the panel.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, play)

    if (e.props.hasSurvey || now.status === 'idle' || !(await read($, isOn))) return next(e)

    const { Box, Button, Text } = $.ui.resolve(e)
    // The band is one slot for every plugin: another's bar is drawn under
    // this one, not replaced by it.
    const below = await next(e)
    // The step started last is the one shown; between steps the agent thinks.
    const current = now.running.at(-1)
    const others = now.running.length - 1
    const failed = failedNote(now)

    const hide = async () => {
      await update($, isOn, () => false)
      $.ui.toast('Play-by-Play is hidden. /play-by-play on shows it.')
    }

    return (
      <Box flexDirection="column">
        <Box justifyContent="space-between" gap={2}>
          {now.status === 'working' ? (
            <Box gap={1} flexShrink={1}>
              <Text bold color="suggestion">
                {current === undefined ? '▶' : `▶ ${current.n}`}
              </Text>
              <Text bold wrap="truncate-end">
                {current === undefined
                  ? 'Thinking about the next step'
                  : `${current.text}${others > 0 ? ` · +${others} more` : ''}`}
              </Text>
            </Box>
          ) : (
            <Box gap={1} flexShrink={1}>
              <Text bold color={now.status === 'done' ? 'success' : 'error'}>
                {now.status === 'done' ? '✓ Done' : '✗ Stopped'}
              </Text>
              <Text dimColor wrap="truncate-end">
                {`${tookNote(now)} · ${countOf(now)}`}
              </Text>
            </Box>
          )}
          <Box gap={1} flexShrink={0}>
            {failed !== '' && <Text color="error">{failed}</Text>}
            <Button key="steps" hotkey="s" onPress={() => void openSteps($)}>
              Steps
            </Button>
            <Button key="hide" hotkey="h" onPress={() => void hide()}>
              Hide
            </Button>
          </Box>
        </Box>
        {below}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const now = await read($, play)
    const shown = await read($, filter)
    const rows = rowsOf(now, shown)
    const dropped = droppedOf(now)
    const width = String(rows.at(-1)?.n ?? 0).length

    const pick = (key: Filter, hotkey: string, label: string) => (
      <Button
        key={key}
        hotkey={hotkey}
        variant={shown === key ? 'primary' : undefined}
        onPress={() => void update($, filter, () => key)}
      >
        {label}
      </Button>
    )

    return (
      <Box flexDirection="column" paddingX={1}>
        <Text bold>{summaryOf(now)}</Text>
        <Box gap={1} marginBottom={1}>
          {pick('all', 'a', 'All')}
          {pick('failed', 'f', 'Failed')}
          <Button key="latest" hotkey="l" onPress={() => void showLatest($)}>
            Latest
          </Button>
        </Box>
        {dropped > 0 && <Text dimColor>{`${dropped} earlier ${dropped === 1 ? 'step' : 'steps'} not kept`}</Text>}
        {rows.length === 0 && <Text dimColor>{shown === 'failed' ? 'No failed steps.' : 'No steps yet.'}</Text>}
        {rows.map(row => (
          <Box gap={1}>
            <Text dimColor>{String(row.n).padStart(width)}</Text>
            <Text color={MARK_COLORS[row.mark]}>{MARKS[row.mark]}</Text>
            <Text dimColor={row.mark === 'ok'} wrap="truncate-end">
              {row.text}
            </Text>
          </Box>
        ))}
      </Box>
    )
  })
}
