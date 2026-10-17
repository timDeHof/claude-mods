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

// The words an agent starts a step's description with, as `ing` says them.
const VERBS = new Set(
  (
    'add analyze apply build call cancel change check clean clone close commit compare compile ' +
    'confirm convert copy count create debug delete deploy describe download edit execute extract ' +
    'fetch find fix format generate get inspect install kill launch lint list load locate look make ' +
    'measure merge move open parse print profile publish pull push query read rebase refresh remove ' +
    'rename render replace reset restore run save scan search see send set show sort stage start ' +
    'stop sync test trace uninstall update upload validate verify view wait watch write'
  ).split(' '),
)
// The verbs whose last letter is doubled before -ing.
const DOUBLED = new Set(['commit', 'debug', 'get', 'run', 'scan', 'set', 'stop'])

// `Run the tests` as `Running the tests`. Words that start with no verb the
// list knows are kept as they are.
function ing(phrase: string): string {
  const [first = '', ...rest] = phrase.split(' ')
  const verb = first.toLowerCase()
  let said = first

  if (VERBS.has(verb)) {
    if (DOUBLED.has(verb)) said = `${verb}${verb.at(-1)}ing`
    else if (/[^e]e$/.test(verb)) said = `${verb.slice(0, -1)}ing`
    else said = `${verb}ing`
  }

  return [said.charAt(0).toUpperCase() + said.slice(1), ...rest].join(' ')
}

// The first word of `words` that is no flag.
const argOf = (words: string[]) => words.find(word => !word.startsWith('-'))

const GIT: Record<string, string> = {
  status: 'Checking git status',
  diff: 'Comparing changes',
  log: 'Reading git history',
  fetch: 'Fetching from the remote',
  pull: 'Pulling changes',
  push: 'Pushing the branch',
  commit: 'Committing changes',
  checkout: 'Switching branches',
  switch: 'Switching branches',
}
const GH_PR: Record<string, string> = {
  view: 'Reading the pull request',
  create: 'Opening a pull request',
  checks: 'Checking CI',
}
const SCRIPT = /\.(py|js|mjs|cjs|ts|tsx)$/
// What joins, chains, pipes, redirects or substitutes commands. A command
// with any of them is more than one, and said as it is.
const COMPOUND = /[;&|`<>\n]|\$\(/
const CD = /^cd \S+ && /

// What a common command does, or nothing for one this does not know.
function knownCommand(command: string): string | undefined {
  const [name = '', sub = '', ...rest] = command.replace(CD, '').split(' ')
  const args = [sub, ...rest]

  switch (name) {
    case 'git':
      return GIT[sub]
    case 'npm':
    case 'pnpm':
    case 'yarn':
    case 'bun':
      if (sub === 'test' || sub === 't') return 'Running the tests'
      if (sub === 'install' || sub === 'i') return 'Installing packages'
      if (sub === 'run' && rest[0] !== undefined) return `Running the ${rest[0]} script`
      if (name === 'bun' && SCRIPT.test(sub)) return `Running ${fileOf(sub)}`

      return undefined
    case 'gh':
      return sub === 'pr' ? GH_PR[rest[0] ?? ''] : undefined
    case 'ls': {
      const dir = argOf(args)

      return dir === undefined || dir === '' ? 'Listing the folder' : `Listing ${fileOf(dir)}`
    }
    case 'cat':
    case 'head':
    case 'tail': {
      // `-n 20` takes a value: the file is the last word.
      const file = args.at(-1)

      return file === undefined || file.startsWith('-') ? undefined : `Reading ${fileOf(file)}`
    }
    case 'grep':
    case 'rg':
      return 'Searching the files'
    case 'mkdir':
      return 'Making a folder'
    case 'rm': {
      const file = argOf(args)

      return file === undefined ? undefined : `Removing ${fileOf(file)}`
    }
    case 'curl':
    case 'wget': {
      const url = args.find(word => /^https?:\/\//.test(word))

      return url === undefined ? undefined : `Opening ${hostOf(url)}`
    }
    case 'python':
    case 'python3':
    case 'node':
    case 'tsx':
      return SCRIPT.test(sub) ? `Running ${fileOf(sub)}` : undefined
    default:
      return undefined
  }
}

// A command, said as what it is for, with the command itself as its detail
// for the panel. The agent's words for it come first: they say why. With
// none, a common command says what it does, and any other is said as is.
function bash(call: Call): { text: string; detail?: string } {
  const command = plain(text(call.command))
  const said = plain(text(call.description))
  // Read before `plain` makes a newline a space.
  const isSimple = !COMPOUND.test(text(call.command).trim().replace(CD, ''))
  let known: string | undefined = ing(said)

  if (said === '') known = isSimple ? knownCommand(command) : undefined

  return known === undefined ? { text: `Running ${command}` } : { text: known, detail: command }
}

// What an edit changed, for the panel: `"$29" → "$39"`. An empty side is
// `""`, so an addition or a removal reads the same way.
function changeOf(call: Call): string {
  return `${quote(text(call.old_string))} → ${quote(text(call.new_string))}`
}

// The servers whose names are not said as they are written.
const SERVERS: Record<string, string> = { aws: 'AWS', 'claude-in-chrome': 'Chrome', github: 'GitHub' }

// `claude_ai_Google_Calendar` as `Google Calendar`, `plugin_aws-core_aws-mcp`
// as `AWS`.
function serverOf(server: string): string {
  const name = server
    .replace(/^claude_ai_/, '')
    .replace(/^plugin_[^_]+_/, '')
    .replace(/-mcp$/, '')
    .replace(/_/g, ' ')

  return SERVERS[name.toLowerCase()] ?? name.charAt(0).toUpperCase() + name.slice(1)
}

// An MCP tool is listed as `mcp__<server>__<name>`, and said from its name's
// first verb on: `aws___run_script` is `Running script`.
function other(call: Call): string {
  const tool = plain(call.tool)
  const [, server, name] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? []

  if (server === undefined || name === undefined) return `Using ${tool}`

  const said = plain(text(call.description))
  const words = name
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[_\s]+/)
    .filter(Boolean)
  const verb = words.findIndex(word => VERBS.has(word))
  let what = ing(said)

  if (said === '') what = verb === -1 ? `Using ${words.join(' ')}` : ing(words.slice(verb).join(' '))

  return `${what} in ${serverOf(server)}`
}

// What a tool call is doing, in words a person who never saw the tool reads.
export function describe(call: Call): string {
  const said = plain(text(call.description))

  switch (call.tool) {
    case 'Edit':
      return `Editing ${fileOf(call.file_path)}`
    case 'Write':
      return `Writing ${fileOf(call.file_path)}`
    case 'Read':
      return `Reading ${fileOf(call.file_path)}`
    case 'NotebookEdit':
      return `Changing notebook ${fileOf(call.notebook_path)}`
    case 'Bash':
      return bash(call).text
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
      return other(call)
  }
}

// The command a step ran, shown beside its line in the panel so the agent's
// words for it can be checked. Nothing for a step whose line is the command.
// For another server's tool, the tool's own name, and for an edit what it
// changed.
export function detailFor(call: Call): string | undefined {
  const name = /^mcp__.+?__(.+)$/.exec(plain(call.tool))?.[1]
  let detail = name

  if (call.tool === 'Bash') detail = bash(call).detail
  if (call.tool === 'Edit') detail = changeOf(call)

  return detail === undefined ? undefined : clip(detail, LINE_LIMIT)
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
