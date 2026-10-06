import { atom, read } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { fold, isInScope, isUnplaceable, isVolumeId, within } from '../core/scope'
import { EMPTY } from '../core/ticket'

// The pending and the accepted ticket and the globs edits are held to. Each
// file that reads it names it here: the validator reads a reference only in
// the file that uses it.
const focus = atom({ plugin: 'ticket-focus', key: 'focus' } as const, EMPTY)

const ASK = 'Do not work around this. If the ticket needs this edit, stop and ask the person.'

type Look =
  | { is: 'there'; real: string }
  // It is there and lands nowhere: a link to nothing, or a place withheld.
  | { is: 'nowhere' }
  | { is: 'missing' }

async function look($: EngineInterface, path: string): Promise<Look> {
  const stat = await $.fs.stat(path, { resolve: true }).catch(() => undefined)

  if (stat === undefined) return { is: 'missing' }

  return stat.realPath === undefined || isVolumeId(stat.realPath)
    ? { is: 'nowhere' }
    : { is: 'there', real: stat.realPath }
}

// Where a path lands once links are followed, or undefined when it cannot be
// placed. A Write may name a file, and folders, not there yet: those are
// placed under the nearest folder that is there.
async function placed($: EngineInterface, path: string): Promise<string | undefined> {
  if (isUnplaceable(path)) return undefined

  const own = await look($, path)

  if (own.is !== 'missing') return own.is === 'there' ? own.real : undefined

  const tail: string[] = []
  let head = path

  for (;;) {
    const cut = Math.max(head.lastIndexOf('/'), head.lastIndexOf('\\'))
    const name = head.slice(cut + 1)
    // The separator is kept, so a drive's or the file system's root stays one.
    const folder = cut < 0 ? '.' : head.slice(0, cut + 1)

    // Past a folder that is not there, only plain names can be placed.
    if (name === '' || name === '.' || name === '..') return undefined

    tail.unshift(name)

    const at = await look($, folder)

    if (at.is === 'nowhere') return undefined

    if (at.is === 'there') {
      // A name the folder holds and that still leads nowhere is a link the
      // tool would follow to wherever it points.
      const held = await $.fs.list(folder).catch(() => undefined)
      const isHeld = held === undefined || held.some(one => fold(one.name) === fold(name))

      return isHeld ? undefined : `${at.real.replace(/[\\/]$/, '')}/${tail.join('/')}`
    }

    const above = folder.slice(0, -1)

    if (cut <= 0 || above === '' || /^[A-Za-z]:$/.test(above)) return undefined

    head = above
  }
}

// Edits outside the globs accepted with the ticket are refused.
export function gate(on: On): void {
  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const { accepted, scope } = await read($, focus)

    if (accepted === null || scope.length === 0) return next(e)

    const target = 'notebook_path' in e ? e.notebook_path : e.file_path
    const root = await look($, await $.session.cwd())
    const real = await placed($, target)

    // The gate judges where a path lands, never how it is spelled, and
    // refuses what it cannot place: the tool might still open it.
    if (root.is !== 'there' || real === undefined) {
      return {
        deny: `ticket-focus: ${target} cannot be placed in the file system, so it cannot be checked against the scope accepted with the ticket. ${ASK}`,
      }
    }

    const at = within(root.real, real)

    // Files outside the session's directory are not the gate's to judge.
    if (at.where === 'outside') return next(e)

    if (at.where === 'unclear') {
      return {
        deny: `ticket-focus: ${target} cannot be told apart from a path outside the scope accepted with the ticket. ${ASK}`,
      }
    }

    if (isInScope(scope, at.path)) return next(e)

    return {
      deny: `ticket-focus: ${at.path} is outside the scope accepted with the ticket (${scope.join(', ')}). ${ASK} They can widen the scope with /ticket scope.`,
    }
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: 'ticket-focus: its scope guard failed.' },
  )
}
