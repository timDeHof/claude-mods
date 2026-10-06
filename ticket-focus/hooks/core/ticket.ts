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

// What a submitted scope does to what is held: it accepts a pending ticket
// with those globs, else changes the globs of the accepted one.
export function settle(globs: string[]): (held: Focus) => Focus {
  return held =>
    held.pending !== null
      ? { pending: null, accepted: held.pending, scope: globs }
      : held.accepted !== null
        ? { ...held, scope: globs }
        : held
}
