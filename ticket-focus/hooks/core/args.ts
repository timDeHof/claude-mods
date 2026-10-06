export type Action =
  | { kind: 'status' }
  | { kind: 'clear' }
  | { kind: 'accept'; globs: string[] }
  | { kind: 'scope'; globs: string[] }
  | { kind: 'issue'; number: number }
  | { kind: 'text'; text: string }

export function parseArgs(args: string): Action {
  const text = args.trim()
  const [head = '', ...rest] = text.split(/\s+/)

  if (text === '') return { kind: 'status' }
  if (text === 'clear') return { kind: 'clear' }
  if (head === 'accept') return { kind: 'accept', globs: rest }
  if (head === 'scope') return { kind: 'scope', globs: rest }

  const issue = /^#?(\d+)$/.exec(text)

  return issue ? { kind: 'issue', number: Number(issue[1]) } : { kind: 'text', text }
}
