import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { critiqueOf } from '../hooks/critique'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const REVIEW = {
  summary: 'It added retries and reported the tests as passing.',
  flaws: ['It never ran the tests it reports as passing.'],
  strengths: ['It names the file and line it changed.', 'It says what it left alone.'],
}

const USAGE = {
  input_tokens: 1,
  output_tokens: 1,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
}

// Stands in for the engine: a session whose fork answers what the test set.
function world(on: On) {
  const seen = {
    asked: [] as string[],
    opened: [] as unknown[],
    reply: JSON.stringify(REVIEW) as string | null,
  }

  on('model.fork', ($, e) => {
    seen.asked.push(e.prompt)

    return {
      value:
        seen.reply === null
          ? { isAnswered: false as const, reason: 'empty-reply' as const, usage: USAGE }
          : { isAnswered: true as const, text: seen.reply, usage: USAGE },
    }
  })
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('ui.open', ($, e) => {
    seen.opened.push(e)

    return { value: { isPlaced: true as const } }
  })

  return seen
}

const TURN = {
  answer: 'Done. Uploads retry 3 times and the tests pass.',
  durationMs: 1,
  isAborted: false,
  turnId: 'turn-1',
  reason: 'answer',
} as const

const critique = ($: Engine) =>
  $.command.run({
    command: 'critique',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })

const PANE = {
  component: 'Pane',
  requestId: 'self-critique',
  props: {
    id: 'self-critique',
    title: 'Self-critique',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

test('a turn that ends on an answer is reviewed, and the answer is left as it was', async ($, on) => {
  const seen = world(on)
  const done = await $.turn.complete(TURN)

  expect(done.text).toBe(TURN.answer)
  expect(seen.asked.length).toBe(1)
  expect(seen.asked[0]).toContain(TURN.answer)

  const shown = await critique($)

  expect(shown.text).toContain(`Summary: ${REVIEW.summary}`)
  expect(shown.text).toContain(`Flaws:\n- ${REVIEW.flaws[0]}`)
  expect(shown.text).toContain(`Strengths:\n- ${REVIEW.strengths[0]}\n- ${REVIEW.strengths[1]}`)
})

test('the pane shows the summary, the flaws and the strengths', async ($, on) => {
  world(on)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'self-critique', surface, ...PANE })

    await $.turn.complete(TURN)

    expect(await ui.find({ type: 'Text', text: REVIEW.summary })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Flaws (1)' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: REVIEW.flaws[0] })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: 'Strengths (2)' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: REVIEW.strengths[1] })).toBeDefined()
    await ui.unmount()
  }
})

test('before any turn the pane says nothing was reviewed', async ($, on) => {
  world(on)

  const ui = await $.ui.mount({ plugin: 'self-critique', surface: 'terminal', ...PANE })

  expect(await ui.find({ type: 'Text', text: /No reply reviewed yet/ })).toBeDefined()
  expect((await critique($)).text).toBe('No reply reviewed yet.')
  await ui.unmount()
})

test('a subagent turn, an interrupted turn and a turn with no text are not reviewed', async ($, on) => {
  const seen = world(on)

  await $.turn.complete({ ...TURN, agentId: 'agent-1' })
  await $.turn.complete({ ...TURN, reason: 'aborted', isAborted: true })
  await $.turn.complete({ ...TURN, reason: 'error' })
  await $.turn.complete({ ...TURN, answer: '  ' })

  expect(seen.asked).toEqual([])
})

test('a review with no critique in it says why', async ($, on) => {
  const seen = world(on)

  seen.reply = 'The reply was fine.'
  await $.turn.complete(TURN)

  expect((await critique($)).text).toBe(
    'Review failed: the reviewer did not answer in the asked form.',
  )

  seen.reply = null
  await $.turn.complete(TURN)

  expect((await critique($)).text).toBe('Review failed: the reviewer replied with nothing.')
})

test('/critique opens the pane', async ($, on) => {
  const seen = world(on)

  await critique($)

  expect(seen.opened).toContainEqual({ id: 'self-critique', title: 'Self-critique' })
})

test('a critique is read out of a fenced or wrapped reply, and held to five points', async () => {
  const many = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  const fenced = `Here it is:\n\`\`\`json\n${JSON.stringify({ ...REVIEW, flaws: many })}\n\`\`\``

  expect(critiqueOf(fenced)).toEqual({ ...REVIEW, flaws: many.slice(0, 5) })
  expect(critiqueOf(JSON.stringify({ ...REVIEW, flaws: [] }))?.flaws).toEqual([])
  expect(critiqueOf(JSON.stringify({ ...REVIEW, summary: ' ' }))).toBeNull()
  expect(critiqueOf(JSON.stringify({ summary: 'x', flaws: 'none' }))).toBeNull()
  expect(critiqueOf('{ not json }')).toBeNull()
  expect(critiqueOf('')).toBeNull()
})

test('characters a terminal acts on or hides are dropped from a critique', async () => {
  const hostile = {
    summary: 'It \u001b[2Jcleared\u001b]0;title\u0007 the screen.\r\nSecond line.',
    flaws: ['A hidden​ mark and a bidi ‮flip.'],
    strengths: ['\u001b[31mRed\u001b[0m'],
  }

  expect(critiqueOf(JSON.stringify(hostile))).toEqual({
    summary: 'It [2Jcleared]0;title the screen.\nSecond line.',
    flaws: ['A hidden mark and a bidi flip.'],
    strengths: ['[31mRed[0m'],
  })
})
