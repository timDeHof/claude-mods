import type { Bill, Changed, Tally } from '../types'

// The copied receipt's width in characters, and the widest the panel draws it.
export const WIDTH = 40

export type Line =
  | { kind: 'title'; text: string }
  | { kind: 'note'; text: string }
  | { kind: 'rule' }
  | { kind: 'row'; label: string; value: string; isItem?: true; isTotal?: true }

export const emptyTally = (sessionId: string, cwd: string): Tally => ({
  sessionId,
  cwd,
  prompts: 0,
  read: [],
  changed: [],
  commands: 0,
  searches: 0,
  helpers: 0,
  tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
})

export const EMPTY_BILL: Bill = { startedAt: 0, now: 0, usd: null }

// A file under the session's folder prints relative to it.
export const nameOf = (path: string, cwd: string) =>
  cwd !== '' && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path

// A patch's lines start with "+" (added), "-" (removed) or " " (kept).
export const countPatch = (hunks: readonly { lines: readonly string[] }[]) => {
  const lines = hunks.flatMap(hunk => hunk.lines)

  return {
    added: lines.filter(line => line.startsWith('+')).length,
    removed: lines.filter(line => line.startsWith('-')).length,
  }
}

export const countLines = (text: string) =>
  text === '' ? 0 : text.split('\n').length - (text.endsWith('\n') ? 1 : 0)

// A file changed twice is one line of the receipt, its counts summed.
export const addChange = (list: readonly Changed[], change: Changed): Changed[] =>
  list.some(one => one.path === change.path)
    ? list.map(one =>
        one.path === change.path
          ? { ...one, added: one.added + change.added, removed: one.removed + change.removed }
          : one,
      )
    : [...list, change]

export const formatCount = (count: number) => String(Math.round(count)).replace(/\B(?=(\d{3})+$)/g, ',')

export const formatTime = (ms: number) => {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  const hours = Math.floor(minutes / 60)

  if (minutes === 0) return 'under 1m'

  return hours === 0 ? `${minutes}m` : `${hours}h ${String(minutes % 60).padStart(2, '0')}m`
}

export const formatUsd = (usd: number | null) => {
  if (usd === null) return 'not available'

  return usd > 0 && usd < 0.01 ? 'under $0.01' : `$${usd.toFixed(2)}`
}

export const linesOf = (tally: Tally, bill: Bill): Line[] => {
  const { tokens } = tally
  const added = tally.changed.reduce((sum, file) => sum + file.added, 0)
  const removed = tally.changed.reduce((sum, file) => sum + file.removed, 0)
  const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite

  return [
    { kind: 'title', text: 'CLAUDE CODE' },
    { kind: 'note', text: 'Session receipt' },
    ...(tally.sessionId === '' ? [] : [{ kind: 'note' as const, text: `No. ${tally.sessionId.slice(0, 8)}` }]),
    { kind: 'rule' },
    { kind: 'row', label: 'Prompts sent', value: formatCount(tally.prompts) },
    { kind: 'row', label: 'Files read', value: formatCount(tally.read.length) },
    { kind: 'row', label: 'Files changed', value: formatCount(tally.changed.length) },
    ...tally.changed.map(file => ({
      kind: 'row' as const,
      label: nameOf(file.path, tally.cwd),
      value: `+${formatCount(file.added)} -${formatCount(file.removed)}`,
      isItem: true as const,
    })),
    { kind: 'row', label: 'Lines added', value: `+${formatCount(added)}` },
    { kind: 'row', label: 'Lines removed', value: `-${formatCount(removed)}` },
    { kind: 'row', label: 'Commands run', value: formatCount(tally.commands) },
    { kind: 'row', label: 'Searches', value: formatCount(tally.searches) },
    { kind: 'row', label: 'Helpers sent', value: formatCount(tally.helpers) },
    { kind: 'row', label: 'Time', value: formatTime(bill.now - bill.startedAt) },
    { kind: 'rule' },
    { kind: 'row', label: 'Tokens in', value: formatCount(tokens.input) },
    { kind: 'row', label: 'Tokens out', value: formatCount(tokens.output) },
    { kind: 'row', label: 'Cache read', value: formatCount(tokens.cacheRead) },
    { kind: 'row', label: 'Cache written', value: formatCount(tokens.cacheWrite) },
    { kind: 'row', label: 'Tokens total', value: formatCount(total) },
    { kind: 'rule' },
    { kind: 'row', label: 'TOTAL AT API PRICES', value: formatUsd(bill.usd), isTotal: true },
    { kind: 'rule' },
    { kind: 'note', text: 'Thank you for coding' },
  ]
}

const center = (text: string, width: number) =>
  `${' '.repeat(Math.max(0, Math.floor((width - text.length) / 2)))}${text}`

// One line as fixed-width text: a row is its label, dots, then its value at
// the right edge. A label too long for the row keeps its end, a file's name.
export const formatLine = (line: Line, width: number) => {
  if (line.kind === 'rule') return '-'.repeat(width)
  if (line.kind !== 'row') return center(line.text, width)

  const indent = line.isItem === true ? '  ' : ''
  const room = Math.max(1, width - indent.length - line.value.length - 5)
  const label = line.label.length > room ? `…${line.label.slice(1 - room)}` : line.label
  const dots = '.'.repeat(Math.max(3, width - indent.length - label.length - line.value.length - 2))

  return `${indent}${label} ${dots} ${line.value}`
}

export const formatText = (lines: readonly Line[], width = WIDTH) =>
  lines.map(line => formatLine(line, width)).join('\n')
