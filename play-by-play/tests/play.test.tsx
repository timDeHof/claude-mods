import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { describe, lineFor, took } from '../hooks/describe'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

// Stands in for the engine: tools that run, fail or are refused by the name
// of the file they touch, and one the test holds open.
function world(on: On) {
  const seen = { release: () => {}, isHeld: false, beneath: '' }

  on('tool.call', async ($, e) => {
    const path = 'file_path' in e ? String(e.file_path) : ''

    if (seen.isHeld) await new Promise<void>(resolve => (seen.release = resolve))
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

test('the bar follows a task from its first step to done', async ($, on) => {
  const seen = world(on)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'play-by-play', surface, ...BAND })
    const has = async (text: string | RegExp) => (await ui.find({ type: 'Text', text })) !== undefined

    await start($)

    expect(await has('▶ NOW')).toBe(true)
    expect(await has('Thinking about the next step')).toBe(true)

    await read($, 'one.html')
    await read($, 'broken.html')
    await read($, 'refused.html')
    await read($, 'four.html')

    expect(await has('✓ Reading four.html')).toBe(true)
    expect(await has('✗ Reading refused.html')).toBe(true)
    expect(await has('✗ Reading broken.html')).toBe(true)
    // Only the last three ended steps are listed.
    expect(await has(/Reading one\.html/)).toBe(false)

    seen.isHeld = true
    const edit = $.tool.call({
      tool: 'Edit',
      file_path: '/site/pricing.html',
      old_string: '$29',
      new_string: '$39',
    })

    while (!(await has('step 5'))) await Promise.resolve()

    expect(await has('Changing pricing.html "$29" → "$39"')).toBe(true)
    expect(await has('✓ Changing pricing.html')).toBe(false)

    seen.isHeld = false
    seen.release()
    await edit
    await end($)

    expect(await has('✓ DONE')).toBe(true)
    expect(await has('in 1m 12s · 5 steps')).toBe(true)
    expect(await has('▶ NOW')).toBe(false)
    await ui.unmount()
  }
})

test('the bar is drawn with the bar of the plugin beneath, not in its place', async ($, on) => {
  const seen = world(on)

  seen.beneath = 'Save point 1'

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'play-by-play', surface, ...BAND })
    const has = async (text: string | RegExp) => (await ui.find({ type: 'Text', text })) !== undefined

    await start($)

    expect(await has('▶ NOW')).toBe(true)
    expect(await has('Save point 1')).toBe(true)

    await end($)

    expect(await has('✓ DONE')).toBe(true)
    expect(await has('Save point 1')).toBe(true)
    await ui.unmount()
  }
})

test('an interrupted task reads as stopped, and a helper turn ends nothing', async ($, on) => {
  world(on)

  const ui = await $.ui.mount({ plugin: 'play-by-play', surface: 'terminal', ...BAND })

  await start($)
  await $.turn.complete({
    answer: 'Found it.',
    durationMs: 5,
    isAborted: false,
    turnId: 'turn-2',
    reason: 'answer',
    agentId: 'agent-1',
  })

  expect(await ui.find({ type: 'Text', text: '▶ NOW' })).toBeDefined()

  await end($, 'aborted')

  expect(await ui.find({ type: 'Text', text: '✗ STOPPED' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'after 1m 12s · 0 steps' })).toBeDefined()
  await ui.unmount()
})

test('/play-by-play off hides the bar and on shows the task where it stands', async ($, on) => {
  world(on)

  const ui = await $.ui.mount({ plugin: 'play-by-play', surface: 'terminal', ...BAND })

  expect(await ui.find({ type: 'Text' })).toBeUndefined()
  expect((await command($, '')).text).toContain('Play-by-Play is on.')
  expect((await command($, 'off')).text).toBe('Play-by-Play is off.')

  await start($)
  await read($, 'one.html')

  expect(await ui.find({ type: 'Text' })).toBeUndefined()
  expect((await command($, ' ON ')).text).toBe('Play-by-Play is on.')
  expect(await ui.find({ type: 'Text', text: '✓ Reading one.html' })).toBeDefined()
  await ui.unmount()
})

test('only the person can hide or show the bar', async ($, on) => {
  world(on)

  const ui = await $.ui.mount({ plugin: 'play-by-play', surface: 'terminal', ...BAND })

  await start($)

  expect((await command($, 'off', 'plugin')).text).toBe('Only the person can hide or show the bar.')
  expect(await ui.find({ type: 'Text', text: '▶ NOW' })).toBeDefined()
  expect((await command($, '', 'plugin')).text).toContain('Play-by-Play is on.')
  await ui.unmount()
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
