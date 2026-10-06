import type { BoxShape, Drawing, LineShape, Shape, Style } from '../types'

export const MAX_SHAPES = 400
export const MAX_TEXT = 200
export const MAX_COORD = 2000
export const NAME = /^[A-Za-z0-9_-]{1,40}$/

type Glyphs = {
  hz: string
  vt: string
  tl: string
  tr: string
  bl: string
  br: string
  cross: string
  right: string
  left: string
  up: string
  down: string
}

const GLYPHS: Record<Style, Glyphs> = {
  ascii: {
    hz: '-',
    vt: '|',
    tl: '+',
    tr: '+',
    bl: '+',
    br: '+',
    cross: '+',
    right: '>',
    left: '<',
    up: '^',
    down: 'v',
  },
  unicode: {
    hz: '─',
    vt: '│',
    tl: '┌',
    tr: '┐',
    bl: '└',
    br: '┘',
    cross: '┼',
    right: '▶',
    left: '◀',
    up: '▲',
    down: '▼',
  },
}

export type Cell = { x: number; y: number; glyph: string }

/** What a pointer landed on: a shape, and which part of it. */
export type Hit = {
  shape: Shape
  /** A box corner (0 top-left, 1 top-right, 2 bottom-left, 3 bottom-right). */
  corner?: 0 | 1 | 2 | 3
  /** A line's end. */
  end?: 'start' | 'end'
}

export type Raster = {
  rows: string[]
  /** `owner[y][x]` is the id of the topmost shape with a cell there, or ''. */
  owner: string[][]
}

export const blank = (name: string): Drawing => ({ name, style: 'ascii', shapes: [] })

const clamp = (n: number, low: number, high: number): number => Math.min(high, Math.max(low, n))

const boxCells = (box: BoxShape, g: Glyphs): Cell[] => {
  const cells: Cell[] = []
  const right = box.x + box.w - 1
  const bottom = box.y + box.h - 1
  for (let x = box.x; x <= right; x += 1) {
    const isEdge = x === box.x || x === right
    cells.push({ x, y: box.y, glyph: isEdge ? (x === box.x ? g.tl : g.tr) : g.hz })
    if (bottom !== box.y) {
      cells.push({ x, y: bottom, glyph: isEdge ? (x === box.x ? g.bl : g.br) : g.hz })
    }
  }
  for (let y = box.y + 1; y < bottom; y += 1) {
    cells.push({ x: box.x, y, glyph: g.vt })
    if (right !== box.x) cells.push({ x: right, y, glyph: g.vt })
  }
  if (box.text !== '' && box.w >= 3 && box.h >= 3) {
    const label = box.text.slice(0, box.w - 2)
    const startX = box.x + 1 + Math.floor((box.w - 2 - label.length) / 2)
    const labelY = box.y + Math.floor((box.h - 1) / 2)
    for (let i = 0; i < label.length; i += 1) {
      cells.push({ x: startX + i, y: labelY, glyph: label[i] ?? ' ' })
    }
  }

  return cells
}

const lineCells = (line: LineShape, g: Glyphs): Cell[] => {
  const cells: Cell[] = []
  const dx = Math.sign(line.x2 - line.x)
  const dy = Math.sign(line.y2 - line.y)
  for (let x = line.x; x !== line.x2; x += dx) cells.push({ x, y: line.y, glyph: g.hz })
  if (dx !== 0 && dy !== 0) {
    const corner = dx > 0 ? (dy > 0 ? g.tr : g.br) : dy > 0 ? g.tl : g.bl
    cells.push({ x: line.x2, y: line.y, glyph: corner })
  }
  for (let y = dx !== 0 && dy !== 0 ? line.y + dy : line.y; y !== line.y2; y += dy) {
    cells.push({ x: line.x2, y, glyph: g.vt })
  }
  const head = dy > 0 ? g.down : dy < 0 ? g.up : dx < 0 ? g.left : g.right
  const tail = dy !== 0 ? g.vt : g.hz
  cells.push({ x: line.x2, y: line.y2, glyph: line.arrow ? head : tail })

  return cells
}

/** Every cell a shape paints, in paint order. */
export const cellsOf = (shape: Shape, style: Style): Cell[] => {
  const g = GLYPHS[style]
  if (shape.kind === 'box') return boxCells(shape, g)
  if (shape.kind === 'line') return lineCells(shape, g)

  return [...shape.text].map((glyph, i) => ({ x: shape.x + i, y: shape.y, glyph }))
}

/** Paints shapes onto a `columns` by `rows` grid whose top-left cell is `left,top`. */
export const raster = (
  drawing: Drawing,
  columns: number,
  rows: number,
  left = 0,
  top = 0,
): Raster => {
  const g = GLYPHS[drawing.style]
  const grid = Array.from({ length: rows }, () => Array.from({ length: columns }, () => ' '))
  const owner = Array.from({ length: rows }, () => Array.from({ length: columns }, () => ''))
  for (const shape of drawing.shapes) {
    for (const cell of cellsOf(shape, drawing.style)) {
      const row = grid[cell.y - top]
      const under = row?.[cell.x - left]
      if (row === undefined || under === undefined) continue
      const isCrossing =
        shape.kind === 'line' &&
        ((under === g.hz && cell.glyph === g.vt) || (under === g.vt && cell.glyph === g.hz))
      row[cell.x - left] = isCrossing ? g.cross : cell.glyph
      const owners = owner[cell.y - top]
      if (owners !== undefined) owners[cell.x - left] = shape.id
    }
  }

  return { rows: grid.map(row => row.join('')), owner }
}

/** The drawing as text, cropped to what it paints. Empty when it holds nothing. */
export const toText = (drawing: Drawing): string => {
  const cells = drawing.shapes.flatMap(shape => cellsOf(shape, drawing.style))
  if (cells.length === 0) return ''
  const left = Math.min(...cells.map(cell => cell.x))
  const top = Math.min(...cells.map(cell => cell.y))
  const columns = Math.max(...cells.map(cell => cell.x)) - left + 1
  const rows = Math.max(...cells.map(cell => cell.y)) - top + 1

  return raster(drawing, columns, rows, left, top)
    .rows.map(row => row.trimEnd())
    .join('\n')
}

export const fenced = (drawing: Drawing): string => `\`\`\`ascii\n${toText(drawing)}\n\`\`\``

const inBox = (box: BoxShape, x: number, y: number): boolean =>
  x >= box.x && y >= box.y && x < box.x + box.w && y < box.y + box.h

/**
 * The shape under a cell: the topmost one that paints it, else the smallest
 * box that encloses it, so a box nested in another is still reachable.
 */
export const hitTest = (drawing: Drawing, x: number, y: number): Hit | undefined => {
  for (let i = drawing.shapes.length - 1; i >= 0; i -= 1) {
    const shape = drawing.shapes[i]
    if (shape === undefined) continue
    if (!cellsOf(shape, drawing.style).some(cell => cell.x === x && cell.y === y)) continue
    if (shape.kind === 'box') {
      const isLeft = x === shape.x
      const isRight = x === shape.x + shape.w - 1
      const isTop = y === shape.y
      const isBottom = y === shape.y + shape.h - 1
      if ((isLeft || isRight) && (isTop || isBottom)) {
        return { shape, corner: isTop ? (isLeft ? 0 : 1) : isLeft ? 2 : 3 }
      }
    }
    if (shape.kind === 'line') {
      if (x === shape.x2 && y === shape.y2) return { shape, end: 'end' }
      if (x === shape.x && y === shape.y) return { shape, end: 'start' }
    }

    return { shape }
  }
  const enclosing = drawing.shapes
    .filter((shape): shape is BoxShape => shape.kind === 'box' && inBox(shape, x, y))
    .sort((a, b) => a.w * a.h - b.w * b.h)[0]

  return enclosing === undefined ? undefined : { shape: enclosing }
}

/** Moves a shape by a delta, stopping at the canvas's top and left edges. */
export const translate = (shape: Shape, dx: number, dy: number): Shape => {
  const minX = shape.kind === 'line' ? Math.min(shape.x, shape.x2) : shape.x
  const minY = shape.kind === 'line' ? Math.min(shape.y, shape.y2) : shape.y
  const stepX = Math.max(dx, -minX)
  const stepY = Math.max(dy, -minY)
  if (shape.kind === 'line') {
    return {
      ...shape,
      x: shape.x + stepX,
      y: shape.y + stepY,
      x2: shape.x2 + stepX,
      y2: shape.y2 + stepY,
    }
  }

  return { ...shape, x: shape.x + stepX, y: shape.y + stepY }
}

/** A box with one corner dragged to `x,y` and the opposite corner held. */
export const dragCorner = (box: BoxShape, corner: 0 | 1 | 2 | 3, x: number, y: number): BoxShape => {
  const anchorX = corner === 0 || corner === 2 ? box.x + box.w - 1 : box.x
  const anchorY = corner === 0 || corner === 1 ? box.y + box.h - 1 : box.y
  const toX = clamp(x, 0, MAX_COORD)
  const toY = clamp(y, 0, MAX_COORD)

  return {
    ...box,
    x: Math.min(anchorX, toX),
    y: Math.min(anchorY, toY),
    w: Math.abs(anchorX - toX) + 1,
    h: Math.abs(anchorY - toY) + 1,
  }
}

/** A line with one end moved to `x,y`. */
export const dragEnd = (line: LineShape, end: 'start' | 'end', x: number, y: number): LineShape => {
  const toX = clamp(x, 0, MAX_COORD)
  const toY = clamp(y, 0, MAX_COORD)

  return end === 'start' ? { ...line, x: toX, y: toY } : { ...line, x2: toX, y2: toY }
}

export const nextId = (shapes: readonly Shape[]): string => {
  const highest = shapes.reduce((max, shape) => Math.max(max, Number(shape.id.slice(1)) || 0), 0)

  return `s${highest + 1}`
}

export const replaceShape = (shapes: readonly Shape[], next: Shape): Shape[] =>
  shapes.map(shape => (shape.id === next.id ? next : shape))

/** Whether two shape lists hold the same shapes in the same order, field by field. */
export const sameShapes = (a: readonly Shape[], b: readonly Shape[]): boolean =>
  a.length === b.length &&
  a.every((one, i) => {
    const left = Object.entries(one)
    const right = b[i] as Record<string, unknown> | undefined
    return (
      right !== undefined &&
      left.length === Object.keys(right).length &&
      left.every(([key, value]) => right[key] === value)
    )
  })

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_COORD

const isLabel = (value: unknown): value is string =>
  // eslint-disable-next-line no-control-regex
  typeof value === 'string' && value.length <= MAX_TEXT && !/[\u0000-\u001f\u007f]/.test(value)

const parseShape = (value: unknown): Shape | undefined => {
  if (typeof value !== 'object' || value === null) return undefined
  const one = value as Record<string, unknown>
  if (typeof one.id !== 'string' || !/^s\d{1,6}$/.test(one.id)) return undefined
  if (!isCount(one.x) || !isCount(one.y)) return undefined
  const base = { id: one.id, x: one.x, y: one.y }
  if (one.kind === 'box' && isCount(one.w) && isCount(one.h) && one.w >= 1 && one.h >= 1 && isLabel(one.text)) {
    return { ...base, kind: 'box', w: one.w, h: one.h, text: one.text }
  }
  if (one.kind === 'line' && isCount(one.x2) && isCount(one.y2) && typeof one.arrow === 'boolean') {
    return { ...base, kind: 'line', x2: one.x2, y2: one.y2, arrow: one.arrow }
  }
  if (one.kind === 'text' && isLabel(one.text)) return { ...base, kind: 'text', text: one.text }

  return undefined
}

/**
 * Reads a drawing from data the hooks did not make: a surface module's post,
 * a stored value, a file. Undefined unless every field is what the model allows.
 */
export const parseDrawing = (value: unknown): Drawing | undefined => {
  if (typeof value !== 'object' || value === null) return undefined
  const one = value as Record<string, unknown>
  if (typeof one.name !== 'string' || !NAME.test(one.name)) return undefined
  if (one.style !== 'ascii' && one.style !== 'unicode') return undefined
  if (!Array.isArray(one.shapes) || one.shapes.length > MAX_SHAPES) return undefined
  const shapes: Shape[] = []
  const seen = new Set<string>()
  for (const item of one.shapes) {
    const shape = parseShape(item)
    if (shape === undefined || seen.has(shape.id)) return undefined
    seen.add(shape.id)
    shapes.push(shape)
  }

  return { name: one.name, style: one.style, shapes }
}

const BLOCK = /^```ascii([^\n]*)\n([\s\S]*?)^```[ \t]*$/gm

export type Segment =
  | { kind: 'markdown'; text: string }
  | { kind: 'ascii'; info: string; lines: string[] }

/** Splits text into markdown and closed ```ascii blocks, in order. */
export const parseBlocks = (text: string): Segment[] => {
  const segments: Segment[] = []
  let last = 0
  for (const match of text.matchAll(BLOCK)) {
    const before = text.slice(last, match.index).trim()
    if (before !== '') segments.push({ kind: 'markdown', text: before })
    const body = (match[2] ?? '').replace(/\n$/, '')
    segments.push({ kind: 'ascii', info: (match[1] ?? '').trim(), lines: body.split('\n') })
    last = match.index + match[0].length
  }
  const rest = text.slice(last).trim()
  if (rest !== '') segments.push({ kind: 'markdown', text: rest })

  return segments
}
