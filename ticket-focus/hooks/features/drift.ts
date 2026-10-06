import { atom, read } from 'claude-code'
import type { On } from 'claude-code'

import { driftOf, driftReview } from '../core/prompts'
import { EMPTY, label } from '../core/ticket'

// The pending and the accepted ticket and the globs edits are held to. Each
// file that reads it names it here: the validator reads a reference only in
// the file that uses it.
const focus = atom({ plugin: 'ticket-focus', key: 'focus' } as const, EMPTY)

// When a turn that changed something ends, one model call compares what it
// changed to the ticket and a toast names what went outside it.
export function drift(on: On): void {
  // What the turn in flight changed: the files edited and the commands run,
  // its subagents' included. The drift check reads it when the turn ends.
  let activity: string[] = []

  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit', 'Bash'] }, async ($, e, next) => {
    const ran = await next(e)

    if (ran.deny === undefined && ran.isReadOnly !== true) {
      const entry =
        e.tool === 'Bash'
          ? `ran: ${e.command.slice(0, 200)}`
          : `edited: ${'notebook_path' in e ? e.notebook_path : e.file_path}`

      activity = [...activity, entry].slice(-100)
    }

    return ran
  })

  on('turn.start', ($, e, next) => {
    activity = []

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    const done = await next(e)
    const { accepted } = await read($, focus)
    const changed = activity

    if (e.agentId !== undefined || e.reason !== 'answer') return done

    activity = []

    if (accepted === null || changed.length === 0) return done

    const reply = await $.model.complete({
      model: 'haiku',
      ...driftReview(accepted, changed),
      maxTokens: 200,
      timeoutMs: 20000,
    })
    const found = reply.isAnswered ? driftOf(reply.text) : null

    if (found !== null) $.ui.toast(`Ticket drift (${label(accepted)}): ${found}`)

    return done
  })
}
