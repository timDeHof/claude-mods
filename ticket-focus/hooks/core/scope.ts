function toPattern(glob: string): RegExp {
  const source = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '.*')

  return new RegExp(`^${source}$`)
}

// A spelling no file system call can place: drive-relative, a network or
// device path, or a name that is empty, a dot name or itself a drive.
export function isUnplaceable(path: string): boolean {
  const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)

  return (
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
export function within(root: string, real: string): Placement {
  const base = root.normalize('NFC').replace(/\/+$/, '')
  const path = real.normalize('NFC')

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
