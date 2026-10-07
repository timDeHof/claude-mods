import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const NOW = Date.parse('2026-10-06T12:00:00Z')
const WINDOW = 200_000

// Stands in for the engine: a clock and a store in memory, and a record of
// the status line, the pop-ups and the panes opened.
function world(on: On, stored: Record<string, unknown> = {}) {
  const seen = { status: [] as (string | undefined)[], toasts: [] as string[], opened: [] as string[] }
  const clock = mock.clock(on, { now: NOW })

  mock.store(on, stored)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('session.usage', () => ({ value: { startedAt: NOW, context: { window: WINDOW }, rateLimits: [] } }))
  on('session.measure', ($, e) => ({ changed: e.changed }))
  on('ui.status', ($, e) => {
    seen.status.push(e.text)

    return { value: undefined }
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

const measure = ($: Engine, fiveHour: number, weekly: number, context: number, refillIn = 2 * HOUR + 14 * MINUTE) =>
  $.session.measure({
    context: { window: WINDOW, tokens: (WINDOW * context) / 100, percent: context },
    rateLimits: [
      { kind: 'five_hour', percentUsed: fiveHour, resetsAt: new Date(NOW + refillIn).toISOString() },
      { kind: 'seven_day', percentUsed: weekly, resetsAt: new Date(NOW + 72 * HOUR).toISOString() },
    ],
    changed: ['context', 'rateLimits'],
  })

const fuel = ($: Engine, args = '') =>
  $.command.run({
    command: 'fuel',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })

const PANE = {
  component: 'Pane',
  requestId: 'fuel',
  props: {
    id: 'fuel',
    title: 'Fuel Gauge',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 30 },
    view: {},
  },
} as const

test('the status line shows the 5-hour bar, percent and refill, the week and the context', async ($, on) => {
  const { seen } = world(on)

  await measure($, 23, 61, 84)

  expect(seen.status.at(-1)).toBe('⛽ 5h 🟢 ▰▰▱▱▱▱▱▱ 23% · refills in 2h 14m │ week 🟡 61% │ context 🔴 84%')
})

test('the colors turn gold at 60 and red at 80', async ($, on) => {
  const { seen } = world(on)

  await measure($, 59.9, 60, 79)
  expect(seen.status.at(-1)).toContain('5h 🟢')
  expect(seen.status.at(-1)).toContain('week 🟡 60%')
  expect(seen.status.at(-1)).toContain('context 🟡 79%')

  await measure($, 80, 60, 79)
  expect(seen.status.at(-1)).toContain('5h 🔴')
})

test('each gauge warns once at 80 and once more at 95, and again after it falls back', async ($, on) => {
  const { seen } = world(on)

  await measure($, 79, 10, 10)
  expect(seen.toasts).toEqual([])

  await measure($, 82, 10, 10, 65 * MINUTE)
  await measure($, 85, 10, 10, 65 * MINUTE)
  expect(seen.toasts).toEqual(['⛽ 5-hour limit at 82%. It refills in 1h 5m.'])

  await measure($, 96, 10, 10, 12 * MINUTE)
  await measure($, 99, 10, 10, 12 * MINUTE)
  expect(seen.toasts).toEqual([
    '⛽ 5-hour limit at 82%. It refills in 1h 5m.',
    '⛽ 5-hour limit at 96%, nearly out. It refills in 12m.',
  ])

  await measure($, 3, 10, 10)
  await measure($, 81, 10, 10)
  expect(seen.toasts).toHaveLength(3)
})

test('the weekly limit warns too, and the context warning suggests /compact or a fresh chat', async ($, on) => {
  const { seen } = world(on)

  await measure($, 10, 80, 81)
  expect(seen.toasts).toEqual([
    '⛽ Weekly limit at 80%. It refills in 3d.',
    '⛽ Context at 81%. Run /compact or start a fresh chat soon.',
  ])

  await measure($, 10, 80, 95)
  expect(seen.toasts.at(-1)).toBe('⛽ Context at 95%, nearly full. Run /compact or start a fresh chat now.')
})

test('before any reply the status line says there is no reading, and the refill counts down', async ($, on) => {
  const { seen, clock } = world(on)

  await $.session.start({ cwd: '/fixture', surface: 'terminal', isInteractive: true })
  expect(seen.status.at(-1)).toBe('⛽ no reading yet')

  await measure($, 23, 61, 84)
  await clock.advance(MINUTE)
  expect(seen.status.at(-1)).toContain('refills in 2h 13m')
})

test('/fuel hide clears the status line and keeps the warnings, /fuel show brings it back', async ($, on) => {
  const { seen } = world(on)

  await measure($, 23, 61, 50)
  expect((await fuel($, 'hide')).text).toContain('hidden')
  expect(seen.status.at(-1)).toBe(undefined)

  await measure($, 90, 61, 50)
  expect(seen.status.at(-1)).toBe(undefined)
  expect(seen.toasts).toHaveLength(1)

  expect((await fuel($, 'show')).text).toBe('The Fuel Gauge status line is back.')
  expect(seen.status.at(-1)).toContain('5h 🔴')
  expect((await fuel($, 'sideways')).text).toContain('is not a Fuel Gauge command')
})

test('/fuel opens the panel, and it draws three dials on every surface', async ($, on) => {
  const { seen } = world(on)

  expect((await fuel($)).text).toBe('Fuel Gauge opened.')
  expect(seen.opened).toEqual(['fuel'])

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ plugin: 'fuel-gauge', surface, ...PANE })

    await measure($, 23, 61, 84)

    expect(await ui.find({ type: 'Text', text: '5-hour limit' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Weekly limit' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Context' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'refills in 2h 14m' })).toBeDefined()

    if (surface === 'terminal') {
      expect((await ui.find({ type: 'Text', text: /^84%$/ }))?.props.color).toBe('#d64545')
      expect((await ui.find({ type: 'Text', text: /^61%$/ }))?.props.color).toBe('#d4a017')
      expect((await ui.find({ type: 'Text', text: /^23%$/ }))?.props.color).toBe('#2e9e5b')
    } else {
      const dials = await ui.findAll({ type: 'Svg' })

      expect(dials).toHaveLength(3)
      expect(String(dials[2]?.props.source)).toContain('#d64545')
      expect(dials[2]?.props.alt).toBe('Context: 84% used')
    }

    await ui.unmount()
  }
})
