import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { describe, lineFor, took } from '../hooks/describe'
import { MAX_STEPS, droppedOf, endStep, rowsOf, startStep, summaryOf } from '../hooks/steps'
import type { Play } from '../types'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

// Stands in for the engine: tools that run, fail or are refused by the name
// of the file they touch, one the test holds open, and a record of what was
// opened and shown. Nothing here moves a panel's window: the kit answers no
// `$.ui.scroll`, so a test sees only that the panel works without it.
function world(on: On) {
  const seen = {
    release: () => {},
    isHeld: false,
    beneath: '',
    isPlaced: true,
    opened: [] as string[],
    toasts: [] as string[],
  }

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.call', async ($, e) => {
    const path = 'file_path' in e ? String(e.file_path) : ''

    if (seen.isHeld || path.includes('slow')) await new Promise<void>(resolve => (seen.release = resolve))
    if (path.includes('refused')) return { deny: 'not allowed' }
    if (path.includes('broken')) return { result: 'failed', text: 'failed', isError: true as const }

    return { result: 'ran' }
  })
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  // What is drawn above the prompt beneath this plugin: another plugin's bar
  // when the test names one, and otherwise nothing, as the engine draws.
  on('ui.render', ($, e) => {
    const { Box, Text } = $.ui.resolve(e)

    return <Box>{seen.beneath !== '' && <Text>{seen.beneath}</Text>}</Box>
  })
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('ui.open', ($, e) => {
    seen.opened.push(e.id)

    return seen.isPlaced
      ? { value: { isPlaced: true as const } }
      : { value: { isPlaced: false as const, reason: 'no surface places panes' } }
  })
  on('ui.toast', ($, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })

  return seen
}

const BAND = {
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isWorking: true,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const PANE = {
  component: 'Pane',
  requestId: 'play-by-play',
  props: {
    id: 'play-by-play',
    title: 'Steps',
    isFocused: true,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const command = ($: Engine, args: string, kind: 'composer' | 'plugin' = 'composer') =>
  $.command.run({
    command: 'play-by-play',
    args,
    origin: kind === 'composer' ? { kind } : { kind, name: 'other' },
    presentation: { isFullscreen: true, columns: 120 },
  })

const start = ($: Engine) => $.turn.start({ text: 'Raise the price', turnId: 'turn-1' })
const read = ($: Engine, file: string) => $.tool.call({ tool: 'Read', file_path: `/site/${file}` })
const end = ($: Engine, reason: 'answer' | 'aborted' = 'answer') =>
  $.turn.complete({
    answer: 'Done.',
    durationMs: 72000,
    isAborted: reason === 'aborted',
    turnId: 'turn-1',
    reason,
  })

const bar = ($: Engine, surface: 'terminal' | 'desktop' = 'terminal') =>
  $.ui.mount({ plugin: 'play-by-play', surface, ...BAND })
const panel = ($: Engine, surface: 'terminal' | 'desktop' = 'terminal') =>
  $.ui.mount({ plugin: 'play-by-play', surface, ...PANE })

// Every text of a drawing, top to bottom.
const textsOf = async (ui: Awaited<ReturnType<typeof bar>> | Awaited<ReturnType<typeof panel>>) =>
  (await ui.findAll({ type: 'Text' })).map(found => found.text)

test('the bar is one row that follows a task from its first step to done', async ($, on) => {
  const seen = world(on)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await bar($, surface)

    await start($)
    expect(await textsOf(ui)).toEqual(['▶', 'Thinking about the next step'])

    await read($, 'one.html')
    await read($, 'broken.html')
    await read($, 'refused.html')
    await read($, 'four.html')

    // Ended steps are in the panel, not on the bar. The bar counts the failed.
    expect(await textsOf(ui)).toEqual(['▶', 'Thinking about the next step', '2 failed'])

    seen.isHeld = true
    const edit = $.tool.call({
      tool: 'Edit',
      file_path: '/site/pricing.html',
      old_string: '$29',
      new_string: '$39',
    })

    while ((await textsOf(ui))[0] !== '▶ 5') await Promise.resolve()

    expect(await textsOf(ui)).toEqual(['▶ 5', 'Changing pricing.html "$29" → "$39"', '2 failed'])

    seen.isHeld = false
    seen.release()
    await edit
    await end($)

    expect(await textsOf(ui)).toEqual(['✓ Done', 'in 1m 12s · 5 steps', '2 failed'])
    expect((await ui.find({ key: 'steps' }))?.text).toBe('Steps')
    expect((await ui.find({ key: 'hide' }))?.text).toBe('Hide')
    await ui.unmount()
  }
})

test('the bar says how many more steps run beside the one it shows', async ($, on) => {
  const seen = world(on)
  const ui = await bar($)

  await start($)

  const first = read($, 'slow-one.html')

  while ((await textsOf(ui))[0] !== '▶ 1') await Promise.resolve()

  const releaseFirst = seen.release
  const second = read($, 'slow-two.html')

  while ((await textsOf(ui))[0] !== '▶ 2') await Promise.resolve()

  expect(await textsOf(ui)).toEqual(['▶ 2', 'Reading slow-two.html · +1 more'])

  seen.release()
  await second
  expect(await textsOf(ui)).toEqual(['▶ 1', 'Reading slow-one.html'])

  releaseFirst()
  await first
  await ui.unmount()
})

test('the bar is drawn with the bar of the plugin beneath, not in its place', async ($, on) => {
  const seen = world(on)

  seen.beneath = 'Save point 1'

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await bar($, surface)

    await start($)
    expect(await textsOf(ui)).toEqual(['▶', 'Thinking about the next step', 'Save point 1'])

    await end($)
    expect(await textsOf(ui)).toEqual(['✓ Done', 'in 1m 12s · 0 steps', 'Save point 1'])
    await ui.unmount()
  }
})

test('an interrupted task reads as stopped, and a helper turn ends nothing', async ($, on) => {
  world(on)

  const ui = await bar($)

  await start($)
  await $.turn.complete({
    answer: 'Found it.',
    durationMs: 5,
    isAborted: false,
    turnId: 'turn-2',
    reason: 'answer',
    agentId: 'agent-1',
  })

  expect((await textsOf(ui))[0]).toBe('▶')

  await end($, 'aborted')

  expect(await textsOf(ui)).toEqual(['✗ Stopped', 'after 1m 12s · 0 steps'])
  await ui.unmount()
})

test('Hide takes the bar down and says how to bring it back', async ($, on) => {
  const seen = world(on)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await bar($, surface)

    await command($, 'on')
    await start($)
    expect((await ui.find({ key: 'hide' }))?.props.hotkey).toBe('h')

    await ui.press({ key: 'hide' })

    expect(await ui.find({ type: 'Text' })).toBeUndefined()
    expect(seen.toasts.at(-1)).toBe('Play-by-Play is hidden. /play-by-play on shows it.')
    expect((await command($, '', 'plugin')).text).toContain('Play-by-Play is off.')
    await ui.unmount()
  }
})

test('Steps opens the panel', async ($, on) => {
  const seen = world(on)
  const ui = await bar($)

  await start($)
  expect((await ui.find({ key: 'steps' }))?.props.hotkey).toBe('s')

  await ui.press({ key: 'steps' })

  expect(seen.opened).toEqual(['play-by-play'])
  await ui.unmount()
})

test('the panel lists every step in order with how it ended, and the one still running', async ($, on) => {
  const seen = world(on)
  const empty = await panel($)

  expect(await textsOf(empty)).toEqual(['Waiting for a task', 'No steps yet.'])
  await empty.unmount()

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await panel($, surface)

    await start($)
    await read($, 'one.html')
    await read($, 'broken.html')
    await read($, 'refused.html')
    await read($, 'four.html')

    const held = read($, 'slow.html')

    while (!(await textsOf(ui)).includes('▶')) await Promise.resolve()

    expect(await textsOf(ui)).toEqual([
      'Working · 5 steps · 2 failed',
      ...['1', '✓', 'Reading one.html'],
      ...['2', '✗', 'Reading broken.html'],
      ...['3', '✗', 'Reading refused.html'],
      ...['4', '✓', 'Reading four.html'],
      ...['5', '▶', 'Reading slow.html'],
    ])

    seen.release()
    await held
    await end($)

    expect((await textsOf(ui))[0]).toBe('Done in 1m 12s · 5 steps · 2 failed')
    expect((await textsOf(ui)).slice(-3)).toEqual(['5', '✓', 'Reading slow.html'])
    await ui.unmount()
  }
})

test('Failed lists the failed steps alone, and All lists them all again', async ($, on) => {
  world(on)

  const ui = await panel($)

  await start($)
  await read($, 'one.html')

  expect((await ui.find({ key: 'all' }))?.props.variant).toBe('primary')
  expect((await ui.find({ key: 'failed' }))?.props.variant).toBeUndefined()

  await ui.press({ key: 'failed' })

  expect((await ui.find({ key: 'failed' }))?.props.variant).toBe('primary')
  expect(await textsOf(ui)).toEqual(['Working · 1 step', 'No failed steps.'])

  await read($, 'broken.html')
  await read($, 'three.html')

  expect(await textsOf(ui)).toEqual(['Working · 3 steps · 1 failed', '2', '✗', 'Reading broken.html'])

  await ui.press({ key: 'all' })

  expect((await textsOf(ui)).filter(text => text.startsWith('Reading'))).toEqual([
    'Reading one.html',
    'Reading broken.html',
    'Reading three.html',
  ])

  // Latest moves the window to the newest step. Where the window cannot be
  // moved the press changes nothing.
  expect((await ui.find({ key: 'latest' }))?.props.hotkey).toBe('l')
  await ui.press({ key: 'latest' })
  expect((await textsOf(ui))[0]).toBe('Working · 3 steps · 1 failed')
  await ui.unmount()
})

test('/play-by-play off hides the bar and on shows the task where it stands', async ($, on) => {
  world(on)

  const ui = await bar($)

  expect(await ui.find({ type: 'Text' })).toBeUndefined()
  expect((await command($, 'off')).text).toBe('Play-by-Play is off.')

  await start($)
  await read($, 'broken.html')

  expect(await ui.find({ type: 'Text' })).toBeUndefined()
  expect((await command($, ' ON ')).text).toBe('Play-by-Play is on.')
  expect(await textsOf(ui)).toEqual(['▶', 'Thinking about the next step', '1 failed'])
  await ui.unmount()
})

test('/play-by-play alone opens the panel for the person, and for no one else', async ($, on) => {
  const seen = world(on)

  expect((await command($, '', 'plugin')).text).toContain('Play-by-Play is on.')
  expect(seen.opened).toEqual([])

  const answer = (await command($, '')).text

  expect(answer).toContain('Play-by-Play is on.')
  expect(answer).toContain('/play-by-play       open the list of steps')
  expect(seen.opened).toEqual(['play-by-play'])
})

test('only the person can hide or show the bar', async ($, on) => {
  world(on)

  const ui = await bar($)

  await start($)

  expect((await command($, 'off', 'plugin')).text).toBe('Only the person can hide or show the bar.')
  expect((await textsOf(ui))[0]).toBe('▶')
  await ui.unmount()
})

test('a long task keeps its newest 500 steps, and counts them all', async () => {
  let play: Play = { status: 'working', step: 0, running: [], steps: [], failed: 0, durationMs: 0 }

  for (let n = 1; n <= 510; n++) {
    play = endStep(startStep(play, `call-${n}`, `Reading ${n}.html`), `call-${n}`, n % 100 !== 0)
  }

  expect(play.steps).toHaveLength(MAX_STEPS)
  expect(rowsOf(play, 'all')[0]).toEqual({ n: 11, mark: 'ok', text: 'Reading 11.html' })
  expect(droppedOf(play)).toBe(10)
  expect(summaryOf(play)).toBe('Working · 510 steps · 5 failed')
  expect(rowsOf(play, 'failed').map(row => row.n)).toEqual([100, 200, 300, 400, 500])
})

test('a task kept from before the bar listed every step draws with none', async () => {
  // What a session reloaded onto this version still holds.
  const old = { status: 'working', step: 4, running: [], recent: [{ text: 'Reading a.html', isOk: true }], durationMs: 0 }
  const play = old as unknown as Play

  expect(rowsOf(play, 'all')).toEqual([])
  expect(summaryOf(play)).toBe('Working · 4 steps')
  expect(droppedOf(play)).toBe(4)
})

test('a step is said in plain words', async () => {
  const edit = { tool: 'Edit', file_path: 'C:\\site\\pricing.html' }

  expect(describe({ ...edit, old_string: '$29', new_string: '$39' })).toBe(
    'Changing pricing.html "$29" → "$39"',
  )
  expect(describe({ ...edit, old_string: '<b>Sale</b>', new_string: '' })).toBe(
    'Removing "<b>Sale</b>" from pricing.html',
  )
  expect(
    describe({ ...edit, old_string: '\n  const price = computeTheMonthlyPrice(plan)\n}', new_string: 'x' }),
  ).toBe('Changing pricing.html "const price = computeTh…" → "x"')
  expect(describe({ tool: 'Write', file_path: '/site/about.html' })).toBe('Writing about.html')
  // The command itself, never the agent's own words for it.
  expect(describe({ tool: 'Bash', command: 'npm test', description: 'Run the tests' })).toBe(
    'Running npm test',
  )
  expect(describe({ tool: 'Bash', command: 'npm  test\n' })).toBe('Running npm test')
  expect(describe({ tool: 'Grep', pattern: 'price' })).toBe('Searching the files for "price"')
  expect(describe({ tool: 'WebFetch', url: 'https://example.com/pricing?x=1' })).toBe(
    'Opening example.com',
  )
  expect(describe({ tool: 'Agent', description: 'Find the price', prompt: '...' })).toBe(
    'Starting a helper: Find the price',
  )
  expect(describe({ tool: 'mcp__github__create_issue' })).toBe('Using create issue (github)')
  expect(describe({ tool: 'Monitor' })).toBe('Using Monitor')
})

test("a helper's line says whose it is, and no line draws what a terminal acts on", async () => {
  const call = { tool: 'Read', file_path: '/site/\u001b[2Jpricing\u200b.html' }

  expect(lineFor(call, undefined)).toBe('Reading [2Jpricing.html')
  expect(lineFor(call, 'agent-1')).toBe('Helper: Reading [2Jpricing.html')
  expect(lineFor({ tool: 'Bash', command: 'x'.repeat(300) }, undefined).length).toBe(100)
})

test('a duration reads as seconds, minutes or hours', async () => {
  expect(took(400)).toBe('0s')
  expect(took(8200)).toBe('8s')
  expect(took(72000)).toBe('1m 12s')
  expect(took(3840000)).toBe('1h 4m')
})
