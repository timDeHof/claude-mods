export type SavedFile = {
  // Absolute, where the tool call's path lands: its links followed.
  path: string
  // As the person reads it: relative to the project when inside it.
  shown: string
  // Where the copy is. Null: the file was not there before, so there is
  // nothing to put back and Undo leaves it in place.
  backup: string | null
  // SHA-256 of the copied text, kept with the list and away from the copy: a
  // copy that no longer matches it is not put back. Null with no copy.
  hash: string | null
}

export type SavePoint = {
  // Counts up from 1, never reused while the point is kept.
  id: number
  // The message that started it, cut short.
  label: string
  files: SavedFile[]
  // How many copies the point has been given a name for.
  copies: number
  // Its files were put back.
  isUndone: boolean
}

export type Saves = {
  // Oldest first. Only points that cover a file are kept.
  points: SavePoint[]
  // The id the next point gets.
  next: number
  // The point the current message's changes join, once one exists.
  open: number | null
  // The current turn's message, kept until its first change makes a point of it.
  pending: string | null
  // What the last Undo put back, shown until the next turn.
  put: string | null
  // What the last Undo could not put back. Those files stay in their points.
  missed: string | null
  // The point that Undo was going back to, which Try again goes back to.
  // Absent in a list kept from before it was part of one.
  owed?: number | null
}

declare module 'claude-code' {
  interface PluginState {
    'save-point': { saves: Saves; isHidden: boolean }
  }
}
