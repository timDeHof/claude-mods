import { atom, read } from 'claude-code'
import type { On } from 'claude-code'

import { brief } from '../core/prompts'
import { EMPTY } from '../core/ticket'

// The pending and the accepted ticket and the globs edits are held to. Each
// file that reads it names it here: the validator reads a reference only in
// the file that uses it.
const focus = atom({ plugin: 'ticket-focus', key: 'focus' } as const, EMPTY)

const SECTION = 'ticket-focus:ticket'

// The accepted ticket in the system prompt, and in each subagent's prompt.
export function pin(on: On): void {
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const { accepted, scope } = await read($, focus)

    if (accepted === null) return composed

    return {
      sections: [
        ...composed.sections.filter(one => one.id !== SECTION),
        { id: SECTION, text: brief(accepted, scope), scope: 'session' },
      ],
    }
  })

  on('agent.spawn', async ($, e, next) => {
    const { accepted, scope } = await read($, focus)

    // A workflow agent's prompt is not rewritable.
    if (accepted === null || e.workflow !== undefined) return next(e)

    return next({ ...e, prompt: `${e.prompt}\n\n${brief(accepted, scope)}` })
  })
}
