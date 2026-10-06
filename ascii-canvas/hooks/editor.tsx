import type { ClientKeyEvent, ClientModule, ClientPointerEvent, JsonValue } from 'claude-code'

import type { Drawing, Shape, Style } from '../types'
import {
  MAX_SHAPES,
  MAX_TEXT,
  dragCorner,
  dragEnd,
  hitTest,
  nextId,
  raster,
  replaceShape,
  sameShapes,
  translate,
} from './model'

/** What the hooks module hands the editor: the drawing, and which load it is. */
export type EditorProps = {
  name: string
  style: Style
  shapes: Shape[]
  rev: number
  /** How many times `/draw clear` has run. A new count empties the canvas as one undo step. */
  clears: number
  /** The shapes the last `/draw clear` removed. An editor that starts on the empty canvas can undo to them. */
  cleared: Shape[]
}

/** What the editor posts back: the drawing as it stands, and what to do with it. */
export type EditorPost = Drawing & { action: 'save' | 'copy' | 'insert' | 'close' }

type Tool = 'select' | 'box' | 'line' | 'arrow' | 'text'

type Drag =
  | { kind: 'move'; id: string; fromX: number; fromY: number; origin: Shape }
  | { kind: 'corner'; id: string; corner: 0 | 1 | 2 | 3; origin: Shape; isNew: boolean }
  | { kind: 'end'; id: string; end: 'start' | 'end'; origin: Shape; isNew: boolean }

type State = {
  rev: number
  clears: number
  shapes: Shape[]
  style: Style
  tool: Tool
  selected: string | undefined
  drag: Drag | undefined
  /** The shapes as they stood when the drag or the typing began, for undo. */
  before: Shape[] | undefined
  isTyping: boolean
  cursorX: number
  cursorY: number
  undo: Shape[][]
  redo: Shape[][]
}

const TOOLBAR_ROWS = 1
const STATUS_ROWS = 1
/** The toolbar and the status row sit above the canvas, so a short pane clips canvas, not them. */
const HEADER_ROWS = TOOLBAR_ROWS + STATUS_ROWS
/** A blank cell as drawn: a no-break space, since a surface may drop plain leading spaces. */
const BLANK = '\u00a0'
const HISTORY = 50
const DEFAULT_BOX = { w: 14, h: 3 }
const DEFAULT_LINE = 8

const TOOLS: { tool: Tool; label: string }[] = [
  { tool: 'select', label: 's:Select' },
  { tool: 'box', label: 'b:Box' },
  { tool: 'line', label: 'l:Line' },
  { tool: 'arrow', label: 'a:Arrow' },
  { tool: 'text', label: 't:Text' },
]

const TOOL_KEYS: Record<string, Tool> = {
  s: 'select',
  v: 'select',
  b: 'box',
  l: 'line',
  a: 'arrow',
  t: 'text',
}

const ARROWS: Record<string, readonly [number, number]> = {
  left: [-1, 0],
  right: [1, 0],
  up: [0, -1],
  down: [0, 1],
}

const initial = (props: EditorProps): State => ({
  rev: props.rev,
  clears: props.clears,
  shapes: props.shapes,
  style: props.style,
  tool: 'select',
  selected: undefined,
  drag: undefined,
  before: undefined,
  isTyping: false,
  cursorX: 0,
  cursorY: 0,
  undo: props.shapes.length === 0 && props.cleared.length > 0 ? [props.cleared] : [],
  redo: [],
})

const find = (state: State, id: string | undefined): Shape | undefined =>
  state.shapes.find(shape => shape.id === id)

/** Records `before` as an undo step when the shapes really changed. */
const commit = (state: State, before: Shape[]): State =>
  before === state.shapes
    ? state
    : { ...state, undo: [...state.undo, before].slice(-HISTORY), redo: [] }

/** Ends typing: an empty text shape is dropped, anything else becomes an undo step. */
const stopTyping = (state: State): State => {
  if (!state.isTyping) return state
  const shape = find(state, state.selected)
  const isEmptyText = shape?.kind === 'text' && shape.text === ''
  const shapes = isEmptyText ? state.shapes.filter(one => one.id !== shape.id) : state.shapes
  const done = { ...state, shapes, isTyping: false, selected: isEmptyText ? undefined : state.selected }

  return { ...commit(done, state.before ?? state.shapes), before: undefined }
}

const add = (state: State, shape: Shape): State => ({
  ...state,
  shapes: [...state.shapes, shape],
  selected: shape.id,
})

/** Places the current tool's shape at the cursor, for work without a pointer. */
const placeAtCursor = (state: State): State => {
  if (state.shapes.length >= MAX_SHAPES) return state
  const id = nextId(state.shapes)
  const at = { id, x: state.cursorX, y: state.cursorY }
  const before = state.shapes
  if (state.tool === 'box') {
    const made = add(state, { ...at, kind: 'box', ...DEFAULT_BOX, text: '' })
    return { ...made, before, isTyping: true, tool: 'select' }
  }
  if (state.tool === 'text') {
    return { ...add(state, { ...at, kind: 'text', text: '' }), before, isTyping: true, tool: 'select' }
  }
  const made = add(state, {
    ...at,
    kind: 'line',
    x2: state.cursorX + DEFAULT_LINE,
    y2: state.cursorY,
    arrow: state.tool === 'arrow',
  })

  return { ...commit(made, before), tool: 'select' }
}

const typeKey = (state: State, event: ClientKeyEvent): State => {
  const shape = find(state, state.selected)
  if (shape === undefined || shape.kind === 'line') return stopTyping(state)
  if (event.key === 'return' || event.key === 'tab') return stopTyping(state)
  const isCharacter = [...event.key].length === 1 && event.ctrl !== true && event.meta !== true
  const text =
    event.key === 'backspace'
      ? shape.text.slice(0, -1)
      : isCharacter && shape.text.length < MAX_TEXT
        ? shape.text + event.key
        : shape.text

  return text === shape.text ? state : { ...state, shapes: replaceShape(state.shapes, { ...shape, text }) }
}

const commandKey = (state: State, event: ClientKeyEvent): State => {
  const key = event.key
  const shape = find(state, state.selected)
  const step = ARROWS[key]
  if (step !== undefined) {
    const [dx, dy] = step
    if (shape === undefined) {
      return {
        ...state,
        cursorX: Math.max(0, state.cursorX + dx),
        cursorY: Math.max(0, state.cursorY + dy),
      }
    }
    // Shift reshapes: a box grows from its bottom-right corner, a line from its end.
    const moved =
      event.shift !== true
        ? translate(shape, dx, dy)
        : shape.kind === 'box'
          ? dragCorner(shape, 3, shape.x + shape.w - 1 + dx, shape.y + shape.h - 1 + dy)
          : shape.kind === 'line'
            ? dragEnd(shape, 'end', shape.x2 + dx, shape.y2 + dy)
            : shape

    return commit({ ...state, shapes: replaceShape(state.shapes, moved) }, state.shapes)
  }
  const tool = TOOL_KEYS[key]
  if (tool !== undefined) return { ...state, tool, selected: tool === 'select' ? state.selected : undefined }
  if (key === 'return' || key === 'e') {
    if (state.tool !== 'select') return placeAtCursor(state)
    if (shape === undefined || shape.kind === 'line') return state
    return { ...state, isTyping: true, before: state.shapes }
  }
  if (key === 'tab') {
    const index = state.shapes.findIndex(one => one.id === state.selected)
    return { ...state, selected: state.shapes[(index + 1) % Math.max(1, state.shapes.length)]?.id }
  }
  if (key === 'u') {
    const previous = state.undo.at(-1)
    if (previous === undefined) return state
    return {
      ...state,
      shapes: previous,
      undo: state.undo.slice(0, -1),
      redo: [...state.redo, state.shapes],
      selected: undefined,
    }
  }
  if (key === 'r') {
    const next = state.redo.at(-1)
    if (next === undefined) return state
    return {
      ...state,
      shapes: next,
      redo: state.redo.slice(0, -1),
      undo: [...state.undo, state.shapes],
      selected: undefined,
    }
  }
  if (key === 'y') return { ...state, style: state.style === 'ascii' ? 'unicode' : 'ascii' }
  if (shape === undefined) return state
  if (key === 'backspace' || key === 'delete' || key === 'x') {
    const shapes = state.shapes.filter(one => one.id !== shape.id)
    return commit({ ...state, shapes, selected: undefined }, state.shapes)
  }
  if (key === 'd' && state.shapes.length < MAX_SHAPES) {
    const copy = { ...translate(shape, 2, 1), id: nextId(state.shapes) }
    return commit(add(state, copy), state.shapes)
  }
  if (key === ']' || key === '[') {
    const rest = state.shapes.filter(one => one.id !== shape.id)
    return commit({ ...state, shapes: key === ']' ? [...rest, shape] : [shape, ...rest] }, state.shapes)
  }

  return state
}

const pointerDown = (state: State, x: number, y: number): State => {
  const settled = stopTyping(state)
  const base = { ...settled, cursorX: x, cursorY: y }
  if (base.tool === 'select') {
    const hit = hitTest({ name: '', style: base.style, shapes: base.shapes }, x, y)
    if (hit === undefined) return { ...base, selected: undefined }
    const { shape } = hit
    const drag: Drag =
      hit.corner !== undefined
        ? { kind: 'corner', id: shape.id, corner: hit.corner, origin: shape, isNew: false }
        : hit.end !== undefined
          ? { kind: 'end', id: shape.id, end: hit.end, origin: shape, isNew: false }
          : { kind: 'move', id: shape.id, fromX: x, fromY: y, origin: shape }

    return { ...base, selected: shape.id, drag, before: base.shapes }
  }
  if (base.shapes.length >= MAX_SHAPES) return base
  const id = nextId(base.shapes)
  if (base.tool === 'text') {
    const made = add(base, { id, kind: 'text', x, y, text: '' })
    return { ...made, before: base.shapes, isTyping: true, tool: 'select' }
  }
  if (base.tool === 'box') {
    const origin: Shape = { id, kind: 'box', x, y, w: 1, h: 1, text: '' }
    return {
      ...add(base, origin),
      before: base.shapes,
      drag: { kind: 'corner', id, corner: 3, origin, isNew: true },
    }
  }
  const origin: Shape = { id, kind: 'line', x, y, x2: x, y2: y, arrow: base.tool === 'arrow' }

  return {
    ...add(base, origin),
    before: base.shapes,
    drag: { kind: 'end', id, end: 'end', origin, isNew: true },
  }
}

/** Where a drag has taken its shape: always worked out from where it began. */
const pointerMove = (state: State, x: number, y: number): State => {
  const drag = state.drag
  if (drag === undefined) return state
  const origin = drag.origin
  const next =
    drag.kind === 'move'
      ? translate(origin, x - drag.fromX, y - drag.fromY)
      : drag.kind === 'corner' && origin.kind === 'box'
        ? dragCorner(origin, drag.corner, x, y)
        : drag.kind === 'end' && origin.kind === 'line'
          ? dragEnd(origin, drag.end, x, y)
          : origin

  return { ...state, shapes: replaceShape(state.shapes, next), cursorX: Math.max(0, x), cursorY: Math.max(0, y) }
}

const pointerUp = (state: State): State => {
  const drag = state.drag
  if (drag === undefined) return state
  const before = state.before ?? state.shapes
  const done = { ...state, drag: undefined, before: undefined }
  const shape = find(done, drag.id)
  if (drag.kind === 'move' || !drag.isNew || shape === undefined) return commit(done, before)
  if (shape.kind === 'line') {
    // A click with no drag makes no line.
    if (shape.x === shape.x2 && shape.y === shape.y2) {
      return { ...done, shapes: before, selected: undefined }
    }
    return { ...commit(done, before), tool: 'select' }
  }
  if (shape.kind === 'box') {
    // A click, or a drag too small to hold a label, makes a box of the default size.
    const sized = shape.w < 2 || shape.h < 2 ? { ...shape, ...DEFAULT_BOX } : shape
    return {
      ...done,
      shapes: replaceShape(done.shapes, sized),
      before,
      isTyping: true,
      tool: 'select',
    }
  }

  return commit(done, before)
}

const describe = (shape: Shape | undefined): string => {
  if (shape === undefined) return 'nothing selected'
  if (shape.kind === 'box') return `box ${shape.w}x${shape.h} at ${shape.x},${shape.y}`
  if (shape.kind === 'line') return `${shape.arrow ? 'arrow' : 'line'} ${shape.x},${shape.y} to ${shape.x2},${shape.y2}`
  return `text at ${shape.x},${shape.y}`
}

const hint = (state: State): string => {
  if (state.isTyping) return 'typing: enter to finish'
  if (state.tool !== 'select') return 'drag to draw, or enter at the cursor'
  if (state.selected === undefined) return 'click the canvas for keys · tab cycles · esc returns to the prompt'
  return 'arrows move · shift+arrows resize · e edit · d copy · x delete · [ ] order'
}

/** One canvas row as runs of equal style: plain, selected or cursor. */
const runsOf = (row: string, owners: string[], selected: string | undefined, cursor: number): [string, number][] => {
  const runs: [string, number][] = []
  for (let x = 0; x < row.length; x += 1) {
    const style = x === cursor ? 2 : selected !== undefined && owners[x] === selected ? 1 : 0
    const glyph = row[x] ?? ' '
    const cell = glyph === ' ' ? BLANK : glyph
    const last = runs.at(-1)
    if (last !== undefined && last[1] === style) last[0] += cell
    else runs.push([cell, style])
  }

  return runs
}

const Editor: ClientModule<JsonValue, State> = (rawProps, surface) => {
  const props = rawProps as unknown as EditorProps
  const { Box, Text, Button } = surface.elements
  const columns = surface.columns > 0 ? surface.columns : 60
  const rows = Math.max(1, (surface.rows > 0 ? surface.rows : 18) - HEADER_ROWS)

  // A new `rev` is another drawing: the local state starts over from the props.
  const now = (): State => {
    const kept = surface.state
    if (kept === undefined || kept.rev !== props.rev) return initial(props)
    // An editor left open across a reload holds a state made before clears were counted.
    if ((kept.clears ?? 0) === props.clears) return kept
    // `/draw clear` ran: the canvas empties, and what it held becomes an undo step.
    const emptied: State = {
      ...kept,
      clears: props.clears,
      shapes: [],
      selected: undefined,
      drag: undefined,
      before: undefined,
      isTyping: false,
    }

    return kept.shapes.length === 0 ? emptied : commit(emptied, kept.shapes)
  }
  const post = (state: State, action: EditorPost['action']): void => {
    const data: EditorPost = { action, name: props.name, style: state.style, shapes: state.shapes }
    surface.post(data as unknown as JsonValue)
  }
  /**
   * Applies a change, and saves once it has settled: a drag or a run of typing
   * saves when it ends, not on every step of it.
   */
  const apply = (change: (state: State) => State): void => {
    const state = now()
    const next = change(state)
    if (next === state) return
    surface.setState(next)
    const isSettled = next.drag === undefined && !next.isTyping
    const wasBusy = state.drag !== undefined || state.isTyping
    if (isSettled && (wasBusy || next.shapes !== state.shapes || next.style !== state.style)) {
      post(next, 'save')
    }
  }

  surface.onPointer((event: ClientPointerEvent) => {
    const x = event.x
    const y = event.y - HEADER_ROWS
    if (event.type === 'down' && event.button === 'left' && y >= 0 && y < rows && x >= 0) {
      apply(state => pointerDown(state, x, y))
    } else if (event.type === 'move') {
      apply(state => pointerMove(state, x, y))
    } else if (event.type === 'up') {
      apply(pointerUp)
    }
  })

  surface.onKey((event: ClientKeyEvent) => {
    const state = now()
    const action = ({ c: 'copy', i: 'insert', q: 'close' } as const)[event.key]
    if (!state.isTyping && action !== undefined) return post(state, action)
    apply(one => (one.isTyping ? typeKey(one, event) : commandKey(one, event)))
  })

  const state = now()
  const drawn = raster({ name: props.name, style: state.style, shapes: state.shapes }, columns, rows)
  const shape = find(state, state.selected)
  const typed = state.isTyping && shape !== undefined && shape.kind !== 'line' ? ` "${shape.text}"` : ''
  // The props carry the drawing as the hooks module last stored it, so "saved"
  // is its word that the store holds what is on screen, not the editor's guess.
  const isSaved = props.style === state.style && sameShapes(props.shapes, state.shapes)
  const saved = isSaved ? 'saved' : 'editing'

  return (
    <Box flexDirection="column">
      <Box flexDirection="row" height={TOOLBAR_ROWS} overflow="hidden" columnGap={1}>
        {TOOLS.map(one => (
          <Button
            key={`tool-${one.tool}`}
            label={one.label}
            plain
            dimColor={state.tool !== one.tool}
            onPress={() => apply(current => ({ ...stopTyping(current), tool: one.tool }))}
          />
        ))}
        <Text dimColor>|</Text>
        <Button key="undo" label="u:Undo" plain dimColor onPress={() => apply(current => commandKey(stopTyping(current), { key: 'u' }))} />
        <Button key="redo" label="r:Redo" plain dimColor onPress={() => apply(current => commandKey(stopTyping(current), { key: 'r' }))} />
        <Button key="style" label={`y:${state.style}`} plain dimColor onPress={() => apply(current => commandKey(current, { key: 'y' }))} />
        <Button key="copy" label="c:Copy" plain dimColor onPress={() => post(now(), 'copy')} />
        <Button key="insert" label="i:Insert" plain dimColor onPress={() => post(now(), 'insert')} />
        <Button key="close" label="q:Close" plain dimColor onPress={() => post(stopTyping(now()), 'close')} />
      </Box>
      <Text dimColor wrap="truncate-end">
        {`${props.name} · ${saved} · ${state.tool} · ${state.cursorX},${state.cursorY} · ${describe(shape)}${typed} · ${hint(state)}`}
      </Text>
      {drawn.rows.map((row, y) => (
        <Text wrap="truncate-end">
          {runsOf(row, drawn.owner[y] ?? [], state.selected, y === state.cursorY ? state.cursorX : -1).map(
            ([text, style]) =>
              style === 2 ? (
                <Text inverse>{text}</Text>
              ) : style === 1 ? (
                <Text color="cyan" bold>
                  {text}
                </Text>
              ) : (
                <Text>{text}</Text>
              ),
          )}
        </Text>
      ))}
    </Box>
  )
}

export default Editor
