// How hard a decision is to undo once its code has landed.
export type Reversal = 'easy' | 'moderate' | 'hard'

// What the person made of a decision. Open until they answer.
export type Verdict = 'open' | 'accepted' | 'overturned'

// One file's edits, listed under the decision that named the file or under none.
export type Change = {
  // The file's absolute path.
  path: string
  added: number
  removed: number
  // Unified-diff hunks, each one whole. The first of them: see `cut`.
  hunks: string[]
  // How many lines of the diff were left out to keep the log small.
  cut: number
}

export type Decision = {
  // Its number in the session: 1 is D1.
  id: number
  choice: string
  alternative: string
  reason: string
  reversal: Reversal
  verdict: Verdict
  // The files the agent said the choice would change, by absolute path. An
  // edit is listed under the decision only when it is to one of them.
  files: string[]
  changes: Change[]
  // Whether the panel shows its diff.
  isExpanded: boolean
}

export type Log = {
  // The session the log belongs to. Empty until a session start names it.
  sessionId: string
  // Where the session runs, so file names print relative to it.
  cwd: string
  decisions: Decision[]
  // The edits to files no decision of their turn named.
  loose: Change[]
  // The decisions each loop recorded in its turn so far, by the loop's agent
  // id. The main loop's is ''.
  open: Record<string, number[]>
}

declare module 'claude-code' {
  interface PluginState {
    'decision-log': { log: Log }
  }
}
