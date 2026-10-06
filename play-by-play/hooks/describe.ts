// What one line of the bar is cut to.
const LINE_LIMIT = 100
// What a quoted piece of an edit or a search is cut to.
const QUOTE_LIMIT = 24

// What a terminal draws as nothing or acts on: control, format, private-use,
// unassigned and lone-surrogate characters, everything Unicode marks as
// ignorable by default, and the blank Braille cell.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Default_Ignorable_Code_Point}⠀]/gu

const clip = (text: string, limit: number): string =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text

// Text on one line, with nothing a terminal hides or acts on. Tool arguments
// are the model's words about files and pages it read, so not trusted to draw.
function plain(text: string): string {
  return text.replace(/\s+/g, ' ').replace(HIDDEN, '').trim()
}

// The first line of `text` that holds anything, quoted and cut short.
function quote(text: string): string {
  const line = text.split('\n').map(plain).find(one => one !== '') ?? ''

  return `"${clip(line, QUOTE_LIMIT)}"`
}

// The file's name without its folders.
function fileOf(path: unknown): string {
  const name = plain(text(path)).split(/[\\/]/).filter(Boolean).at(-1)

  return name ?? 'a file'
}

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return 'a web page'
  }
}

type Call = { tool: string } & Record<string, unknown>

function edit(call: Call): string {
  const file = fileOf(call.file_path)
  const from = text(call.old_string)
  const to = text(call.new_string)

  if (from.trim() === '') return `Adding ${quote(to)} to ${file}`
  if (to.trim() === '') return `Removing ${quote(from)} from ${file}`

  return `Changing ${file} ${quote(from)} → ${quote(to)}`
}

// An MCP tool is listed as `mcp__<server>__<name>`.
function other(tool: string): string {
  const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? []

  return name === undefined ? `Using ${tool}` : `Using ${name.replace(/_/g, ' ')} (${server})`
}

// What a tool call is doing, in words a person who never saw the tool reads.
export function describe(call: Call): string {
  const said = plain(text(call.description))

  switch (call.tool) {
    case 'Edit':
      return edit(call)
    case 'Write':
      return `Writing ${fileOf(call.file_path)}`
    case 'Read':
      return `Reading ${fileOf(call.file_path)}`
    case 'NotebookEdit':
      return `Changing notebook ${fileOf(call.notebook_path)}`
    // The command itself: the agent's own words for it could say anything.
    case 'Bash':
      return `Running ${plain(text(call.command))}`
    case 'Grep':
      return `Searching the files for ${quote(text(call.pattern))}`
    case 'Glob':
      return `Looking for files named like ${quote(text(call.pattern))}`
    case 'WebFetch':
      return `Opening ${hostOf(text(call.url))}`
    case 'WebSearch':
      return `Searching the web for ${quote(text(call.query))}`
    case 'Agent':
      return said === '' ? 'Starting a helper' : `Starting a helper: ${said}`
    case 'Skill':
      return `Loading the ${plain(text(call.skill))} skill`
    case 'TodoWrite':
      return 'Updating the to-do list'
    case 'AskUserQuestion':
      return 'Asking you a question'
    default:
      return other(plain(call.tool))
  }
}

// One line of the bar: a helper's steps say whose they are.
export function lineFor(call: Call, agentId: string | undefined): string {
  return clip(`${agentId === undefined ? '' : 'Helper: '}${describe(call)}`, LINE_LIMIT)
}

// `8s`, `1m 12s`, `1h 4m`.
export function took(durationMs: number): string {
  const seconds = Math.max(0, Math.round(durationMs / 1000))
  const minutes = Math.floor(seconds / 60)

  if (minutes === 0) return `${seconds}s`
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`

  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}
