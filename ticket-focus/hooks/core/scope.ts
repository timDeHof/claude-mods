function toPattern(glob: string): RegExp {
  const source = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '.*')

  return new RegExp(`^${source}$`)
}

// A file named by its id on a macOS volume: it has no path to judge.
export function isVolumeId(path: string): boolean {
  return /^\/\.vol(\/|$)/i.test(path)
}

// A spelling no file system call can place: drive-relative, a network or
// device path, a file named by its id on a macOS volume, or a name that is
// empty, a dot name or itself a drive.
export function isUnplaceable(path: string): boolean {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)

  return (
    isVolumeId(path) ||
    /^[A-Za-z]:(?![\\/])/.test(path) ||
    /^[\\/][\\/]/.test(path) ||
    /^[A-Za-z]:/.test(name) ||
    name === '' ||
    name === '.' ||
    name === '..'
  )
}

// One directory has several spellings where the file system ignores case or
// normalizes Unicode, so names are compared folded.
export function fold(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

export type Placement =
  | { where: 'outside' }
  | { where: 'inside'; path: string }
  // Under the root by its folded spelling, but written at another length: no
  // cut of it is the path below the root for certain.
  | { where: 'unclear' }

// Where `real` lies against `root`, both as the file system resolved them.
// A root written with a drive separates with either slash; under any other
// root a backslash is a character of a name that another reader would take
// for a separator, so such a path is never placed for certain.
export function within(root: string, real: string): Placement {
  const hasDrive = !root.startsWith('/')
  const slashed = (path: string) => (hasDrive ? path.replace(/\\/g, '/') : path)
  const base = slashed(root.normalize('NFC')).replace(/\/+$/, '')
  const path = slashed(real.normalize('NFC'))

  if (!hasDrive && path.includes('\\')) return { where: 'unclear' }
  if (!fold(path).startsWith(`${fold(base)}/`)) return { where: 'outside' }

  return fold(path.slice(0, base.length + 1)) === `${fold(base)}/`
    ? { where: 'inside', path: path.slice(base.length + 1) }
    : { where: 'unclear' }
}

// A glob matches as written; one naming a directory covers what is under it.
export function isInScope(globs: readonly string[], path: string): boolean {
  return globs.some(glob => {
    const directory = glob.replace(/^\.\//, '').replace(/\/+$/, '')

    return toPattern(directory).test(path) || path.startsWith(`${directory}/`)
  })
}

// A glob that names a place by its whole path, not one below the project.
export function isAbsoluteGlob(glob: string): boolean {
  return glob.startsWith('/') || /^[A-Za-z]:[\\/]/.test(glob)
}

// An absolute glob as the folder it names outright and the pattern below it:
// the folder is what the file system can resolve, the pattern what is matched.
export function globBase(glob: string): { base: string; rest: string } {
  const parts = (glob.startsWith('/') ? glob : glob.replace(/\\/g, '/')).split('/')
  const first = parts.findIndex(part => /[*?]/.test(part))

  return first < 0
    ? { base: glob, rest: '' }
    : { base: parts.slice(0, first).join('/') || '/', rest: parts.slice(first).join('/') }
}
