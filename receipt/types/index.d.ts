export type Changed = {
  // The file's absolute path.
  path: string
  added: number
  removed: number
}

export type Tokens = { input: number; output: number; cacheRead: number; cacheWrite: number }

// What the session has done so far.
export type Tally = {
  // The session the receipt belongs to. Empty until a session start names it.
  sessionId: string
  // Where the session runs, so file names print relative to it.
  cwd: string
  prompts: number
  // Each file read, once, by absolute path.
  read: string[]
  changed: Changed[]
  commands: number
  searches: number
  helpers: number
  tokens: Tokens
}

// The figures the engine keeps: the session's length and its API price.
export type Bill = {
  // Both in `$.clock.now()`'s milliseconds. 0 until the first reading.
  startedAt: number
  now: number
  // US dollars at API prices. Null where the engine keeps no cost ledger.
  usd: number | null
}

declare module 'claude-code' {
  interface PluginState {
    receipt: { tally: Tally; bill: Bill }
  }
}
