import { atom, read } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { isInScope, isUnplaceable, within } from '../core/scope'
import { EMPTY } from '../core/ticket'

// The pending and the accepted ticket and the globs edits are held to. Each
// file that reads it names it here: the validator reads a reference only in
// the file that uses it.
const focus = atom({ plugin: 'ticket-focus', key: 'focus' } as const, EMPTY)

const ASK = 'Do not work around this. If the ticket needs this edit, stop and ask the person.'

async function realPath($: EngineInterface, path: string): Promise<string | undefined> {
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => undefined)

  return stat?.realPath
}

// Where a path lands once links are followed, or undefined when it cannot be
// placed: the file when it is there, else its folder and the name, since a
// Write may name a file not there yet.
async function placed($: EngineInterface, path: string): Promise<string | undefined> {
  if (isUnplaceable(path)) return undefined

  const own = await realPath($, path)

  if (own !== undefined) return own

  const cut = path.lastIndexOf('/')
  const folder = await realPath($, cut < 0 ? '.' : path.slice(0, cut + 1))

  return folder === undefined ? undefined : `${folder.replace(/\/$/, '')}/${path.slice(cut + 1)}`
}

// Edits outside the globs accepted with the ticket are refused.
export function gate(on: On): void {
  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const { accepted, scope } = await read($, focus)

    if (accepted === null || scope.length === 0) return next(e)

    const target = 'notebook_path' in e ? e.notebook_path : e.file_path
    const root = await realPath($, await $.session.cwd())
    const real = await placed($, target)

    // The gate judges where a path lands, never how it is spelled, and
    // refuses what it cannot place: the tool might still open it.
    if (root === undefined || real === undefined) {
      return {
        deny: `ticket-focus: ${target} cannot be placed in the file system, so it cannot be checked against the scope accepted with the ticket. ${ASK}`,
      }
    }

    const path = within(root, real)

    // Files outside the session's directory are not the gate's to judge.
    if (path === null || isInScope(scope, path)) return next(e)

    return {
      deny: `ticket-focus: ${path} is outside the scope accepted with the ticket (${scope.join(', ')}). ${ASK} They can widen the scope with /ticket scope.`,
    }
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: 'ticket-focus: its scope guard failed.' },
  )
}
