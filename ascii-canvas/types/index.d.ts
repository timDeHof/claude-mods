/** Which glyphs a drawing is rendered with. The model is the same for both. */
export type Style = 'ascii' | 'unicode'

/** An outline with an optional centered label. `w` and `h` include the border. */
export type BoxShape = {
  id: string
  kind: 'box'
  x: number
  y: number
  w: number
  h: number
  text: string
}

/**
 * A connector from `x,y` to `x2,y2`. When the ends share no row or column it
 * runs horizontally first, then vertically. `arrow` puts a head on the end.
 */
export type LineShape = {
  id: string
  kind: 'line'
  x: number
  y: number
  x2: number
  y2: number
  arrow: boolean
}

/** Free text starting at `x,y`. */
export type TextShape = {
  id: string
  kind: 'text'
  x: number
  y: number
  text: string
}

export type Shape = BoxShape | LineShape | TextShape

/**
 * A drawing is a list of shapes, later ones on top. Cells are derived from it
 * on every draw, so every shape stays movable and editable.
 */
export type Drawing = {
  name: string
  style: Style
  shapes: Shape[]
}

/** The drawing the editor pane shows. `rev` changes when another one is opened. */
export type Current = {
  drawing: Drawing
  rev: number
  /** Counts `/draw clear` runs, so an open editor clears as an undoable step. */
  clears: number
  /** The shapes the last `/draw clear` removed, so an editor opened after it can undo the clear. */
  cleared: Shape[]
}

declare module 'claude-code' {
  interface PluginState {
    'ascii-canvas': { current: Current }
  }
}
