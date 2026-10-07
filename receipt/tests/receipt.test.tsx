import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const MINUTE = 60_000
const NOW = Date.parse('2026-10-06T12:00:00Z')
const CWD = '/fixture'

// Stands in for the engine: a clock in memory, a session with an id, a start
// time and a price, tools that answer as the real ones do, and a record of
// what was copied, shown and opened.
function world(on: On) {
  const seen = {
    sessionId: 'aaaaaaaa-1111',
    usd: 1.5 as number | undefined,
    copied: [] as string[],
    toasts: [] as string[],
    opened: [] as string[],
  }
  const clock = mock.clock(on, { now: NOW })

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: seen.sessionId }))
  on('session.usage', () => ({
    value: {
      startedAt: NOW,
      context: { window: 200_000 },
      rateLimits: [],
      ...(seen.usd === undefined ? {} : { cost: { usd: seen.usd } }),
    },
  }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('prompt.submit', ($, e) => ({ text: e.text }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'helper-1' }))
  on('tool.call', ($, e) => {
    // The tools' arguments, read as the test wrote them.
    const given = e as unknown as Record<string, string>

    if (given.file_path?.includes('refused')) return { deny: 'not allowed' }
    if (e.tool === 'Edit') {
      return { result: { structuredPatch: [{ lines: [' kept', '-old', '+new', '+newer'] }] } }
    }
    if (e.tool === 'Write') {
      return given.file_path?.includes('existing')
        ? { result: { type: 'update', structuredPatch: [{ lines: ['-one', '-two', '+three'] }] } }
        : { result: { type: 'create', structuredPatch: [] } }
    }

    return { result: 'ran' }
  })
  on('ui.copy', ($, e) => {
    seen.copied.push(e.text)

    return { value: { isCopied: true as const } }
  })
  on('ui.toast', ($, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.open', ($, e) => {
    seen.opened.push(e.id)

    return { value: { isPlaced: true as const } }
  })
  on('ui.log', () => ({ value: undefined }))

  return { seen, clock }
}

const start = ($: Engine) => $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: true })
const send = ($: Engine, text: string, kind: 'composer' | 'task-notification' = 'composer') =>
  $.prompt.submit({ text, wait: false, origin: { kind } })
const receipt = ($: Engine) =>
  $.command.run({
    command: 'receipt',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 160 },
  })
const finish = ($: Engine, agentId?: string) =>
  $.turn.complete({
    answer: 'Done.',
    durationMs: 1000,
    isAborted: false,
    turnId: 'turn-1',
    reason: 'answer',
    ...(agentId === undefined ? {} : { agentId }),
    usage: {
      model: 'claude-opus-5-5',
      input_tokens: 1200,
      output_tokens: 300,
      cache_read_input_tokens: 40_000,
      cache_creation_input_tokens: 500,
    },
  })

const PANE = {
  component: 'Pane',
  requestId: 'receipt',
  props: {
    id: 'receipt',
    title: 'Receipt',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

// Fills a session: 2 prompts, 2 files read, 3 files changed, 2 commands,
// 2 searches, 1 helper, 2 turns and 12 minutes.
const work = async ($: Engine, clock: { advance: (ms: number) => Promise<unknown> }) => {
  await start($)
  await send($, 'fix the bug')
  await send($, 'now add a test')
  await send($, 'a background task finished', 'task-notification')
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/a.ts` })
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/a.ts` })
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/src/b.ts` })
  await $.tool.call({ tool: 'Read', file_path: `${CWD}/refused.ts` })
  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/a.ts`, old_string: 'old', new_string: 'new' })
  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/src/a.ts`, old_string: 'old', new_string: 'new' })
  await $.tool.call({ tool: 'Edit', file_path: `${CWD}/refused.ts`, old_string: 'old', new_string: 'new' })
  await $.tool.call({ tool: 'Write', file_path: `${CWD}/src/new.ts`, content: 'one\ntwo\nthree\n' })
  await $.tool.call({ tool: 'Write', file_path: `${CWD}/src/existing.ts`, content: 'three\n' })
  await $.tool.call({ tool: 'Bash', command: 'npm test' })
  await $.tool.call({ tool: 'Bash', command: 'git status' })
  await $.tool.call({ tool: 'WebSearch', query: 'vitest mock clock', mode: 'standard' })
  // Grep is a tool of other builds, so this build's table does not name it.
  await $.tool.call({ tool: 'Grep', pattern: 'TODO' } as unknown as Parameters<Engine['tool']['call']>[0])
  await $.agent.spawn({
    tool_use_id: 'toolu_1',
    prompt: 'look around',
    description: 'Look around',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
  })
  await finish($)
  await finish($, 'helper-1')
  await clock.advance(12 * MINUTE)
}

const EXPECTED = [
  '              CLAUDE CODE',
  '            Session receipt',
  '              No. aaaaaaaa',
  '----------------------------------------',
  'Prompts sent ......................... 2',
  'Files read ........................... 2',
  'Files changed ........................ 3',
  '  src/a.ts ....................... +4 -2',
  '  src/new.ts ..................... +3 -0',
  '  src/existing.ts ................ +1 -2',
  'Lines added ......................... +8',
  'Lines removed ....................... -4',
  'Commands run ......................... 2',
  'Searches ............................. 2',
  'Helpers sent ......................... 1',
  'Time ............................... 12m',
  '----------------------------------------',
  'Tokens in ........................ 2,400',
  'Tokens out ......................... 600',
  'Cache read ...................... 80,000',
  'Cache written .................... 1,000',
  'Tokens total .................... 84,000',
  '----------------------------------------',
  'TOTAL AT API PRICES .............. $1.50',
  '----------------------------------------',
  '          Thank you for coding',
].join('\n')

test('/receipt opens the panel', async ($, on) => {
  const { seen } = world(on)

  await start($)

  expect((await receipt($)).text).toBe('Receipt opened.')
  expect(seen.opened).toEqual(['receipt'])
})

test('Copy receipt copies the whole receipt as text on every surface', async ($, on) => {
  const { seen, clock } = world(on)

  await work($, clock)

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ plugin: 'receipt', surface, ...PANE })

    expect((await ui.find({ key: 'copy' }))?.text).toBe('Copy receipt')
    await ui.press({ key: 'copy' })

    expect(seen.copied.at(-1)).toBe(EXPECTED)
    expect(seen.toasts.at(-1)).toBe('Receipt copied.')
    await ui.unmount()
  }
})

test('the panel shows the counts, each changed file and the API price', async ($, on) => {
  const { clock } = world(on)

  await work($, clock)

  const terminal = await $.ui.mount({ plugin: 'receipt', surface: 'terminal', ...PANE })

  for (const line of EXPECTED.split('\n')) {
    expect(await terminal.find({ type: 'Text', text: line.trim() })).toBeDefined()
  }

  await terminal.unmount()

  const desktop = await $.ui.mount({ plugin: 'receipt', surface: 'desktop', ...PANE })

  expect(await desktop.find({ type: 'Text', text: 'src/existing.ts' })).toBeDefined()
  expect(await desktop.find({ type: 'Text', text: '+1 -2' })).toBeDefined()
  expect(await desktop.find({ type: 'Text', text: 'TOTAL AT API PRICES' })).toBeDefined()
  expect(await desktop.find({ type: 'Text', text: '$1.50' })).toBeDefined()
  await desktop.unmount()
})

test('a reload keeps the receipt, and a new session or a /clear starts a new one', async ($, on) => {
  const { seen, clock } = world(on)
  const copied = async () => {
    const ui = await $.ui.mount({ plugin: 'receipt', surface: 'terminal', ...PANE })

    await ui.press({ key: 'copy' })
    await ui.unmount()

    return seen.copied.at(-1) ?? ''
  }

  await work($, clock)
  await start($)
  expect(await copied()).toContain('Prompts sent ......................... 2')

  await $.session.end({ reason: 'clear', sessionId: seen.sessionId, resume: { id: seen.sessionId } })
  expect(await copied()).toContain('Prompts sent ......................... 0')
  expect(await copied()).toContain('Files changed ........................ 0')

  await send($, 'hello again')
  seen.sessionId = 'bbbbbbbb-2222'
  await start($)
  expect(await copied()).toContain('Prompts sent ......................... 1')

  seen.sessionId = 'cccccccc-3333'
  await start($)
  expect(await copied()).toContain('No. cccccccc')
  expect(await copied()).toContain('Prompts sent ......................... 0')
})

test('with no price from the engine the total says so', async ($, on) => {
  const { seen } = world(on)

  seen.usd = undefined
  await start($)

  const ui = await $.ui.mount({ plugin: 'receipt', surface: 'terminal', ...PANE })

  await ui.press({ key: 'copy' })
  expect(seen.copied.at(-1)).toContain('TOTAL AT API PRICES ...... not available')
  expect(seen.copied.at(-1)).toContain('Time .......................... under 1m')
  await ui.unmount()
})
