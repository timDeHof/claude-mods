import { atom, read } from 'claude-code'
import type { On } from 'claude-code'

import { isInScope, relativeTo } from '../core/scope'
import { EMPTY } from '../core/ticket'

// The pending and the accepted ticket and the globs edits are held to. Each
// file that reads it names it here: the validator reads a reference only in
// the file that uses it.
const focus = atom({ plugin: 'ticket-focus', key: 'focus' } as const, EMPTY)

// Edits outside the globs accepted with the ticket are refused.
export function gate(on: On): void {
  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const { accepted, scope } = await read($, focus)

    if (accepted === null || scope.length === 0) return next(e)

    const target = 'notebook_path' in e ? e.notebook_path : e.file_path
    const path = relativeTo(await $.session.cwd(), target)

    // Files outside the session's directory are not the gate's to judge.
    if (path === null || isInScope(scope, path)) return next(e)

    return {
      deny: `ticket-focus: ${path} is outside the scope accepted with the ticket (${scope.join(', ')}). Do not work around this. If the ticket needs this edit, stop and ask the person to widen the scope with /ticket scope.`,
    }
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: 'ticket-focus: its scope guard failed.' },
  )
}
