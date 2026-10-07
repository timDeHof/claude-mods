import type { EngineInterface, Register } from 'claude-code'

type Sound = 'done' | 'need_you' | 'oops'

const AFTER_KEY = 'afterSeconds'
const MUTED_KEY = 'isMuted'
const DEFAULT_AFTER = 20
const MAX_FILES_SHOWN = 3
const FILE_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit'])
const FALLBACK: Record<Sound, string> = {
  done: '/System/Library/Sounds/Glass.aiff',
  need_you: '/System/Library/Sounds/Funk.aiff',
  oops: '/System/Library/Sounds/Basso.aiff',
}

const soundPath = async ($: EngineInterface, sound: Sound) => {
  const own = `${$.plugin.root}/sounds/${sound}.wav`
  const stat = await $.fs.stat(own).catch(() => undefined)

  return stat?.kind === 'file' ? own : FALLBACK[sound]
}

const play = async ($: EngineInterface, sound: Sound) => {
  const path = await soundPath($, sound)
  const ran = await $.process.run(['afplay', path], { timeoutMs: 10_000 })

  if (ran.exitCode !== 0) {
    throw new Error(ran.stderr.trim() || `afplay exited ${ran.exitCode}`)
  }

  return path
}

// Never awaited by an event hook: the sound must not hold up a dialog or a turn's end.
const playQuietly = ($: EngineInterface, sound: Sound) => {
  void (async () => {
    if (!(await readMuted($))) {
      await play($, sound)
    }
  })().catch(error => $.ui.log(`could not play ${sound}: ${String(error)}`, { to: 'debug' }))
}

const readMuted = async ($: EngineInterface) => (await $.store.get(MUTED_KEY)) === true

const readAfter = async ($: EngineInterface) => {
  const stored = await $.store.get(AFTER_KEY)

  return typeof stored === 'number' && stored >= 0 ? stored : DEFAULT_AFTER
}

const formatDuration = (ms: number) => {
  const seconds = Math.round(ms / 1000)

  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

const formatFiles = (files: readonly string[], cwd: string) => {
  if (files.length === 0) {
    return 'no files changed'
  }

  const names = files.map(file => (file.startsWith(`${cwd}/`) ? file.slice(cwd.length + 1) : file))
  const shown = names.slice(0, MAX_FILES_SHOWN).join(', ')
  const rest = names.length - MAX_FILES_SHOWN
  const count = `${names.length} ${names.length === 1 ? 'file' : 'files'} changed`

  return rest > 0 ? `${count}: ${shown}, +${rest} more` : `${count}: ${shown}`
}

const formatFailure = (reason: 'error' | 'refusal', ms: number) => {
  const cause = reason === 'refusal' ? 'the model refused' : 'an error ended the task'

  return `Oops, ${cause} after ${formatDuration(ms)}`
}

const describeRequest = (tool: string, input: unknown) => {
  if (tool === 'AskUserQuestion') {
    return 'Claude has a question for you'
  }

  const fields = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>
  const detail = [fields.command, fields.file_path].find(field => typeof field === 'string')

  return typeof detail === 'string'
    ? `Need your OK: ${tool} ${detail.slice(0, 60)}`
    : `Need your OK: ${tool}`
}

export const register: Register = on => {
  const changed = new Set<string>()

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tim-test',
      description: 'Play the done sound, or with "oops" the failure sound and its pop-up',
      argumentHint: '[oops]',
    })
    await $.command.register({
      name: 'tim-after',
      description: 'Set how many seconds a task must take before the done sound (0 = every task)',
      argumentHint: '[seconds]',
    })
    await $.command.register({
      name: 'tim-mute',
      description: 'Turn the sounds off or back on; the pop-ups stay',
    })

    return next(e)
  })

  on('command.run', { command: 'tim-test' }, async ($, e) => {
    const typed = e.args.trim()

    if (typed !== '' && typed !== 'oops') {
      return { text: `"${typed}" is not a test. Use /tim-test or /tim-test oops.` }
    }

    const sound: Sound = typed === 'oops' ? 'oops' : 'done'

    try {
      const path = await play($, sound)

      if (sound === 'oops') {
        $.ui.toast(formatFailure('error', 0), { timeoutMs: 30_000 })
      }

      return { text: `Played ${path}` }
    } catch (error) {
      return { text: `Could not play the ${sound} sound: ${String(error)}` }
    }
  })

  on('command.run', { command: 'tim-after' }, async ($, e) => {
    const typed = e.args.trim()

    if (typed === '') {
      return { text: `The done sound plays after ${await readAfter($)}s. Change it with /tim-after <seconds>.` }
    }

    const seconds = Number(typed)

    if (!Number.isFinite(seconds) || seconds < 0) {
      return { text: `"${typed}" is not a number of seconds. Example: /tim-after 30 (0 = after every task).` }
    }

    await $.store.set(AFTER_KEY, seconds)

    return {
      text: seconds === 0
        ? 'The done sound now plays after every task.'
        : `The done sound now plays after tasks longer than ${seconds}s.`,
    }
  })

  on('command.run', { command: 'tim-mute' }, async $ => {
    const isMuted = !(await readMuted($))
    await $.store.set(MUTED_KEY, isMuted)

    return {
      text: isMuted
        ? 'Sounds are off. Pop-ups still show. Run /tim-mute again to turn sounds back on.'
        : 'Sounds are back on.',
    }
  })

  on('turn.start', ($, e, next) => {
    changed.clear()

    return next(e)
  })

  on('tool.call', async ($, e, next) => {
    const ran = await next(e)
    const hasChangedFile = FILE_TOOLS.has(e.tool) && ran.deny === undefined && ran.isError !== true
    const path = (e as { file_path?: unknown; notebook_path?: unknown }).file_path
      ?? (e as { notebook_path?: unknown }).notebook_path

    if (hasChangedFile && typeof path === 'string') {
      changed.add(path)
    }

    return ran
  })

  on('classic.PermissionRequest', ($, e, next) => {
    playQuietly($, 'need_you')
    $.ui.toast(describeRequest(e.tool_name, e.tool_input), { timeoutMs: 30_000 })

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    // A subagent's turn ends inside the task: only the main loop's end counts.
    if (e.agentId !== undefined) {
      return next(e)
    }

    if (e.reason === 'error' || e.reason === 'refusal') {
      playQuietly($, 'oops')
      $.ui.toast(formatFailure(e.reason, e.durationMs), { timeoutMs: 30_000 })

      return next(e)
    }

    const after = await readAfter($)
    const isLongEnough = after === 0 || e.durationMs > after * 1000

    if (e.reason === 'answer' && isLongEnough) {
      const cwd = await $.session.cwd()
      playQuietly($, 'done')
      $.ui.toast(`Done in ${formatDuration(e.durationMs)}, ${formatFiles([...changed], cwd)}`, {
        timeoutMs: 10_000,
      })
    }

    return next(e)
  })
}
