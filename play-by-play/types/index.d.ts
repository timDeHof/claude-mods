// A step that has ended, as the panel lists it: its number in the task, its
// line, whether it ran, the command it ran, and how long it took. A step kept
// from before 0.3.0 has neither of the last two.
export type Step = { n: number; text: string; isOk: boolean; detail?: string; durationMs?: number }

// A step still running: the tool call's id, its number in the task, its line,
// the command it runs, and when it started.
export type Running = { id: string; n: number; text: string; detail?: string; startedAt?: number }

export type Play = {
  // `stopped`: the task was interrupted or ended on an error.
  status: 'idle' | 'working' | 'done' | 'stopped'
  // How many steps the task has started.
  step: number
  running: Running[]
  // The ended steps in the order they ended, the newest 500 of them.
  steps: Step[]
  // How many steps were refused or failed, the ones no longer kept included.
  failed: number
  // How long the ended task took.
  durationMs: number
  // When the task started, in milliseconds since the epoch.
  startedAt?: number
}

// Which steps the panel lists.
export type Filter = 'all' | 'failed'

declare module 'claude-code' {
  interface PluginState {
    // `tick` is the time the bar's spinner and elapsed time are drawn at.
    'play-by-play': { play: Play; isOn: boolean; filter: Filter; tick: number }
  }
}
