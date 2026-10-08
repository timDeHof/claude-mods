import type { Change, Decision, Log, Reversal } from '../types'

// The most decisions one session keeps, and the most diff lines one file keeps
// under one decision. The log lives in the session's state, which is small.
export const MAX_DECISIONS = 200
export const MAX_DIFF_LINES = 60

const REVERSALS: readonly Reversal[] = ['hard', 'moderate', 'easy']
const MAX_CHOICE = 200
const MAX_REASON = 400
const MAX_FILES = 50
const MAX_PATH = 400

// A patch as the Edit and Write tools report it.
export type Hunk = { oldStart: number; newStart: number; lines: readonly string[] }

// What the model said it decided, checked.
export type Given = Pick<Decision, 'choice' | 'alternative' | 'reason' | 'reversal' | 'files'>

export const emptyLog = (sessionId: string, cwd: string): Log => ({
  sessionId,
  cwd,
  decisions: [],
  loose: [],
  open: {},
})

export const labelOf = (decision: Pick<Decision, 'id'>) => `D${decision.id}`

// A file under the session's folder prints relative to it.
export const nameOf = (path: string, cwd: string) =>
  cwd !== '' && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path

// Characters a terminal acts on or draws as nothing: controls, format marks,
// private-use, unassigned and lone-surrogate characters, and everything
// Unicode marks as ignorable by default.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Default_Ignorable_Code_Point}⠀]/gu

// Text as one line the panel can draw whole: no line break, none of the
// characters above, no more than `max` characters.
export const oneLine = (text: string, max: number) => {
  const line = text.replace(/\s+/g, ' ').replace(HIDDEN, '').trim()

  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

// A path as the tools report one: absolute, with no "." or ".." left in it.
// One given relative is read from the session's folder.
export const resolvePath = (path: string, cwd: string) => {
  const parts: string[] = []

  for (const part of (path.startsWith('/') ? path : `${cwd}/${path}`).split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }

  return `/${parts.join('/')}`
}

const isReversal = (value: unknown): value is Reversal => REVERSALS.includes(value as Reversal)

// The decide tool's input, or the reason it is not one.
//
// The person answers the words the panel draws, and Overturn then points the
// agent at its own record of the decision, which is the words as it gave
// them. So the two are held to be the same text: words the panel would draw
// any other way (cut short, on one line, less a hidden character) are
// refused, never cleaned.
export const parseGiven = (input: Record<string, unknown>, cwd: string): Given | { error: string } => {
  const fields = { choice: MAX_CHOICE, alternative: MAX_CHOICE, reason: MAX_REASON } as const
  const given = { choice: '', alternative: '', reason: '' }

  for (const name of ['choice', 'alternative', 'reason'] as const) {
    const value = input[name]
    const text = typeof value === 'string' ? value.trim() : ''

    if (text === '') return { error: `${name} must be a sentence of text` }

    if (oneLine(text, fields[name]) !== text) {
      return {
        error: `${name} must be one line of at most ${fields[name]} characters, with no control or hidden characters`,
      }
    }

    given[name] = text
  }

  if (!isReversal(input.reversal)) return { error: `reversal must be one of: ${REVERSALS.join(', ')}` }

  const { files } = input

  if (!Array.isArray(files) || files.length > MAX_FILES || !files.every(one => typeof one === 'string')) {
    return { error: `files must be a list of up to ${MAX_FILES} file paths, empty when the choice changes no file` }
  }

  const paths = files.map(one => oneLine(one, MAX_PATH)).filter(one => one !== '')

  return { ...given, reversal: input.reversal, files: [...new Set(paths.map(one => resolvePath(one, cwd)))] }
}

// Records a decision as one of the loop's own this turn: edits the loop makes
// to the files it names are listed under it.
export const record = (log: Log, given: Given, loop: string): Log => {
  const id = (log.decisions.at(-1)?.id ?? 0) + 1
  const decision: Decision = { ...given, id, verdict: 'open', changes: [], isExpanded: false }

  return {
    ...log,
    decisions: [...log.decisions, decision].slice(-MAX_DECISIONS),
    open: { ...log.open, [loop]: [...(log.open[loop] ?? []), id] },
  }
}

const linesIn = (hunks: readonly string[]) =>
  hunks.reduce((sum, hunk) => sum + hunk.split('\n').length - 1, 0)

// A hunk as unified-diff text. Its header counts the lines it holds, so a hunk
// that lost its end still reads as a whole one.
const formatHunk = (hunk: Hunk) => {
  const before = hunk.lines.filter(line => !line.startsWith('+') && !line.startsWith('\\')).length
  const after = hunk.lines.filter(line => !line.startsWith('-') && !line.startsWith('\\')).length

  return [`@@ -${hunk.oldStart},${before} +${hunk.newStart},${after} @@`, ...hunk.lines].join('\n')
}

// As many of a patch's lines as the room holds, and how many were left out.
export const fitHunks = (hunks: readonly Hunk[], room = MAX_DIFF_LINES) => {
  const kept: string[] = []
  let left = room
  let cut = 0

  for (const hunk of hunks) {
    const lines = hunk.lines.slice(0, Math.max(0, left))

    if (lines.length > 0) kept.push(formatHunk({ ...hunk, lines }))
    left -= lines.length
    cut += hunk.lines.length - lines.length
  }

  return { hunks: kept, cut }
}

// A patch's lines start with "+" (added), "-" (removed) or " " (kept).
const countPatch = (hunks: readonly Hunk[]) => {
  const lines = hunks.flatMap(hunk => hunk.lines)

  return {
    added: lines.filter(line => line.startsWith('+')).length,
    removed: lines.filter(line => line.startsWith('-')).length,
  }
}

export const changeOf = (path: string, hunks: readonly Hunk[]): Change => ({
  path,
  ...countPatch(hunks),
  ...fitHunks(hunks),
})

// A new file comes back with no patch: every line of it was written.
export const createdOf = (path: string, content: string): Change => {
  const lines = content === '' ? [] : content.replace(/\n$/, '').split('\n')

  return changeOf(path, [{ oldStart: 0, newStart: 1, lines: lines.map(line => `+${line}`) }])
}

// A file changed twice under one decision is one entry: its counts summed, and
// its diff kept up to the same room as a single edit's.
const addChange = (list: readonly Change[], change: Change): Change[] => {
  const last = list.find(one => one.path === change.path)

  if (last === undefined) return [...list, change]

  const room = Math.max(0, MAX_DIFF_LINES - linesIn(last.hunks))
  const fits = change.hunks.filter((_, at) => linesIn(change.hunks.slice(0, at + 1)) <= room)
  const merged: Change = {
    path: last.path,
    added: last.added + change.added,
    removed: last.removed + change.removed,
    hunks: [...last.hunks, ...fits],
    cut: last.cut + change.cut + linesIn(change.hunks) - linesIn(fits),
  }

  return list.map(one => (one === last ? merged : one))
}

// Files an edit under the decision that named its file: the latest one the loop
// recorded this turn that did. An edit to a file none of them named is filed
// under no decision.
export const attach = (log: Log, loop: string, change: Change): Log => {
  const own = log.open[loop] ?? []
  const path = resolvePath(change.path, log.cwd)
  const owner = log.decisions.findLast(one => own.includes(one.id) && one.files.includes(path))

  if (owner === undefined) return { ...log, loose: addChange(log.loose, change) }

  return {
    ...log,
    decisions: log.decisions.map(one =>
      one === owner ? { ...one, changes: addChange(one.changes, change) } : one,
    ),
  }
}

// A loop's turn ended: its next turn's edits belong to no decision until it
// records one.
export const closeLoop = (log: Log, loop: string): Log => {
  if (!(loop in log.open)) return log

  const { [loop]: closed, ...open } = log.open

  return { ...log, open }
}

export const amend = (log: Log, id: number, change: Partial<Decision>): Log => ({
  ...log,
  decisions: log.decisions.map(one => (one.id === id ? { ...one, ...change } : one)),
})

// Shows a decision's diff, or hides it.
export const toggleDiff = (log: Log, id: number): Log => ({
  ...log,
  decisions: log.decisions.map(one => (one.id === id ? { ...one, isExpanded: !one.isExpanded } : one)),
})

// The order the panel lists them in: the ones awaiting an answer first, and
// among those the hardest to reverse first.
export const ordered = (decisions: readonly Decision[]) =>
  [...decisions].sort(
    (a, b) =>
      Number(a.verdict !== 'open') - Number(b.verdict !== 'open') ||
      REVERSALS.indexOf(a.reversal) - REVERSALS.indexOf(b.reversal) ||
      a.id - b.id,
  )

export const countOpen = (log: Log) => log.decisions.filter(one => one.verdict === 'open').length

// The status line: nothing once every decision has an answer.
export const statusOf = (log: Log) => {
  const count = countOpen(log)

  if (count === 0) return undefined

  return `${count} ${count === 1 ? 'decision' : 'decisions'} to review · /decisions`
}

export const tallyOf = (log: Log) => {
  const count = (verdict: Decision['verdict']) => log.decisions.filter(one => one.verdict === verdict).length

  return `${count('open')} to review · ${count('accepted')} accepted · ${count('overturned')} overturned`
}

export const REVERSAL_NOTES: Record<Reversal, string> = {
  hard: 'hard to reverse',
  moderate: 'some work to reverse',
  easy: 'easy to reverse',
}

export const formatCounts = (change: Pick<Change, 'added' | 'removed'>) => `+${change.added} -${change.removed}`

// What Overturn puts in the prompt box for the person to send or edit. It
// names the decision and holds none of the agent's words: sent from the box
// they would be the person's own instruction. The agent has its own record of
// the decision to read the alternative from.
export const overturnText = (decision: Pick<Decision, 'id'>) =>
  `Overturn ${labelOf(decision)}. Use the alternative you recorded for it, and redo the edits listed under ${labelOf(decision)} to match.`

// What the panel says of a decision with no edit listed under it.
export const noEditsNote = (decision: Decision) =>
  decision.files.length === 0 ? 'It named no files.' : 'No edits yet to the files it named.'
