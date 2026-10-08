import type { Filter, Play } from '../types'
import { took } from './describe'

// The most ended steps a task keeps. The list lives in the session's state,
// which is small.
export const MAX_STEPS = 500

export const IDLE: Play = { status: 'idle', step: 0, running: [], steps: [], failed: 0, durationMs: 0 }

// One line of the panel.
export type Row = { n: number; mark: 'ok' | 'failed' | 'running'; text: string }

// A task kept from before the bar listed every step holds neither.
const stepsOf = (play: Play) => play.steps ?? []
const failedOf = (play: Play) => play.failed ?? 0

export const startStep = (play: Play, id: string, text: string): Play => {
  const n = play.step + 1

  return { ...play, step: n, running: [...play.running, { id, n, text }] }
}

export const endStep = (play: Play, id: string, isOk: boolean): Play => {
  const ended = play.running.find(one => one.id === id)

  if (ended === undefined) return play

  return {
    ...play,
    running: play.running.filter(one => one.id !== id),
    steps: [...stepsOf(play), { n: ended.n, text: ended.text, isOk }].slice(-MAX_STEPS),
    failed: failedOf(play) + (isOk ? 0 : 1),
  }
}

// The steps in the order they started. Steps end out of order when several
// run at once.
export const rowsOf = (play: Play, filter: Filter): Row[] => {
  const ended = stepsOf(play).map(
    (one): Row => ({ n: one.n, mark: one.isOk ? 'ok' : 'failed', text: one.text }),
  )
  const running = play.running.map((one): Row => ({ n: one.n, mark: 'running', text: one.text }))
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
