import { describe, expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import type { Current, Drawing, Shape } from '../types'
import {
  blank,
  dragCorner,
  dragEnd,
  fenced,
  hitTest,
  parseBlocks,
  parseDrawing,
  raster,
  toText,
  translate,
} from './model'

const SURFACES = ['terminal', 'desktop'] as const

const drawing = (shapes: Shape[], style: Drawing['style'] = 'ascii'): Drawing => ({
  name: 'demo',
  style,
  shapes,
})

const box = (id: string, x: number, y: number, w: number, h: number, text = ''): Shape => ({
  id,
  kind: 'box',
  x,
  y,
  w,
  h,
  text,
})

// The test's `$` is the engine's, so a run names what the engine would stamp.
const run = (args: string) =>
  ({
    command: 'draw',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  }) as const

const PANE = {
  component: 'Pane',
  requestId: 'draw',
  props: {
    title: 'draw',
    isFocused: true,
    bodyColumns: 60,
    placement: 'inline',
    scroll: { offset: 0, bodyRows: 16 },
    view: {},
  },
} as const

/** Stands in for the engine beneath the mod: a store in memory, and the calls it makes outward. */
const engine = (on: On) => {
  const seen = { copied: '', filled: '', draft: '', closed: 0, opened: 0, files: new Map<string, string>() }
  mock.store(on)
  on('ui.close', () => {
    seen.closed += 1
    return { value: undefined }
  })
  on('prompt.read', () => ({ value: { text: seen.draft, cursor: seen.draft.length } }))
  on('ui.open', () => {
    seen.opened += 1
    return { value: { isPlaced: true } }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('ui.copy', (_$, e) => {
    seen.copied = e.text
    return { value: { isCopied: true } }
  })
  on('prompt.fill', (_$, e) => {
    seen.filled = e.text
    return { isFilled: true }
  })
  // The engine hands a path on as it resolved it, so files are kept by their last segment.
  const leaf = (path: string): string => path.split('/').at(-1) ?? path
  on('fs.write', (_$, e) => {
    seen.files.set(leaf(e.path), e.text)
    return { value: undefined }
  })
  on('fs.read', (_$, e) => {
    const text = seen.files.get(leaf(e.path))
    return text === undefined ? { deny: 'no such file' } : { value: text }
  })

  return seen
}

describe('model', () => {
  test('a box draws its outline and centers its label', () => {
    expect(toText(drawing([box('s1', 0, 0, 8, 3, 'OK')]))).toBe('+------+\n|  OK  |\n+------+')
  })

  test('the unicode style changes glyphs and nothing else', () => {
    expect(toText(drawing([box('s1', 0, 0, 4, 3)], 'unicode'))).toBe('┌──┐\n│  │\n└──┘')
  })

  test('an arrow bends once, horizontally first, and ends in a head', () => {
    const arrow: Shape = { id: 's1', kind: 'line', x: 0, y: 0, x2: 3, y2: 2, arrow: true }
    expect(toText(drawing([arrow]))).toBe('---+\n   |\n   v')
    expect(toText(drawing([arrow], 'unicode'))).toBe('───┐\n   │\n   ▼')
  })

  test('a line crossing another line joins it', () => {
    const across: Shape = { id: 's1', kind: 'line', x: 0, y: 1, x2: 4, y2: 1, arrow: false }
    const down: Shape = { id: 's2', kind: 'line', x: 2, y: 0, x2: 2, y2: 2, arrow: false }
    expect(toText(drawing([across, down]))).toBe('  |\n--+--\n  |')
  })

  test('text is cropped to what is drawn, wherever it sits', () => {
    expect(toText(drawing([{ id: 's1', kind: 'text', x: 30, y: 9, text: 'hello' }]))).toBe('hello')
    expect(toText(blank('demo'))).toBe('')
  })

  test('a hit names the shape and the part under the pointer', () => {
    const outer = box('s1', 0, 0, 20, 8)
    const inner = box('s2', 4, 2, 6, 3)
    const line: Shape = { id: 's3', kind: 'line', x: 12, y: 4, x2: 16, y2: 4, arrow: true }
    const all = drawing([outer, inner, line])
    expect(hitTest(all, 0, 0)).toEqual({ shape: outer, corner: 0 })
    expect(hitTest(all, 9, 4)).toEqual({ shape: inner, corner: 3 })
    expect(hitTest(all, 6, 3)?.shape.id).toBe('s2')
    expect(hitTest(all, 16, 4)).toEqual({ shape: line, end: 'end' })
    expect(hitTest(all, 14, 6)?.shape.id).toBe('s1')
    expect(hitTest(all, 40, 40)).toBeUndefined()
  })

  test('moving stops at the top and left edges, resizing holds the far corner', () => {
    expect(translate(box('s1', 2, 1, 4, 3), -9, -9)).toMatchObject({ x: 0, y: 0, w: 4, h: 3 })
    expect(dragCorner(box('s1', 2, 2, 4, 3) as never, 3, 9, 6)).toMatchObject({ x: 2, y: 2, w: 8, h: 5 })
    expect(dragCorner(box('s1', 2, 2, 4, 3) as never, 0, 0, 0)).toMatchObject({ x: 0, y: 0, w: 6, h: 5 })
    const line = { id: 's1', kind: 'line', x: 1, y: 1, x2: 5, y2: 1, arrow: false } as const
    expect(dragEnd(line, 'end', 7, 4)).toMatchObject({ x: 1, y: 1, x2: 7, y2: 4 })
  })

  test('the selection grid names the shape that owns each cell', () => {
    const drawn = raster(drawing([box('s1', 0, 0, 3, 2)]), 4, 2)
    expect(drawn.rows).toEqual(['+-+ ', '+-+ '])
    expect(drawn.owner[0]).toEqual(['s1', 's1', 's1', ''])
  })

  test('outside data is a drawing only when every field is allowed', () => {
    const good = drawing([box('s1', 0, 0, 3, 3, 'ok')])
    expect(parseDrawing(JSON.parse(JSON.stringify(good)))).toEqual(good)
    for (const bad of [
      null,
      { ...good, name: '../etc' },
      { ...good, style: 'emoji' },
      { ...good, shapes: [{ ...good.shapes[0], x: -1 }] },
      { ...good, shapes: [{ ...good.shapes[0], text: 'a\u001b[31m' }] },
      { ...good, shapes: [good.shapes[0], good.shapes[0]] },
      { ...good, shapes: [{ id: 's1', kind: 'circle', x: 0, y: 0 }] },
    ]) {
      expect(parseDrawing(bad)).toBeUndefined()
    }
  })

  test('a fenced drawing parses back as one ascii block', () => {
    const [block] = parseBlocks(fenced(drawing([box('s1', 0, 0, 3, 2)])))
    expect(block).toEqual({ kind: 'ascii', info: '', lines: ['+-+', '+-+'] })
    expect(parseBlocks('```ascii\n+-+').map(one => one.kind)).toEqual(['markdown'])
  })
})

describe('editor', () => {
  test('drag a box, type its label, and it is saved under the drawing name', async ($, on) => {
    engine(on)
    await $.command.run(run('login'))
    for (const surface of SURFACES) {
      await $.command.run(run('rm login'))
      await $.command.run(run('login'))
      const ui = await $.ui.mount({ plugin: 'ascii-canvas', surface, ...PANE })
      await ui.resize({ columns: 60, rows: 16 })
      await ui.key({ key: 'b' })
      // Rows 0 and 1 of the region are the toolbar and the status row, so canvas row y is region row y + 2.
      await ui.pointer({ type: 'down', x: 2, y: 2, button: 'left' })
      expect(await ui.find({ type: 'Text', text: /^login · .* · 2,0 · /, in: 'editor' })).toBeDefined()
      await ui.pointer({ type: 'move', x: 13, y: 4, button: 'left' })
      await ui.pointer({ type: 'up', x: 13, y: 4, button: 'left' })
      for (const key of 'Sign in') await ui.key({ key })
      await ui.key({ key: 'return' })
      expect(await ui.find({ type: 'Text', text: '|\u00a0Sign\u00a0in\u00a0\u00a0|', in: 'editor' })).toBeDefined()
      // A blank cell is drawn as a no-break space: a surface that drops plain leading spaces would slide the row left.
      expect(await ui.find({ type: 'Text', text: /^ /, in: 'editor' })).toBeUndefined()
      await ui.unmount()
      const shown = await $.command.run(run('show login'))
      expect(shown.text).toContain('+----------+\n| Sign in  |\n+----------+')
    }
  })

  test('select, move, resize, duplicate, undo and delete from the keyboard', async ($, on) => {
    const seen = engine(on)
    await $.command.run(run('keys'))
    const ui = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await ui.resize({ columns: 60, rows: 16 })
    const text = async () => (await $.command.run(run('show keys'))).text ?? ''

    await ui.key({ key: 'b' })
    await ui.key({ key: 'return' })
    await ui.key({ key: 'A' })
    await ui.key({ key: 'return' })
    expect(await text()).toContain('+------------+\n|     A      |\n+------------+')

    await ui.key({ key: 'right', shift: true })
    await ui.key({ key: 'down', shift: true })
    expect(await text()).toContain('+-------------+\n|      A      |\n|             |\n+-------------+')

    // The copy lands two right and one down, over the original, so count shapes, not glyphs.
    const count = async () => {
      await $.command.run(run('save keys.json'))
      return (JSON.parse(seen.files.get('keys.json') ?? '{}') as Drawing).shapes.length
    }
    await ui.key({ key: 'd' })
    expect(await count()).toBe(2)
    await ui.key({ key: 'u' })
    expect(await count()).toBe(1)
    await ui.key({ key: 'r' })
    expect(await count()).toBe(2)
    await ui.key({ key: 'tab' })
    await ui.key({ key: 'x' })
    expect(await count()).toBe(1)
    await ui.unmount()
  })

  test('an arrow is dragged between two points and a click alone draws none', async ($, on) => {
    engine(on)
    await $.command.run(run('flow'))
    const ui = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await ui.resize({ columns: 60, rows: 16 })
    await ui.key({ key: 'a' })
    await ui.pointer({ type: 'down', x: 5, y: 3, button: 'left' })
    await ui.pointer({ type: 'up', x: 5, y: 3, button: 'left' })
    expect((await $.command.run(run('show flow'))).text).toContain('is empty')
    await ui.pointer({ type: 'down', x: 5, y: 3, button: 'left' })
    await ui.pointer({ type: 'move', x: 11, y: 3, button: 'left' })
    await ui.pointer({ type: 'up', x: 11, y: 3, button: 'left' })
    expect((await $.command.run(run('show flow'))).text).toContain('------>')
    await ui.unmount()
  })

  test('copy and insert hand the text out, and a post for another drawing is refused', async ($, on) => {
    const seen = engine(on)
    await $.command.run(run('mock'))
    const ui = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await ui.resize({ columns: 60, rows: 16 })
    await ui.key({ key: 't' })
    await ui.key({ key: 'return' })
    for (const key of 'hi') await ui.key({ key })
    await ui.key({ key: 'return' })
    await ui.key({ key: 'c' })
    expect(seen.copied).toBe('hi')
    await ui.key({ key: 'i' })
    expect(seen.filled).toBe('```ascii\nhi\n```\n')
    // A draft that ends mid-line gets a line break, so the fence starts its own line.
    seen.draft = 'b'
    await ui.key({ key: 'i' })
    expect(seen.filled).toBe('\n```ascii\nhi\n```\n')
    seen.draft = 'see this:\n'
    await ui.key({ key: 'i' })
    expect(seen.filled).toBe('```ascii\nhi\n```\n')

    await ui.post({ action: 'save', name: 'other', style: 'ascii', shapes: [] })
    await ui.post({ action: 'save', name: 'mock', style: 'ascii', shapes: [{ id: 'nope' }] })
    expect((await $.command.run(run('list'))).text).toBe('Saved drawings: mock')
    expect((await $.command.run(run('show'))).text).toContain('hi')
    await ui.unmount()
  })
})

describe('saving and closing', () => {
  test('the status row reads editing mid-change and saved once the store holds it', async ($, on) => {
    engine(on)
    await $.command.run(run('marker'))
    const ui = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await ui.resize({ columns: 60, rows: 16 })
    const status = async () => (await ui.find({ type: 'Text', text: /^marker · /, in: 'editor' }))?.text ?? ''
    expect(await status()).toContain('marker · saved')
    await ui.key({ key: 't' })
    await ui.key({ key: 'return' })
    await ui.key({ key: 'x' })
    expect(await status()).toContain('marker · editing')
    await ui.key({ key: 'return' })
    expect(await status()).toContain('marker · saved')
    await ui.unmount()
  })

  test('q in the editor and /draw close both close the pane, the drawing kept', async ($, on) => {
    const seen = engine(on)
    await $.command.run(run('shut'))
    const ui = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await ui.resize({ columns: 60, rows: 16 })
    await ui.key({ key: 't' })
    await ui.key({ key: 'return' })
    await ui.key({ key: 'q' })
    expect(seen.closed).toBe(0)
    await ui.key({ key: 'return' })
    await ui.key({ key: 'q' })
    expect(seen.closed).toBe(1)
    await ui.unmount()
    expect((await $.command.run(run('close'))).text).toContain('Closed the editor')
    expect(seen.closed).toBe(2)
    expect((await $.command.run(run('show shut'))).text).toContain('q')
  })

  test('rename moves the drawing to the new name and refuses one that is taken', async ($, on) => {
    engine(on)
    await $.command.run(run('first'))
    const ui = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await ui.resize({ columns: 60, rows: 16 })
    await ui.key({ key: 't' })
    await ui.key({ key: 'return' })
    for (const key of 'kept') await ui.key({ key })
    await ui.key({ key: 'return' })
    await ui.unmount()

    expect((await $.command.run(run('rename first'))).text).toContain('already named')
    expect((await $.command.run(run('rename bad/name'))).text).toContain('needs a new name')
    expect((await $.command.run(run('rename second'))).text).toBe('Renamed "first" to "second".')
    expect((await $.command.run(run('list'))).text).toBe('Saved drawings: second')
    expect((await $.command.run(run('show'))).text).toContain('kept')

    await $.command.run(run('third'))
    expect((await $.command.run(run('rename second'))).text).toContain('already exists')
  })
})

describe('/draw', () => {
  test('export writes text, save writes an editable file that load opens again', async ($, on) => {
    const seen = engine(on)
    await $.command.run(run('arch'))
    const ui = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await ui.resize({ columns: 60, rows: 16 })
    await ui.key({ key: 'b' })
    await ui.key({ key: 'return' })
    for (const key of 'API') await ui.key({ key })
    await ui.key({ key: 'return' })
    await ui.unmount()

    await $.command.run(run('export out.txt'))
    expect(seen.files.get('out.txt')).toBe('+------------+\n|    API     |\n+------------+\n')
    await $.command.run(run('save arch.draw.json'))
    await $.command.run(run('rm arch'))
    expect((await $.command.run(run('list'))).text).toBe('No saved drawings yet.')
    expect((await $.command.run(run('load arch.draw.json'))).text).toContain('Editing "arch" (1 shape)')
    expect((await $.command.run(run('show arch'))).text).toContain('|    API     |')
  })

  test('new opens a blank drawing, named for you when you give no name', async ($, on) => {
    engine(on)
    expect((await $.command.run(run('new'))).text).toContain('Editing "untitled" (0 shapes)')
    expect((await $.command.run(run('new'))).text).toContain('Editing "untitled-2" (0 shapes)')
    expect((await $.command.run(run('new'))).text).toContain('Editing "untitled-3" (0 shapes)')
    expect((await $.command.run(run('new flow'))).text).toContain('Editing "flow" (0 shapes)')
    expect((await $.command.run(run('new flow'))).text).toContain('already exists')
    expect((await $.command.run(run('new bad/name'))).text).toContain('is not a drawing name')
    expect((await $.command.run(run('list'))).text).toBe('Saved drawings: untitled, untitled-2, untitled-3, flow')
  })

  test('clear empties the open drawing, and u in the editor brings it back', async ($, on) => {
    const seen = engine(on)
    await $.command.run(run('wipe'))
    const ui = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await ui.resize({ columns: 60, rows: 16 })
    await ui.key({ key: 't' })
    await ui.key({ key: 'return' })
    for (const key of 'kept') await ui.key({ key })
    await ui.key({ key: 'return' })
    expect((await $.command.run(run('show wipe'))).text).toContain('kept')

    const cleared = (await $.command.run(run('clear'))).text
    expect(cleared).toContain('Cleared "wipe"')
    expect(cleared).toContain('u brings it back')
    expect(seen.opened).toBe(2)
    expect((await $.command.run(run('show wipe'))).text).toContain('is empty')
    expect((await $.command.run(run('clear'))).text).toContain('already empty')
    expect(seen.opened).toBe(3)
    await ui.redraw(PANE.props)
    expect(await ui.find({ type: 'Text', text: /kept/, in: 'editor' })).toBeUndefined()

    await ui.key({ key: 'u' })
    expect((await $.command.run(run('show wipe'))).text).toContain('kept')
    await ui.unmount()
  })

  test('clear with the editor closed opens it empty, and u in the new editor brings it back', async ($, on) => {
    const seen = engine(on)
    await $.command.run(run('gone'))
    const before = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await before.resize({ columns: 60, rows: 16 })
    await before.key({ key: 't' })
    await before.key({ key: 'return' })
    for (const key of 'kept') await before.key({ key })
    await before.key({ key: 'return' })
    await before.unmount()
    await $.command.run(run('close'))

    const cleared = (await $.command.run(run('clear'))).text
    expect(cleared).toContain('Cleared "gone"')
    expect(cleared).toContain('u brings it back')
    expect(seen.opened).toBe(2)
    expect((await $.command.run(run('show gone'))).text).toContain('is empty')

    const after = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await after.resize({ columns: 60, rows: 16 })
    expect(await after.find({ type: 'Text', text: /kept/, in: 'editor' })).toBeUndefined()
    await after.key({ key: 'u' })
    expect((await $.command.run(run('show gone'))).text).toContain('kept')
    await after.unmount()
  })

  test('a clear is not undoable from another drawing opened after it', async ($, on) => {
    engine(on)
    await $.command.run(run('first'))
    const before = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await before.resize({ columns: 60, rows: 16 })
    await before.key({ key: 't' })
    await before.key({ key: 'return' })
    for (const key of 'kept') await before.key({ key })
    await before.key({ key: 'return' })
    await before.unmount()
    await $.command.run(run('clear'))
    await $.command.run(run('new second'))

    const after = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await after.resize({ columns: 60, rows: 16 })
    await after.key({ key: 'u' })
    expect((await $.command.run(run('show second'))).text).toContain('is empty')
    await after.unmount()
  })

  test('clear works on session state saved before clears were counted', async ($, on) => {
    engine(on)
    // What a session holds when the mod reloads over a version that had no `clears`.
    let isOld = true
    on('state.set', (_$, e, next) => {
      if (!isOld) return next(e)
      isOld = false
      const { clears: _dropped, ...rest } = e.value as Current

      return next({ ...e, value: rest as Current })
    })
    await $.command.run(run('demo'))
    const ui = await $.ui.mount({ plugin: 'ascii-canvas', surface: 'terminal', ...PANE })
    await ui.resize({ columns: 60, rows: 16 })
    await ui.key({ key: 't' })
    await ui.key({ key: 'return' })
    for (const key of 'old') await ui.key({ key })
    await ui.key({ key: 'return' })

    expect((await $.command.run(run('clear'))).text).toContain('Cleared "demo"')
    await ui.redraw(PANE.props)
    expect(await ui.find({ type: 'Text', text: /^demo · saved/, in: 'editor' })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /old/, in: 'editor' })).toBeUndefined()
    await ui.key({ key: 'u' })
    expect((await $.command.run(run('show demo'))).text).toContain('old')
    await ui.unmount()
  })

  test('a bad name or subcommand answers with a reason and opens nothing', async ($, on) => {
    engine(on)
    expect((await $.command.run(run('show ../etc'))).text).toContain('is not a drawing name')
    expect((await $.command.run(run('frobnicate now'))).text).toContain('unknown subcommand')
    expect((await $.command.run(run('load missing.json'))).text).toContain('not a readable drawing file')
  })

  test('only the person reads or writes a file, or deletes, clears or renames a drawing', async ($, on) => {
    const seen = engine(on)
    seen.files.set('demo.draw.json', JSON.stringify(drawing([box('s1', 0, 0, 14, 3, 'API')])))
    seen.files.set('other.draw.json', JSON.stringify(blank('other')))
    expect((await $.command.run(run('load demo.draw.json'))).text).toContain('Editing "demo" (1 shape)')

    for (const origin of [{ kind: 'peer' }, { kind: 'plugin', name: 'other' }] as const) {
      for (const args of [
        'export out.txt',
        'save copy.draw.json',
        'load other.draw.json',
        'rm demo',
        'clear',
        'rename moved',
      ]) {
        const answer = await $.command.run({ ...run(args), origin })
        expect(answer.text).toBe('Only the person can load, save, export, delete, clear or rename a drawing.')
      }
    }

    expect([...seen.files.keys()]).toEqual(['demo.draw.json', 'other.draw.json'])
    expect((await $.command.run(run('list'))).text).toBe('Saved drawings: demo')
    expect((await $.command.run(run('show demo'))).text).toContain('API')
  })
})

describe('ascii blocks', () => {
  test('an assistant block with an ascii fence is boxed, its prose kept', async $ => {
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({
        plugin: 'ascii-canvas',
        surface,
        component: 'AssistantMessage',
        props: { text: 'Here it is:\n\n```ascii\n[A]-->[B]\n```\n\nDone.', isFirstOfReply: true },
      })
      expect(await ui.find({ type: 'Text', text: '[A]-->[B]' })).toBeDefined()
      expect(await ui.find({ type: 'Markdown', text: 'Here it is:' })).toBeDefined()
      await ui.unmount()
    }
  })
})
