import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { Play } from '../types'
import { lineFor, took } from './describe'

const IDLE: Play = { status: 'idle', step: 0, running: [], recent: [], durationMs: 0 }
// How many ended steps the bar lists under the current one.
const RECENT = 3

const play = atom({ plugin: 'play-by-play', key: 'play' } as const, IDLE)
const isOn = atom({ plugin: 'play-by-play', key: 'isOn' } as const, true)

// The origins that are the person's own gesture: Enter at the prompt, the
// Remote Control bridge, and the host's own turn under `claude -p`.
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk'])

const USAGE = '/play-by-play on    show the bar\n/play-by-play off   hide the bar'

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'play-by-play',
      description: 'Show or hide the bar that says what the agent is doing',
      argumentHint: '[on | off]',
    })

    return next(e)
  })

  on('command.run', { command: 'play-by-play' }, async ($, e) => {
    const wanted = e.args.trim().toLowerCase()

    if (wanted !== 'on' && wanted !== 'off') {
      return { text: `Play-by-Play is ${(await read($, isOn)) ? 'on' : 'off'}.\n\n${USAGE}` }
    }

    // The bar is the person's view of the agent: the model, a peer session or
    // another plugin may not take it away.
    if (!PERSON.has(e.origin.kind)) return { text: 'Only the person can hide or show the bar.' }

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

    await update($, play, (now): Play => {
      const n = now.step + 1

      return { ...now, step: n, running: [...now.running, { id, n, text }] }
    })

    try {
      const ran = await next(e)

      isOk = ran.deny === undefined && ran.isError !== true

      return ran
    } finally {
      await update($, play, (now): Play => ({
        ...now,
        running: now.running.filter(one => one.id !== id),
        recent: [...now.recent, { text, isOk }].slice(-RECENT),
      }))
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

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const now = await read($, play)

    if (e.props.hasSurvey || now.status === 'idle' || !(await read($, isOn))) return next(e)

    const { Box, Text } = $.ui.resolve(e)
    // The band is one slot for every plugin: another's bar is drawn under
    // this one, not replaced by it.
    const below = await next(e)
    const steps = `${now.step} ${now.step === 1 ? 'step' : 'steps'}`

    if (now.status !== 'working') {
      const isDone = now.status === 'done'

      return (
        <Box flexDirection="column">
          <Box gap={1}>
            <Text bold color={isDone ? 'green' : 'red'}>
              {isDone ? '✓ DONE' : '✗ STOPPED'}
            </Text>
            <Text dimColor>
              {isDone ? 'in' : 'after'} {took(now.durationMs)} · {steps}
            </Text>
          </Box>
          {below}
        </Box>
      )
    }

    // The step started last is the one shown; between steps the agent thinks.
    const current = now.running.at(-1)

    return (
      <Box flexDirection="column">
        <Box gap={1}>
          <Text bold color="cyan">
            ▶ NOW
          </Text>
          {now.step > 0 && <Text dimColor>step {current?.n ?? now.step}</Text>}
        </Box>
        <Text bold wrap="truncate-end">
          {current?.text ?? 'Thinking about the next step'}
        </Text>
        {now.recent.toReversed().map(one => (
          <Text dimColor wrap="truncate-end">
            {one.isOk ? '✓' : '✗'} {one.text}
          </Text>
        ))}
        {below}
      </Box>
    )
  })
}
