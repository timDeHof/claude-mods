import type { SavePoint, SavedFile, Saves } from '../types'

// How many save points are kept.
export const LIMIT = 20
export const EMPTY: Saves = {
  points: [],
  next: 1,
  open: null,
  pending: null,
  put: null,
  missed: null,
  owed: null,
}

const LABEL_LIMIT = 60
// What a turn that changed files with no message of its own is called.
const UNPROMPTED = 'Changes without a message'

// What a terminal draws as nothing or acts on: control, format, private-use,
// unassigned and lone-surrogate characters, everything Unicode marks as
// ignorable by default, and the blank Braille cell.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Cn}\p{Default_Ignorable_Code_Point}⠀]/gu

// Text on one line, with nothing a terminal hides or acts on.
export function plain(text: string): string {
  return text.replace(/\s+/g, ' ').replace(HIDDEN, '').trim()
}

export function labelOf(prompt: string): string {
  const text = plain(prompt)

  return text.length > LABEL_LIMIT ? `${text.slice(0, LABEL_LIMIT - 1)}…` : text
}

const separatorOf = (cwd: string): string => (cwd.includes('\\') ? '\\' : '/')

// Spellings no folder can be worked out for: `~`, a drive-relative `D:x`, and
// a `//` or `\\` network or device path.
export function isPlaceable(path: string): boolean {
  return !/^~|^[A-Za-z]:(?![\\/])|^[\\/][\\/]/.test(path)
}

// `path` as an absolute path with `.` and `..` worked out, relative ones
// read from `cwd`. By spelling alone, as the tools work a path out before
// the file system follows its links.
export function resolve(path: string, cwd: string): string {
  const isAbsolute = /^([A-Za-z]:)?[\\/]/.test(path)
  const whole = isAbsolute ? path : `${cwd}/${path}`
  const root = /^([A-Za-z]:)?[\\/]/.exec(whole)?.[0] ?? ''
  const parts: string[] = []

  for (const part of whole.slice(root.length).split(/[\\/]/)) {
    if (part === '..') parts.pop()
    else if (part !== '' && part !== '.') parts.push(part)
  }

  const separator = separatorOf(cwd)

  return `${root.replace(/[\\/]/, separator)}${parts.join(separator)}`
}

// The folder the copies are kept in, and the file that hides it from Git.
export const folderOf = (cwd: string): string => resolve('.claude/save-points', cwd)
export const ignoreOf = (cwd: string): string => resolve('.claude/save-points/.gitignore', cwd)

const isUnder = (path: string, folder: string, cwd: string): boolean =>
  path === folder || path.startsWith(`${folder}${separatorOf(cwd)}`)

// Whether `path` is in the project `root`. Both as they land, links followed.
export const isInside = (path: string, root: string): boolean => isUnder(path, root, root)

// Whether `path` is one of the mod's own files, which the agent may not write.
// Letter case is not told apart: a file system that ignores it would not.
export const isOwn = (path: string, cwd: string): boolean =>
  isUnder(path.toLowerCase(), folderOf(cwd).toLowerCase(), cwd)

// The list with only what the mod may write: files in the project `root`,
// whose copies are in the copies' folder. A list kept by an earlier session
// or an older version of the mod may name others. A point left with no file
// is not kept.
export function confined(saves: Saves, root: string): Saves {
  const points = saves.points
    .map(point => ({
      ...point,
      files: point.files.filter(
        file => isInside(file.path, root) && (file.backup === null || isOwn(file.backup, root)),
      ),
    }))
    .filter(point => point.files.length > 0)

  return { ...saves, points }
}

// The path as the person reads it: without the project's folder when inside it.
export function shownOf(path: string, cwd: string): string {
  const root = resolve('.', cwd)

  return plain(isUnder(path, root, cwd) && path !== root ? path.slice(root.length + 1) : path)
}

// One of LIMIT folders, taken in turn: the point LIMIT ids later writes over
// the copies of a point that is no longer kept, so the folder never grows
// past LIMIT of them.
export function backupOf(cwd: string, id: number, copy: number): string {
  const slot = String(((id - 1) % LIMIT) + 1).padStart(2, '0')

  return resolve(`.claude/save-points/${slot}/${copy}.json`, cwd)
}

// The point the next Undo puts back: the newest not yet put back.
export function targetOf(saves: Saves): SavePoint | null {
  return saves.points.findLast(point => !point.isUndone) ?? null
}

// A turn began: its changes start a point of their own.
export function began(saves: Saves, prompt: string): Saves {
  return {
    ...saves,
    pending: labelOf(prompt) || null,
    open: null,
    put: null,
    missed: null,
    owed: null,
  }
}

export function isCovered(saves: Saves, path: string): boolean {
  const open = saves.points.find(point => point.id === saves.open)

  return open?.files.some(file => file.path === path) ?? false
}

// `path` joins the open point, a new one when none is open. `hash` is its
// copied text's, null when the file was not there and so gets no copy.
// `dropped` are the points that fell off the far end of the list.
export function withFile(
  saves: Saves,
  cwd: string,
  path: string,
  hash: string | null,
): { saves: Saves; file: SavedFile; dropped: SavePoint[] } {
  const isNew = hash === null
  const open: SavePoint = saves.points.find(point => point.id === saves.open) ?? {
    id: saves.next,
    label: saves.pending ?? UNPROMPTED,
    files: [],
    copies: 0,
    isUndone: false,
  }
  const copies = isNew ? open.copies : open.copies + 1
  const file: SavedFile = {
    path,
    shown: shownOf(path, cwd),
    backup: isNew ? null : backupOf(cwd, open.id, copies),
    hash,
  }
  const point = { ...open, copies, files: [...open.files, file] }
  const points = [...saves.points.filter(one => one.id !== open.id), point]
  const cut = Math.max(0, points.length - LIMIT)

  return {
    saves: {
      ...saves,
      points: points.slice(cut),
      open: open.id,
      next: Math.max(saves.next, open.id + 1),
    },
    file,
    dropped: points.slice(0, cut),
  }
}

// What rewinding to the start of point `id` does: for each file the points
// from `id` on cover and have not put back, the oldest copy any of them made
// goes back. A file that was new when first covered stays in place, with the
// oldest copy made of it since, or as it is when none was.
export function rewindPlan(
  saves: Saves,
  id: number,
): { restore: SavedFile[]; kept: SavedFile[] } {
  const first = new Map<string, SavedFile>()
  const copied = new Map<string, SavedFile>()

  for (const point of saves.points) {
    if (point.id < id || point.isUndone) continue

    for (const file of point.files) {
      if (!first.has(file.path)) first.set(file.path, file)
      if (file.backup !== null && !copied.has(file.path)) copied.set(file.path, file)
    }
  }

  return {
    restore: [...copied.values()],
    kept: [...first.values()].filter(file => file.backup === null),
  }
}

// The list after a rewind to point `id`. A point whose files all went back
// is put back. One with files in `failed` stays, covering only those, so the
// next Undo tries them again and writes nothing else a second time.
export function rewound(
  saves: Saves,
  id: number,
  put: string | null,
  failed: readonly SavedFile[],
): Saves {
  const owed = new Set(failed.map(file => file.path))

  return {
    ...saves,
    points: saves.points.map(point => {
      if (point.id < id || point.isUndone) return point

      const files = point.files.filter(file => owed.has(file.path))

      return files.length === 0 ? { ...point, isUndone: true } : { ...point, files }
    }),
    open: null,
    put,
    missed: failed.length === 0 ? null : filesLine(failed),
    owed: failed.length === 0 ? null : id,
  }
}

// `a.ts, b.ts, c.ts +2 more`.
export function filesLine(files: readonly SavedFile[], most = 3): string {
  const names = files.slice(0, most).map(file => file.shown)
  const rest = files.length - names.length

  return `${names.join(', ')}${rest > 0 ? ` +${rest} more` : ''}`
}

export function titleOf(point: SavePoint): string {
  return `Save point ${point.id}: ${point.label === '' ? 'Untitled' : point.label}`
}

// The history as lines of text, newest first, for the command's output.
export function historyText(saves: Saves): string {
  if (saves.points.length === 0) return 'No save points yet. One starts when a file is first changed.'

  return saves.points
    .toReversed()
    .map(
      point =>
        `${titleOf(point)}${point.isUndone ? ' (put back)' : ''}\n  ${filesLine(point.files, 8)}`,
    )
    .join('\n')
}

// The copy as the file holds it. JSON, so the text's first character is never
// the file's first: a byte-order mark the text opens with stays in the text.
export function packed(file: SavedFile, text: string): string {
  return JSON.stringify({ path: file.path, text })
}

// The text a copy holds, or null when the file holds no copy.
export function unpacked(content: string): string | null {
  try {
    const read: unknown = JSON.parse(content)
    const text = typeof read === 'object' && read !== null ? (read as { text?: unknown }).text : null

    return typeof text === 'string' ? text : null
  } catch {
    return null
  }
}

// Whether what the store holds is a list of save points this code can use.
export function isSaves(value: unknown): value is Saves {
  if (typeof value !== 'object' || value === null) return false

  const { points, next } = value as Partial<Saves>

  return (
    typeof next === 'number' &&
    Array.isArray(points) &&
    points.every(
      point =>
        typeof point?.id === 'number' &&
        typeof point.label === 'string' &&
        typeof point.copies === 'number' &&
        Array.isArray(point.files) &&
        point.files.every(
          file =>
            typeof file?.path === 'string' &&
            typeof file.shown === 'string' &&
            (file.backup === null || typeof file.backup === 'string') &&
            (file.hash === null || typeof file.hash === 'string'),
        ),
    )
  )
}
