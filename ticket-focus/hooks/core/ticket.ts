import type { Focus, Ticket } from '../../types'
import { newMark, visible } from './text'

export const EMPTY: Focus = { pending: null, accepted: null, scope: [] }

export function textTicket(given: string): Ticket {
  const text = visible(given)
  const line = text.split('\n')[0] ?? ''

  return {
    source: 'text',
    number: null,
    title: line.length > 80 ? `${line.slice(0, 79)}…` : line,
    body: text,
    url: null,
    mark: newMark(),
  }
}

type Issue = {
  number: number
  title: string
  body: string
  url: string
  comments?: { author?: { login?: string }; body: string }[]
}

// The JSON `gh issue view --json number,title,body,url,comments` prints.
export function issueTicket(json: string): Ticket {
  const issue = JSON.parse(json) as Issue
  const comments = (issue.comments ?? []).map(
    one => `Comment by ${one.author?.login ?? 'unknown'}:\n${one.body}`,
  )

  return {
    source: 'github',
    number: issue.number,
    title: visible(issue.title),
    body: visible([issue.body, ...comments].join('\n\n')),
    url: issue.url,
    mark: newMark(),
  }
}

export function label(ticket: Ticket): string {
  const title = visible(ticket.title)

  return ticket.number === null ? title : `#${ticket.number} ${title}`
}

// How the edit gate stands, as the person reads it.
export function gateLine(scope: readonly string[]): string {
  return scope.length === 0 ? 'edits not gated' : `edits: ${scope.join(', ')}`
}

// The pane the desktop draws the ticket in.
export const PANE = { id: 'ticket-focus', title: 'Ticket' } as const

// The globs a line of text names, separated by spaces.
export function globsOf(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean)
}

// A press or a submit acts on the ticket it was drawn for, named by its
// mark. When what is held has changed since the drawing, nothing happens and
// the redraw shows what is there now: the person never accepts, discards or
// widens a ticket other than the one they read.
type Change = (held: Focus) => Focus

// A ticket with no mark, kept from before tickets had one, is no ticket a
// drawing can name: its controls do nothing, and `/ticket` still acts on it.
function isDrawn(ticket: Ticket | null, mark: string): ticket is Ticket {
  return ticket !== null && typeof mark === 'string' && mark !== '' && ticket.mark === mark
}

export function acceptDrawn(mark: string, globs: string[]): Change {
  return held =>
    isDrawn(held.pending, mark) ? { pending: null, accepted: held.pending, scope: globs } : held
}

export function discardDrawn(mark: string): Change {
  return held => (isDrawn(held.pending, mark) ? { ...held, pending: null } : held)
}

export function rescopeDrawn(mark: string, globs: string[]): Change {
  return held => (isDrawn(held.accepted, mark) ? { ...held, scope: globs } : held)
}

export function clearDrawn(mark: string): Change {
  return held =>
    isDrawn(held.accepted, mark) ? { pending: held.pending, accepted: null, scope: [] } : held
}
