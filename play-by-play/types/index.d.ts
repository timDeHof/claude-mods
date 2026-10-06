// A step that has ended, as the bar lists it.
export type Step = { text: string; isOk: boolean }

// A step still running: the tool call's id, its number in the task and its line.
export type Running = { id: string; n: number; text: string }

export type Play = {
  // `stopped`: the task was interrupted or ended on an error.
  status: 'idle' | 'working' | 'done' | 'stopped'
  // How many steps the task has started.
  step: number
  running: Running[]
  // The latest ended steps, oldest first, at most three.
  recent: Step[]
  // How long the ended task took.
  durationMs: number
}

declare module 'claude-code' {
  interface PluginState {
    'play-by-play': { play: Play; isOn: boolean }
  }
}
