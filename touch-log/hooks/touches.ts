import type { FileDiff, Touch, TouchLog, TouchRecord } from '../types'

export const RECORD_TOOL = 'mcp__touch-log__record_touch'

export const emptyLog = (sessionId: string, cwd: string): TouchLog => ({ sessionId, cwd, touches: [], records: [] })

// Text on one line.
export const plain = (text: string): string => text.replace(/\s+/g, ' ').trim()

// `path` as an absolute path with `.` and `..` worked out, a relative one read
// from `cwd`. By spelling alone.
export function resolve(path: string, cwd: string): string {
  const whole = path.startsWith('/') ? path : `${cwd}/${path}`
  const parts: string[] = []

  for (const part of whole.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }

  return `/${parts.join('/')}`
}

// The path as the person reads it: relative to `cwd` when inside it.
export const shownOf = (path: string, cwd: string): string =>
  path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path

// ---------------------------------------------------------------------------
// Which tool calls are outward actions. Every rule is in one of two tables:
// COMMANDS for shell commands, TOOLS for any other tool by its name.

type CommandRule = {
  // The command's leading words once its options are taken out.
  words: readonly string[]
  label: string
  // A further test on the words after `words`, options included.
  when?: (rest: readonly string[]) => boolean
}

// `gh api` changes something when its method is not GET or HEAD, or, with no
// method named, when it sends fields (gh then uses POST). A GraphQL call
// changes something when it holds a mutation.
function isMutatingApi(rest: readonly string[]): boolean {
  if (rest.includes('graphql')) return rest.some(word => /\bmutation\b/.test(word))

  let method: string | null = null
  let hasFields = false

  for (let at = 0; at < rest.length; at++) {
    const word = rest[at] ?? ''
    const named = /^(?:-X|--method)(?:=?(.+))?$/.exec(word)

    if (named !== null) method = (named[1] ?? rest[++at] ?? '').toUpperCase()
    else if (/^(?:-[fF]|--field|--raw-field|--input)(?:=|$)|^-[fF]./.test(word)) hasFields = true
  }

  return method === null ? hasFields : method !== 'GET' && method !== 'HEAD'
}

// gh-post-comment.sh takes its target first: `pr:<n>`, `issue:<n>` or a
// variable. `--help` and the script's own test, which has the same file name,
// have none.
const hasPostTarget = (rest: readonly string[]): boolean => /^(?:pr:|issue:|\$)/.test(rest[0] ?? '')

export const COMMANDS: readonly CommandRule[] = [
  {
    words: ['gh-post-comment.sh'],
    label: 'comments on a GitHub PR or issue and changes its title or state',
    when: rest => hasPostTarget(rest) && (rest.includes('--title') || rest.includes('--close')),
  },
  { words: ['gh-post-comment.sh'], label: 'comments on a GitHub PR or issue', when: hasPostTarget },
  { words: ['gh-edit-body.sh', 'write'], label: 'edits a GitHub PR, issue or comment' },
  { words: ['git', 'commit'], label: 'commits with git' },
  { words: ['git', 'push'], label: 'pushes with git' },
  { words: ['gh', 'pr', 'create'], label: 'creates a GitHub PR' },
  { words: ['gh', 'pr', 'edit'], label: 'edits a GitHub PR' },
  { words: ['gh', 'pr', 'comment'], label: 'comments on a GitHub PR' },
  { words: ['gh', 'pr', 'merge'], label: 'merges a GitHub PR' },
  { words: ['gh', 'pr', 'close'], label: 'closes a GitHub PR' },
  { words: ['gh', 'pr', 'ready'], label: 'marks a GitHub PR ready' },
  { words: ['gh', 'pr', 'review'], label: 'reviews a GitHub PR' },
  { words: ['gh', 'issue', 'create'], label: 'creates a GitHub issue' },
  { words: ['gh', 'issue', 'edit'], label: 'edits a GitHub issue' },
  { words: ['gh', 'issue', 'comment'], label: 'comments on a GitHub issue' },
  { words: ['gh', 'issue', 'close'], label: 'closes a GitHub issue' },
  { words: ['gh', 'issue', 'reopen'], label: 'reopens a GitHub issue' },
  { words: ['gh', 'release', 'create'], label: 'creates a GitHub release' },
  { words: ['gh', 'api'], label: 'changes GitHub through its API', when: isMutatingApi },
]

type ToolRule = {
  label: string
  name: RegExp
  when?: (input: Record<string, unknown>) => boolean
}

const VERB = '(?:\\w+_)?'

export const TOOLS: readonly ToolRule[] = [
  {
    label: 'publishes an artifact',
    name: /^Artifact$/,
    when: input => input.action === undefined || input.action === 'publish',
  },
  { label: 'deletes an artifact', name: /^Artifact$/, when: input => input.action === 'delete' },
  {
    label: "writes an artifact's shared data",
    name: /^ArtifactData$/,
    when: input => ['set', 'update', 'delete', 'batch'].includes(String(input.action)),
  },
  {
    label: 'sends a message or email',
    name: new RegExp(`^mcp__.+__${VERB}(?:send|post|reply|forward|schedule)(?:_(?:message|email|mail))?$`),
  },
  {
    label: 'creates, updates or deletes a remote document',
    name: new RegExp(
      `^mcp__.+__${VERB}(?:create|update|delete|edit|batch|trash|add)` +
        '(?:_(?:doc|document|page|canvas|file|comment|issue|event|list|record|list_record|message|thread|post))?$',
    ),
  },
  { label: 'commits or pushes with git', name: /^mcp__.+__git_(?:commit|push)$/ },
  {
    label: 'changes a GitHub PR or issue',
    name: /^mcp__.+__(?:issues?|pull_requests?)_(?:create|add_comment|create_review|merge|close|update)\w*$/,
  },
]

// `<<END`, `<<-END` or `<<'END'`. Quotes or a backslash in the end word keep
// the shell from running anything in the text.
const HEREDOC = /^<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n]*"|\\.|[^\s'"\\;&|()<>`])+)/

type Heredoc = { end: string; isQuoted: boolean; isIndented: boolean }

// The commands already read from each text, so one read twice is parsed once.
type Seen = Map<string, string[][]>

// The commands an unquoted heredoc's text runs, in `$(...)` and backticks.
function substitutionsOf(text: string, seen: Seen): string[][] {
  const commands: string[][] = []

  for (let at = 0; at < text.length; at++) {
    const from = at

    if (text[at] === '\\') at++
    else if (text[at] === '`') {
      for (at++; at < text.length && text[at] !== '`'; at++) if (text[at] === '\\') at++
      commands.push(...commandsOf(text.slice(from + 1, at), false, seen))
    } else if (text.startsWith('$(', at)) {
      let depth = 1

      for (at += 2; at < text.length; at++) {
        if (text[at] === '(') depth++
        else if (text[at] === ')' && --depth === 0) break
      }
      commands.push(...commandsOf(text.slice(from + 2, at), false, seen))
    }
  }

  return commands
}

// The words of each simple command in a shell line, quotes taken off. It
// splits at unquoted `;`, `&`, `|`, parentheses, backticks, `$(` and new
// lines, so each part of a chained, piped or substituted command is read. A
// heredoc's text is read as commands only when a shell is on the row that
// opens it or later, in `line` or, with `isShellLater`, after it.
export function commandsOf(line: string, isShellLater = false, seen: Seen = new Map()): string[][] {
  const read = seen.get(`${isShellLater} ${line}`)

  if (read !== undefined) return read

  const commands: string[][] = []
  // Each heredoc's text, with where its row's commands start and end.
  const texts: { text: string; isQuoted: boolean; row: number; next: number }[] = []
  // The heredocs opened on this row, and where the row's commands start.
  let heredocs: Heredoc[] = []
  let row = 0
  let words: string[] = []
  let word = ''
  let hasWord = false
  let quote: string | null = null

  const endWord = () => {
    if (hasWord) words.push(word)
    word = ''
    hasWord = false
  }
  const endCommand = () => {
    endWord()
    if (words.length > 0) commands.push(words)
    words = []
  }

  for (let at = 0; at < line.length; at++) {
    const char = line[at] ?? ''

    if (quote !== null) {
      if (char === quote) quote = null
      else if (char === '\\' && quote === '"' && at + 1 < line.length) word += line[++at]
      else word += char
    } else if (char === "'" || char === '"') {
      quote = char
      hasWord = true
    } else if (char === '\\' && at + 1 < line.length) {
      word += line[++at]
      hasWord = true
    } else if (line.startsWith('<<', at)) {
      const [opener = '<<', dash, end] = HEREDOC.exec(line.slice(at)) ?? []

      endWord()
      if (end !== undefined) {
        heredocs.push({ end: end.replace(/['"\\]/g, ''), isQuoted: /['"\\]/.test(end), isIndented: dash === '-' })
      }
      at += opener.length - 1
    } else if (char === '\n') {
      endCommand()

      for (const heredoc of heredocs) {
        const rows = line.slice(at + 1).split('\n')
        const last = rows.findIndex(text => (heredoc.isIndented ? text.replace(/^\t+/, '') : text) === heredoc.end)

        // With no end line, what follows is read as commands, so none is missed.
        if (last === -1) break

        texts.push({
          text: rows.slice(0, last).join('\n'),
          isQuoted: heredoc.isQuoted,
          row,
          next: commands.length,
        })
        at += rows.slice(0, last + 1).join('\n').length + 1
      }
      heredocs = []
      row = commands.length
    } else if (/\s/.test(char)) endWord()
    else if (';&|()`'.includes(char)) endCommand()
    else if (char === '$' && line[at + 1] === '(') {
      endCommand()
      at++
    } else {
      word += char
      hasWord = true
    }
  }
  endCommand()

  // Last first, so the commands after each text are known, and adding its
  // commands moves none still to be added.
  for (const { text, isQuoted, row, next } of texts.reverse()) {
    const isLater = isShellLater || commands.slice(next).some(namesShell)
    const isRun = isLater || commands.slice(row, next).some(namesShell)

    const run = isRun ? commandsOf(text, isLater, seen) : []
    // Both reads reach a nested heredoc. Keeping its commands twice would
    // double the list at every level.
    const found = new Set(run)
    const substituted = isQuoted ? [] : substitutionsOf(text, seen).filter(words => !found.has(words))

    commands.splice(next, 0, ...run, ...substituted)
  }
  seen.set(`${isShellLater} ${line}`, commands)

  return commands
}

// Words that run the command after them, and options that take a value.
const WRAPPERS = new Set(['sudo', 'env', 'command', 'nohup', 'time', 'exec', 'xargs'])
const VALUED = new Set(['-C', '-c', '--git-dir', '--work-tree', '-R', '--repo'])
const SHELLS = new Set(['sh', 'bash', 'zsh'])

const namesShell = (words: readonly string[]): boolean => words.some(word => SHELLS.has(word.split('/').pop() ?? ''))

// The variables a shell line has set so far, by name.
type Variables = ReadonlyMap<string, string>

// The value of a word that is only `$NAME` or `${NAME}`, else the word.
function valueOf(word: string, variables: Variables): string {
  const named = /^\$(?:(\w+)|\{(\w+)\})$/.exec(word)

  return variables.get(named?.[1] ?? named?.[2] ?? '') ?? word
}

// What the command does when a rule in COMMANDS matches it, else null.
function ruleOf(words: readonly string[], variables: Variables): string | null {
  let at = 0

  while (at < words.length && (/^\w+=/.test(words[at] ?? '') || WRAPPERS.has(words[at] ?? ''))) at++

  // Only the program is looked up. `T=$(...)` splits at `$(`, so a target's
  // value can be missing.
  const program = valueOf(words[at] ?? '', variables).split('/').pop() ?? ''
  const args = words.slice(at + 1)

  // `bash -c '...'` runs the quoted line.
  if (SHELLS.has(program) && args[0] === '-c' && args[1] !== undefined) return bashLabelOf(args[1])

  // `bash script.sh ...` runs the script.
  if (SHELLS.has(program) && valueOf(args[0] ?? '', variables).endsWith('.sh')) return ruleOf(args, variables)

  const bare: string[] = [program]

  for (let one = 0; one < args.length; one++) {
    const arg = args[one] ?? ''

    if (VALUED.has(arg)) one++
    else if (!arg.startsWith('-')) bare.push(arg)
  }

  for (const rule of COMMANDS) {
    if (!rule.words.every((wanted, index) => bare[index] === wanted)) continue

    const after = args.indexOf(rule.words[rule.words.length - 1] ?? '')

    if (rule.when === undefined || rule.when(args.slice(after + 1))) return rule.label
  }

  return null
}

// What a shell line does outward, its parts' labels joined, else null.
export function bashLabelOf(line: string): string | null {
  const variables = new Map<string, string>()
  const labels = new Set<string>()

  for (const words of commandsOf(line)) {
    // A variable set in front of a command is set for that command alone.
    if (words.every(word => /^\w+=/.test(word))) {
      for (const word of words) variables.set(word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1))
    }

    const label = ruleOf(words, variables)

    if (label !== null) labels.add(label)
  }

  return labels.size > 0 ? [...labels].join(', ') : null
}

// What a tool call does outward, else null: a read is not a touch.
export function outwardOf(tool: string, input: Record<string, unknown>): string | null {
  if (tool === 'Bash') return typeof input.command === 'string' ? bashLabelOf(input.command) : null

  return TOOLS.find(rule => rule.name.test(tool) && (rule.when?.(input) ?? true))?.label ?? null
}

// ---------------------------------------------------------------------------
// Diffs.

type Op = readonly [' ' | '-' | '+', string]

const MOST_EDITS = 1000
const CONTEXT = 3
const MOST_LINES = 200

// A file's lines. The new line that ends the last one opens no line of its own.
const linesOf = (text: string | null): string[] =>
  text === null || text === '' ? [] : text.replace(/\n$/, '').split('\n')

// The shortest edit script from `a` to `b` (Myers), or null past MOST_EDITS.
function myers(a: readonly string[], b: readonly string[]): Op[] | null {
  const n = a.length
  const m = b.length
  const most = Math.min(n + m, MOST_EDITS)
  const offset = most + 1
  const v = new Array<number>(2 * most + 3).fill(0)
  const trace: number[][] = []
  const at = (row: readonly number[], k: number) => row[k + offset] ?? 0

  for (let d = 0; d <= most; d++) {
    trace.push(v.slice())

    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && at(v, k - 1) < at(v, k + 1)) ? at(v, k + 1) : at(v, k - 1) + 1
      let y = x - k

      while (x < n && y < m && a[x] === b[y]) {
        x++
        y++
      }
      v[k + offset] = x

      if (x >= n && y >= m) {
        const ops: Op[] = []

        x = n
        y = m
        for (let back = d; back >= 0; back--) {
          const row = trace[back] ?? []
          const kk = x - y
          const prevK =
            kk === -back || (kk !== back && at(row, kk - 1) < at(row, kk + 1)) ? kk + 1 : kk - 1
          const prevX = at(row, prevK)
          const prevY = prevX - prevK

          while (x > prevX && y > prevY) {
            ops.push([' ', a[x - 1] ?? ''])
            x--
            y--
          }
          if (back > 0) ops.push(x === prevX ? ['+', b[y - 1] ?? ''] : ['-', a[x - 1] ?? ''])
          x = prevX
          y = prevY
        }

        return ops.reverse()
      }
    }
  }

  return null
}

function scriptOf(a: readonly string[], b: readonly string[]): Op[] {
  let start = 0

  while (start < a.length && start < b.length && a[start] === b[start]) start++

  let endA = a.length
  let endB = b.length

  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }

  const x = a.slice(start, endA)
  const y = b.slice(start, endB)
  const whole = (): Op[] => [...x.map((line): Op => ['-', line]), ...y.map((line): Op => ['+', line])]
  const middle = x.length === 0 || y.length === 0 ? whole() : (myers(x, y) ?? whole())

  return [
    ...a.slice(0, start).map((line): Op => [' ', line]),
    ...middle,
    ...a.slice(endA).map((line): Op => [' ', line]),
  ]
}

// The change from `before` (null: the file was not there) to `after`.
export function diffOf(before: string | null, after: string): FileDiff {
  const ops = scriptOf(linesOf(before), linesOf(after))
  const lines: string[] = []
  let added = 0
  let removed = 0

  for (const [op] of ops) {
    if (op === '+') added++
    if (op === '-') removed++
  }

  // Hunks: each run of changes with CONTEXT kept lines around it.
  const changed = ops.flatMap(([op], index) => (op === ' ' ? [] : [index]))
  let index = 0

  while (index < changed.length) {
    const first = Math.max(0, (changed[index] ?? 0) - CONTEXT)
    let last = changed[index] ?? 0

    while (index + 1 < changed.length && (changed[index + 1] ?? 0) - last <= 2 * CONTEXT) last = changed[++index] ?? 0
    last = Math.min(ops.length - 1, last + CONTEXT)
    index++

    const before = ops.slice(0, first)
    const oldStart = before.filter(([op]) => op !== '+').length + 1
    const newStart = before.filter(([op]) => op !== '-').length + 1
    const hunk = ops.slice(first, last + 1)
    const oldLines = hunk.filter(([op]) => op !== '+').length
    const newLines = hunk.filter(([op]) => op !== '-').length

    lines.push(`@@ -${oldLines === 0 ? oldStart - 1 : oldStart},${oldLines} +${newLines === 0 ? newStart - 1 : newStart},${newLines} @@`)
    lines.push(...hunk.map(([op, line]) => `${op}${line}`))
  }

  return { added, removed, lines: lines.slice(0, MOST_LINES), cut: Math.max(0, lines.length - MOST_LINES), isOutOfDate: false }
}

// ---------------------------------------------------------------------------
// Touches and records.

export const isCovered = (log: TouchLog, id: number): boolean => log.records.some(record => record.covers.includes(id))

export const uncoveredOf = (log: TouchLog): Touch[] => log.touches.filter(touch => !isCovered(log, touch.id))

// The file touch a change to `path` joins: the newest one for it while no
// record covers it. A change after it is covered opens a new touch.
export const openFileOf = (log: TouchLog, path: string): Touch | null =>
  log.touches.findLast(touch => touch.kind === 'file' && touch.target === path && !isCovered(log, touch.id)) ?? null

export function withTouch(log: TouchLog, touch: Omit<Touch, 'id' | 'isFlagged'>): { log: TouchLog; id: number } {
  const id = (log.touches.at(-1)?.id ?? 0) + 1

  return { log: { ...log, touches: [...log.touches, { ...touch, id, isFlagged: false }] }, id }
}

// Null: the file could not be diffed, so a diff it already has is kept.
export const withDiff = (log: TouchLog, id: number, diff: FileDiff | null): TouchLog => ({
  ...log,
  touches: log.touches.map(touch =>
    touch.id === id ? { ...touch, diff: diff ?? (touch.diff && { ...touch.diff, isOutOfDate: true }) } : touch,
  ),
})

const INPUT_LIMIT = 300

// Another tool's arguments as one line of JSON, cut short.
export function inputOf(input: Record<string, unknown>): string {
  const { tool, tool_use_id, agentId, consent, ...rest } = input
  const text = JSON.stringify(rest) ?? ''

  return text.length > INPUT_LIMIT ? `${text.slice(0, INPUT_LIMIT - 1)}…` : text
}

// A touch as one line: its id, its tool and what ran or which file.
export function touchLine(touch: Touch, cwd: string): string {
  if (touch.kind === 'file') return `#${touch.id} ${touch.tool} ${shownOf(touch.target, cwd)}${touch.diff === null ? '' : ` ${countsOf(touch.diff)}`}`

  return `#${touch.id} ${touch.tool} ${plain(touch.target)} (${touch.label})`
}

export const countsOf = (diff: FileDiff): string =>
  `+${diff.added} -${diff.removed}${diff.isOutOfDate ? ', out of date' : ''}`

type Given = { title: string; why: string; before: string | null; after: string | null; covers: number[] }

const textOf = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : null

// The touches one entry of `covers` names: an id (`#3` or `3`), a file's
// path, or what an action ran: part of it, or words that each appear in it, so
// an entry may leave out flags. Uncovered ones first, else every match.
function matchOf(log: TouchLog, entry: string, cwd: string): number[] {
  const id = /^#?(\d+)$/.exec(entry.trim())

  if (id !== null) return log.touches.some(touch => touch.id === Number(id[1])) ? [Number(id[1])] : []

  const path = resolve(entry.trim(), cwd)
  const wanted = plain(entry)
  const ran = (target: string) => {
    const words = new Set(plain(target).split(' '))

    return plain(target).includes(wanted) || wanted.split(' ').every(word => words.has(word))
  }
  const found = log.touches.filter(touch => (touch.kind === 'file' ? touch.target === path : ran(touch.target)))
  const open = found.filter(touch => !isCovered(log, touch.id))

  return (open.length > 0 ? open : found).map(touch => touch.id)
}

// Reads record_touch's arguments, or says what is wrong with them.
export function parseGiven(log: TouchLog, input: Record<string, unknown>, cwd: string): Given | { error: string } {
  const title = textOf(input.title)
  const why = textOf(input.why)
  const before = textOf(input.before)
  const after = textOf(input.after)
  const covers = input.covers

  if (title === null) return { error: 'title must be one line of text: what changed.' }
  if (why === null) return { error: 'why must be text: the reason for the change.' }
  if (!Array.isArray(covers) || covers.length === 0 || !covers.every(entry => typeof entry === 'string' || typeof entry === 'number')) {
    return { error: 'covers must be a list of touch ids (#3), file paths or commands.' }
  }

  const ids = new Set<number>()
  const missed: string[] = []

  for (const entry of covers) {
    const found = matchOf(log, String(entry), cwd)

    if (found.length === 0) missed.push(String(entry))
    for (const id of found) ids.add(id)
  }

  const open = uncoveredOf(log)
  const openText = open.length === 0 ? 'none' : open.map(touch => touchLine(touch, cwd)).join('; ')

  if (missed.length > 0) return { error: `No touch matches ${missed.join(', ')}. Touches without a record: ${openText}.` }

  const actions = log.touches.filter(touch => ids.has(touch.id) && touch.kind === 'action')

  if (actions.length > 0 && (before === null || after === null)) {
    return {
      error: `before and after are required when a record covers an outward action (${actions.map(touch => `#${touch.id}`).join(', ')}).`,
    }
  }

  return { title: plain(title), why, before, after, covers: [...ids].sort((a, b) => a - b) }
}

export function withRecord(log: TouchLog, given: Given): { log: TouchLog; record: TouchRecord } {
  const record: TouchRecord = { id: (log.records.at(-1)?.id ?? 0) + 1, ...given }

  return { log: { ...log, records: [...log.records, record] }, record }
}

// ---------------------------------------------------------------------------
// The saved logs: one for each session in `$.store`, as `{ savedAt, log }`.

// The most logs kept, a place for the session's own included.
export const MOST_LOGS = 20

export const keyOf = (sessionId: string): string => `log:${sessionId}`

type Fields = Readonly<Record<string, unknown>>

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null
const areTexts = (...values: unknown[]): boolean => values.every(value => typeof value === 'string')
const areNumbers = (...values: unknown[]): boolean => values.every(value => typeof value === 'number')
const isListOf = (value: unknown, isOne: (one: Fields) => boolean): boolean =>
  Array.isArray(value) && value.every(one => isFields(one) && isOne(one))

const isDiff = (diff: unknown): boolean =>
  diff === null ||
  (isFields(diff) &&
    areNumbers(diff.added, diff.removed, diff.cut) &&
    Array.isArray(diff.lines) &&
    areTexts(...diff.lines) &&
    typeof diff.isOutOfDate === 'boolean')

const isTouch = (one: Fields): boolean =>
  areNumbers(one.id) &&
  (one.kind === 'file' || one.kind === 'action') &&
  areTexts(one.tool, one.target, one.label, one.input) &&
  isDiff(one.diff) &&
  typeof one.isFlagged === 'boolean'

const isRecord = (one: Fields): boolean =>
  areNumbers(one.id) &&
  areTexts(one.title, one.why) &&
  [one.before, one.after].every(text => text === null || typeof text === 'string') &&
  Array.isArray(one.covers) &&
  areNumbers(...one.covers)

// The log `saved` holds for the session, or null when it holds anything else.
export function logIn(saved: unknown, sessionId: string): TouchLog | null {
  const log = isFields(saved) ? saved.log : null

  return isFields(log) &&
    log.sessionId === sessionId &&
    areTexts(log.cwd) &&
    isListOf(log.touches, isTouch) &&
    isListOf(log.records, isRecord)
    ? (log as unknown as TouchLog)
    : null
}

// When `saved` was saved. One that does not say counts as the oldest.
export const savedAtOf = (saved: unknown): number =>
  isFields(saved) && typeof saved.savedAt === 'number' ? saved.savedAt : 0

// ---------------------------------------------------------------------------
// The turn-end check.

// The touches the check asks about now: uncovered, and not asked about yet.
export const toFlagOf = (log: TouchLog): Touch[] => uncoveredOf(log).filter(touch => !touch.isFlagged)

export const flagged = (log: TouchLog, ids: readonly number[]): TouchLog => ({
  ...log,
  touches: log.touches.map(touch => (ids.includes(touch.id) ? { ...touch, isFlagged: true } : touch)),
})

export function flagText(touches: readonly Touch[], cwd: string): string {
  return [
    `Touch Log: ${touches.length === 1 ? 'this touch has' : 'these touches have'} no record yet:`,
    ...touches.map(touch => `- ${touchLine(touch, cwd)}`),
    `Call ${RECORD_TOOL} once per logical change to cover ${touches.length === 1 ? 'it' : 'them'} (by id, path or command), then finish. You are asked once per touch.`,
  ].join('\n')
}

// ---------------------------------------------------------------------------
// The work-log export.

// Inline code that holds any text, backticks included.
function code(text: string): string {
  const line = plain(text)
  const fence = line.includes('`') ? '``' : '`'

  return `${fence}${fence.length > 1 ? ' ' : ''}${line}${fence.length > 1 ? ' ' : ''}${fence}`
}

function whatOf(touch: Touch, cwd: string): string {
  if (touch.kind === 'action') return code(touch.target)

  const shown = code(shownOf(touch.target, cwd))

  return touch.diff === null ? `${shown} (not diffed)` : `${shown} (${countsOf(touch.diff)})`
}

export const dateOf = (ms: number): string => {
  const date = new Date(ms)
  const two = (n: number) => String(n).padStart(2, '0')

  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

// The highest `### Tn.` entry number in a work log, or 0.
export const lastEntryIn = (text: string): number =>
  Math.max(0, ...[...text.matchAll(/^### T(\d+)\./gm)].map(match => Number(match[1])))

// Entries join the file's last section when it is a work log, so one log keeps one heading.
const endsInWorkLog = (text: string): boolean => /^## Work log\b/.test([...text.matchAll(/^## .*$/gm)].at(-1)?.[0] ?? '')

export const rangeText = (first: number, last: number): string => (first === last ? `T${first}` : `T${first} to T${last}`)

// The records as work-log entries, `### Tn. Title` and its bullets, numbered on
// from the highest entry in `existing`, the file they will be appended to.
export function exportText(log: TouchLog, date: string, existing = ''): string {
  const { records } = log
  const byId = new Map(log.touches.map(touch => [touch.id, touch]))
  const start = lastEntryIn(existing)
  const blocks: string[] = []

  if (!endsInWorkLog(existing)) {
    const count = records.length === 1 ? 'One change' : `${records.length} changes`

    blocks.push(`## Work log: ${date}\n\n${count} from one session, ${rangeText(start + 1, start + records.length)}.`)
  }

  records.forEach((record, at) => {
    const touches = record.covers.flatMap(id => byId.get(id) ?? [])
    const lines = [
      `### T${start + at + 1}. ${record.title}`,
      '',
      `- **What:** ${touches.map(touch => whatOf(touch, log.cwd)).join(', ')}.`,
      `- **Why:** ${plain(record.why)}`,
    ]

    if (record.before !== null) lines.push(`- **Before:** ${plain(record.before)}`)
    if (record.after !== null) lines.push(`- **After:** ${plain(record.after)}`)
    blocks.push(lines.join('\n'))
  })

  const loose = uncoveredOf(log)

  if (loose.length > 0) {
    blocks.push(`Not written up: ${loose.map(touch => `#${touch.id} ${whatOf(touch, log.cwd)}`).join(', ')}.`)
  }

  return `${blocks.join('\n\n')}\n`
}

// `added` after all of `existing`, which is kept byte for byte, with a blank
// line between them.
export function appended(existing: string, added: string): string {
  const gap = existing === '' || existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n'

  return `${existing}${gap}${added}`
}
