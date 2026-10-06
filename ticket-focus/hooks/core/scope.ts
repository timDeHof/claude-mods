function toPattern(glob: string): RegExp {
  const source = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '.*')

  return new RegExp(`^${source}$`)
}

// `path` relative to `cwd`, or null when it lies outside it.
export function relativeTo(cwd: string, path: string): string | null {
  const parts: string[] = []
  const absolute = path.startsWith('/') ? path : `${cwd}/${path}`

  for (const part of absolute.split('/')) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }

  const resolved = `/${parts.join('/')}`
  const root = cwd.replace(/\/+$/, '')

  return resolved.startsWith(`${root}/`) ? resolved.slice(root.length + 1) : null
}

// A glob matches as written; one naming a directory covers what is under it.
export function isInScope(globs: readonly string[], path: string): boolean {
  return globs.some(glob => {
    const directory = glob.replace(/^\.\//, '').replace(/\/+$/, '')

    return toPattern(directory).test(path) || path.startsWith(`${directory}/`)
  })
}
