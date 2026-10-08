// A step that has ended, as the panel lists it: its number in the task, its
// line, and whether it ran.
export type Step = { n: number; text: string; isOk: boolean }

// A step still running: the tool call's id, its number in the task and its line.
export type Running = { id: string; n: number; text: string }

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
}

// Which steps the panel lists.
export type Filter = 'all' | 'failed'

declare module 'claude-code' {
  interface PluginState {
    'play-by-play': { play: Play; isOn: boolean; filter: Filter }
  }
}
