import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Review } from '../types'
import { critiqueOf, critiqueText, reviewPrompt } from './critique'

const PANE = { id: 'self-critique', title: 'Self-critique' } as const
const IDLE: Review = { status: 'idle' }
const review = atom({ plugin: 'self-critique', key: 'review' } as const, IDLE)

// Why a review produced no critique, in the person's words.
const FAILED = {
  'nothing-to-fork': 'there is no conversation to review yet',
  'api-error': 'the model call failed',
  'empty-reply': 'the reviewer replied with nothing',
  aborted: 'the review was interrupted',
} as const

// The pane is drawn where a surface places one. The review runs either way.
async function showPane($: EngineInterface): Promise<void> {
  try {
    await $.ui.open(PANE)
  } catch {
    // Nothing draws a pane here.
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'critique',
      description: 'Show the review of the latest reply: summary, flaws and strengths',
    })
    void showPane($)

    return next(e)
  })

  on('command.run', { command: 'critique' }, async $ => {
    const now = await read($, review)

    await showPane($)

    if (now.status === 'done') return { text: critiqueText(now.critique) }
    if (now.status === 'failed') return { text: `Review failed: ${now.reason}.` }

    return {
      text: now.status === 'reviewing' ? 'Reviewing the latest reply.' : 'No reply reviewed yet.',
    }
  })

  // When the main conversation's turn ends on an answer, one fork of the
  // session reviews that answer. A subagent's turn, an interrupted one and one
  // with no visible text are left alone.
  on('turn.complete', async ($, e, next) => {
    const done = await next(e)

    if (e.agentId !== undefined || e.reason !== 'answer' || e.answer.trim() === '') return done

    await update($, review, () => ({ status: 'reviewing' }))

    const reply = await $.model.fork({ prompt: reviewPrompt(e.answer) })
    const critique = reply.isAnswered ? critiqueOf(reply.text) : null
    const reason = reply.isAnswered ? 'the reviewer did not answer in the asked form' : FAILED[reply.reason]

    await update($, review, (): Review =>
      critique === null ? { status: 'failed', reason } : { status: 'done', critique },
    )

    return done
  })

  on('ui.render', { component: 'Pane', requestId: 'self-critique' }, async ($, e) => {
    const { Box, Text } = $.ui.resolve(e)
    const now = await read($, review)

    if (now.status !== 'done') {
      const line = {
        idle: 'No reply reviewed yet. The review runs when a turn ends.',
        reviewing: 'Reviewing the latest reply.',
        failed: `Review failed: ${now.status === 'failed' ? now.reason : ''}.`,
      }[now.status]

      return (
        <Box flexDirection="column" padding={1}>
          <Text dimColor>{line}</Text>
        </Box>
      )
    }

    const { summary, flaws, strengths } = now.critique
    const section = (title: string, color: string, items: readonly string[]) => (
      <Box flexDirection="column">
        <Text bold color={color}>
          {title} ({items.length})
        </Text>
        {items.length === 0 && <Text dimColor>None found.</Text>}
        {items.map(one => (
          <Box gap={1}>
            <Text color={color}>-</Text>
            <Text>{one}</Text>
          </Box>
        ))}
      </Box>
    )

    return (
      <Box flexDirection="column" gap={1} padding={1}>
        <Box flexDirection="column">
          <Text bold>Summary</Text>
          <Text>{summary}</Text>
        </Box>
        {section('Flaws', 'red', flaws)}
        {section('Strengths', 'green', strengths)}
      </Box>
    )
  })
}
