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
