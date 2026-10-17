import type { Filter, Play } from '../types'
import { took } from './describe'

// The most ended steps a task keeps. The list lives in the session's state,
// which is small.
export const MAX_STEPS = 500

export const IDLE: Play = { status: 'idle', step: 0, running: [], steps: [], failed: 0, durationMs: 0 }

// How often the bar's spinner turns, and its frames.
export const TICK_MS = 250
const SPINNER = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏']

// One line of the panel.
export type Row = {
  n: number
  mark: 'ok' | 'failed' | 'running'
  text: string
  detail?: string
  durationMs?: number
}

// A task kept from before the bar listed every step holds neither.
const stepsOf = (play: Play) => play.steps ?? []
const failedOf = (play: Play) => play.failed ?? 0

// `at` is when the step started, `detail` the command it runs.
export const startStep = (play: Play, id: string, text: string, at: number, detail?: string): Play => {
  const n = play.step + 1
  const running = { id, n, text, startedAt: at, ...(detail === undefined ? {} : { detail }) }

  return { ...play, step: n, running: [...play.running, running] }
}

// `at` is when the step ended. A step started before 0.3.0 has no time.
export const endStep = (play: Play, id: string, isOk: boolean, at: number): Play => {
  const ended = play.running.find(one => one.id === id)

  if (ended === undefined) return play

  const step = {
    n: ended.n,
    text: ended.text,
    isOk,
    ...(ended.detail === undefined ? {} : { detail: ended.detail }),
    ...(ended.startedAt === undefined ? {} : { durationMs: at - ended.startedAt }),
  }

  return {
    ...play,
    running: play.running.filter(one => one.id !== id),
    steps: [...stepsOf(play), step].slice(-MAX_STEPS),
    failed: failedOf(play) + (isOk ? 0 : 1),
  }
}

// The steps in the order they started. Steps end out of order when several
// run at once.
export const rowsOf = (play: Play, filter: Filter): Row[] => {
  const ended = stepsOf(play).map(
    (one): Row => ({
      n: one.n,
      mark: one.isOk ? 'ok' : 'failed',
      text: one.text,
      ...(one.detail === undefined ? {} : { detail: one.detail }),
      ...(one.durationMs === undefined ? {} : { durationMs: one.durationMs }),
    }),
  )
  // A running step says nothing of its time: the panel is not redrawn as it
  // passes.
  const running = play.running.map(
    (one): Row => ({
      n: one.n,
      mark: 'running',
      text: one.text,
      ...(one.detail === undefined ? {} : { detail: one.detail }),
    }),
  )
  const rows = filter === 'failed' ? ended.filter(one => one.mark === 'failed') : [...ended, ...running]

  return rows.sort((a, b) => a.n - b.n)
}

// How many ended steps are no longer kept.
export const droppedOf = (play: Play) => Math.max(0, play.step - play.running.length - stepsOf(play).length)

export const countOf = (play: Play) => `${play.step} ${play.step === 1 ? 'step' : 'steps'}`

// `2 failed`, or nothing when every step ran.
export const failedNote = (play: Play) => (failedOf(play) === 0 ? '' : `${failedOf(play)} failed`)

// `in 1m 12s` after a task that ended, `after 8s` after one that was stopped.
export const tookNote = (play: Play) => `${play.status === 'done' ? 'in' : 'after'} ${took(play.durationMs)}`

// The panel's first line: `Working · 5 steps · 1 failed`.
export const summaryOf = (play: Play) => {
  if (play.status === 'idle') return 'Waiting for a task'

  const state =
    play.status === 'working' ? 'Working' : `${play.status === 'done' ? 'Done' : 'Stopped'} ${tookNote(play)}`

  return [state, countOf(play), failedNote(play)].filter(part => part !== '').join(' · ')
}

// `3s` for a step that took a second or more, and nothing for a quicker one.
export const durationNote = (durationMs: number | undefined) =>
  durationMs === undefined || durationMs < 1000 ? '' : took(durationMs)

// The spinner's frame at `tick`.
export const frameOf = (tick: number) => SPINNER[Math.floor(tick / TICK_MS) % SPINNER.length]

// How long the task has run at `tick`, or nothing before the first tick.
export const elapsedOf = (play: Play, tick: number) =>
  play.startedAt === undefined || tick < play.startedAt ? '' : took(tick - play.startedAt)
