export type Ticket = {
  source: 'github' | 'text'
  // The issue number for a GitHub ticket.
  number: number | null
  title: string
  // The issue body and its comments, or the text the person gave.
  body: string
  url: string | null
  // Random, made when the ticket is read: the tags that wrap its text for the
  // model carry it, so no ticket text can name them.
  mark: string
}

export type Focus = {
  // Read and shown to the person, not yet binding.
  pending: Ticket | null
  // The ticket the agent is held to.
  accepted: Ticket | null
  // Path globs, relative to the session's directory, that edits are held to.
  // Empty: edits are not gated.
  scope: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'ticket-focus': { focus: Focus }
  }
}
