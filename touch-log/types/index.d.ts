// One file's change since its touch opened, as a unified diff.
export type FileDiff = {
  added: number
  removed: number
  // The diff's lines, `@@` headers included. The first of them: see `cut`.
  lines: string[]
  // How many lines of the diff were left out to keep the log small.
  cut: number
  // Whether the file changed again and could not be diffed, so later changes
  // are missing: a restart lost its copy, or it can no longer be read.
  isOutOfDate: boolean
}

// Something the agent did that the work log must cover: a file it changed,
// or an outward action (a commit, a push, a PR comment, a message sent).
export type Touch = {
  // Its number in the session: 1 is #1.
  id: number
  kind: 'file' | 'action'
  // The tool that made it: Edit, Write, NotebookEdit, Bash, or an MCP or
  // built-in tool's name.
  tool: string
  // A file's absolute path, or what ran: the whole command for Bash, the
  // tool's name for any other tool.
  target: string
  // What the touch does, from the outward-action table. Empty for a file.
  label: string
  // Another tool's arguments as JSON, cut short. Empty for Bash and files.
  input: string
  // A file's change since the touch opened. Null for an action, and for a
  // file that could not be read or was too large to keep a copy of.
  diff: FileDiff | null
  // Whether the turn-end check already asked the agent to record it.
  isFlagged: boolean
}

// One logical change as the agent wrote it up with record_touch.
export type TouchRecord = {
  // Its number in the session: 1 is T1.
  id: number
  // What changed, in one line.
  title: string
  why: string
  // The agent's words. Required when the record covers an outward action.
  before: string | null
  after: string | null
  // The ids of the touches it covers.
  covers: number[]
}

export type TouchLog = {
  // The session the log belongs to. Empty until a session start names it.
  sessionId: string
  // Where the session runs, so file names print relative to it.
  cwd: string
  touches: Touch[]
  records: TouchRecord[]
}

declare module 'claude-code' {
  interface PluginState {
    'touch-log': {
      log: TouchLog
      // Each file touch's text from before its first change, by touch id.
      // Null: the file was not there. Kept apart from the log so the pane,
      // which reads the log, does not redraw from whole files.
      snapshots: Record<string, string | null>
    }
  }
}
