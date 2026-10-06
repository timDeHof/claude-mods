export type Critique = {
  // What the reply did and whether it answered what was asked.
  summary: string
  // Most serious first. Empty when the reviewer found none.
  flaws: string[]
  strengths: string[]
}

// The review of the main conversation's latest reply.
export type Review =
  | { status: 'idle' }
  | { status: 'reviewing' }
  | { status: 'done'; critique: Critique }
  | { status: 'failed'; reason: string }

declare module 'claude-code' {
  interface PluginState {
    'self-critique': { review: Review }
  }
}
