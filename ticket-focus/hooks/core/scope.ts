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
// normalizes Unicode, so a prefix is compared with both folded.
function fold(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

// `real` relative to `root`, both as the file system resolved them, or null
// when it lies outside.
export function within(root: string, real: string): string | null {
  const base = root.normalize('NFC').replace(/\/+$/, '')
  const path = real.normalize('NFC')

  return fold(path).startsWith(`${fold(base)}/`) ? path.slice(base.length + 1) : null
}

// A glob matches as written; one naming a directory covers what is under it.
export function isInScope(globs: readonly string[], path: string): boolean {
  return globs.some(glob => {
    const directory = glob.replace(/^\.\//, '').replace(/\/+$/, '')

    return toPattern(directory).test(path) || path.startsWith(`${directory}/`)
  })
}
