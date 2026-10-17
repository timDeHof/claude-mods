import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Filter, Play } from '../types'
import { detailFor, lineFor } from './describe'
import {
  IDLE,
  TICK_MS,
  countOf,
  droppedOf,
  durationNote,
  elapsedOf,
  endStep,
  failedNote,
  frameOf,
  rowsOf,
  startStep,
  summaryOf,
  tookNote,
} from './steps'

const PANE = 'play-by-play'
const PANE_TITLE = 'Steps'

const play = atom({ plugin: 'play-by-play', key: 'play' } as const, IDLE)
const isOn = atom({ plugin: 'play-by-play', key: 'isOn' } as const, true)
const filter = atom({ plugin: 'play-by-play', key: 'filter' } as const, 'all' as Filter)
const tick = atom({ plugin: 'play-by-play', key: 'tick' } as const, 0)

// The origins that are the person's own gesture: Enter at the prompt, the
// Remote Control bridge, and the host's own turn under `claude -p`.
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk'])

const USAGE =
  '/play-by-play       open the list of steps\n' +
  '/play-by-play on    show the bar\n' +
  '/play-by-play off   hide the bar'

const MARKS = { ok: '✓', failed: '✗', running: '▶' } as const
const MARK_COLORS = { ok: 'success', failed: 'error', running: 'suggestion' } as const
// The widest duration the panel says, `59m 59s`.
const DURATION_WIDTH = 7

// The time moves on only while the bar draws a task at work, so nothing else
// is drawn again for it.
const turn = async ($: EngineInterface) => {
  if ((await read($, play)).status !== 'working' || !(await read($, isOn))) return

  const now = await $.clock.now()

  await update($, tick, () => now)
}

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

    // Started again by a reload, which ends the last one.
    $.clock.every(TICK_MS, () => {
      void turn($).catch(error => $.ui.log(`could not turn the spinner: ${String(error)}`, { to: 'debug' }))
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
    const now = await $.clock.now()

    await update($, play, (): Play => ({ ...IDLE, status: 'working', startedAt: now }))

    return next(e)
  })

  // The steps are kept while the bar is off, so turning it on mid-task shows
  // where the task stands.
  on('tool.call', async ($, e, next) => {
    const text = lineFor(e, e.agentId)
    const detail = detailFor(e)
    const id = e.tool_use_id
    const startedAt = await $.clock.now()
    let isOk = false

    await update($, play, now => startStep(now, id, text, startedAt, detail))

    try {
      const ran = await next(e)

      isOk = ran.deny === undefined && ran.isError !== true

      return ran
    } finally {
      const endedAt = await $.clock.now()

      await update($, play, now => endStep(now, id, isOk, endedAt))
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

  // One row: what the agent is doing now, or how the task ended, led by a
  // chip in the color of where the task stands. The steps themselves are in
  // the panel.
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

    const working = async () => {
      const at = await read($, tick)
      const frame = frameOf(at)
      const elapsed = elapsedOf(now, at)

      return (
        <Box gap={1} flexShrink={1}>
          <Text inverse color="suggestion">
            {current === undefined ? ` ${frame} ` : ` ${frame} ${current.n} `}
          </Text>
          <Text wrap="truncate-end">{current === undefined ? 'Thinking about the next step' : current.text}</Text>
          {others > 0 && <Text dimColor>{`· +${others} more`}</Text>}
          {elapsed !== '' && <Text dimColor>{`· ${elapsed}`}</Text>}
        </Box>
      )
    }

    const ended = (
      <Box gap={1} flexShrink={1}>
        <Text inverse color={now.status === 'done' ? 'success' : 'error'}>
          {now.status === 'done' ? ' ✓ Done ' : ' ✗ Stopped '}
        </Text>
        <Text dimColor wrap="truncate-end">
          {`${tookNote(now)} · ${countOf(now)}`}
        </Text>
      </Box>
    )

    return (
      <Box flexDirection="column">
        <Box justifyContent="space-between" gap={2}>
          {now.status === 'working' ? await working() : ended}
          <Box gap={1} flexShrink={0}>
            {failed !== '' && <Text color="error">{failed}</Text>}
            <Button key="steps" hotkey="s" variant="primary" onPress={() => void openSteps($)}>
              Steps
            </Button>
            <Button key="hide" hotkey="h" plain dimColor onPress={() => void hide()}>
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

    // The filter shown is the one primary Button; the others sit back.
    const pick = (key: Filter, hotkey: string, label: string) =>
      shown === key ? (
        <Button key={key} hotkey={hotkey} variant="primary" onPress={() => void update($, filter, () => key)}>
          {label}
        </Button>
      ) : (
        <Button key={key} hotkey={hotkey} plain dimColor onPress={() => void update($, filter, () => key)}>
          {label}
        </Button>
      )

    return (
      <Box flexDirection="column" paddingX={1}>
        <Text weight="semibold">{summaryOf(now)}</Text>
        <Box gap={1}>
          {pick('all', 'a', 'All')}
          {pick('failed', 'f', 'Failed')}
          <Button key="latest" hotkey="l" plain dimColor onPress={() => void showLatest($)}>
            Latest
          </Button>
        </Box>
        <Text dimColor>{'─'.repeat(Math.max(0, e.props.bodyColumns - 2))}</Text>
        {dropped > 0 && <Text dimColor>{`${dropped} earlier ${dropped === 1 ? 'step' : 'steps'} not kept`}</Text>}
        {rows.length === 0 && <Text dimColor>{shown === 'failed' ? 'No failed steps.' : 'No steps yet.'}</Text>}
        {rows.map(row => {
          const took = durationNote(row.durationMs)

          return (
            <Box gap={1}>
              <Text dimColor>{String(row.n).padStart(width)}</Text>
              <Text color={MARK_COLORS[row.mark]}>{MARKS[row.mark]}</Text>
              <Box gap={1} flexGrow={1} flexShrink={1}>
                {row.mark === 'ok' ? (
                  <Text dimColor wrap="truncate-end">
                    {row.text}
                  </Text>
                ) : (
                  <Text color={MARK_COLORS[row.mark]} wrap="truncate-end">
                    {row.text}
                  </Text>
                )}
                {row.detail !== undefined && (
                  <Text dimColor wrap="truncate-end">
                    {`· ${row.detail}`}
                  </Text>
                )}
              </Box>
              <Box width={DURATION_WIDTH} flexShrink={0} justifyContent="flex-end">
                {took !== '' && <Text dimColor>{took}</Text>}
              </Box>
            </Box>
          )
        })}
      </Box>
    )
  })
}
