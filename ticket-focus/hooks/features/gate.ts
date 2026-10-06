import { atom, read } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import {
  fold,
  globBase,
  isAbsoluteGlob,
  isInScope,
  isUnplaceable,
  isVolumeId,
  resolveTarget,
  within,
} from '../core/scope'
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

// Whether an absolute glob names where a path landed. The glob's folder is
// resolved as the path was, so a link or another name for it is the same
// place; a folder that is not there names nothing.
async function covers($: EngineInterface, glob: string, real: string): Promise<boolean> {
  const { base, rest } = globBase(glob)
  const at = await look($, base)

  if (at.is !== 'there') return false
  if (rest === '' && at.real === real) return true

  const below = within(at.real, real)

  return below.where === 'inside' && isInScope([rest === '' ? '**' : rest], below.path)
}

// With globs accepted, an edit runs only where one of them names the place
// its path lands: below the project for a relative glob, anywhere for an
// absolute one. Whatever cannot be shown to be such a place is refused, so
// no other spelling of a file gets past.
export function gate(on: On): void {
  on('tool.call', { tool: ['Edit', 'Write', 'NotebookEdit'] }, async ($, e, next) => {
    const { accepted, scope } = await read($, focus)

    if (accepted === null || scope.length === 0) return next(e)

    const cwd = await $.session.cwd()
    const named = 'notebook_path' in e ? e.notebook_path : e.file_path
    // Made whole here, the way the tool's file system would read it, so the
    // gate and the tool never start from different directories.
    const target = resolveTarget(cwd, named)
    const root = await look($, cwd)
    const real = target === null ? undefined : await placed($, target)

    // The gate judges where a path lands, never how it is spelled, and
    // refuses what it cannot place: the tool might still open it.
    if (root.is !== 'there' || real === undefined) {
      return {
        deny: `ticket-focus: ${named} cannot be placed in the file system, so it cannot be checked against the scope accepted with the ticket. ${ASK}`,
      }
    }

    const at = within(root.real, real)
    const relative = scope.filter(glob => !isAbsoluteGlob(glob))

    if (at.where === 'inside' && isInScope(relative, at.path)) return next(e)

    for (const glob of scope.filter(isAbsoluteGlob)) {
      if (await covers($, glob, real)) return next(e)
    }

    const held = `the scope accepted with the ticket (${scope.join(', ')})`

    return {
      deny:
        at.where === 'inside'
          ? `ticket-focus: ${at.path} is outside ${held}. ${ASK} They can widen the scope with /ticket scope.`
          : `ticket-focus: ${named} is outside the project, and no absolute glob in ${held} names it. ${ASK} They can add its folder with /ticket scope.`,
    }
  }).catch(($, e, next) =>
    next.called ? next(e) : { deny: 'ticket-focus: its scope guard failed.' },
  )
}
