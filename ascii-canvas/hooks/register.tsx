import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderInput } from 'claude-code'

import type { Drawing, Shape } from '../types'
import type { EditorProps } from './editor'
import { NAME, blank, fenced, parseBlocks, parseDrawing, toText } from './model'
import type { Segment } from './model'

const COMMAND = 'draw'
const PANE = 'draw'
const EDITOR = 'editor'
const DEFAULT_NAME = 'untitled'
const LAST = 'last'
const MAX_MARKDOWN = 10000
const MAX_LINES = 200
const MIN_ROWS = 10

// The origins that are the person's own gesture: Enter at the prompt, the
// Remote Control bridge, and the host's own turn under `claude -p`.
const PERSON: ReadonlySet<string> = new Set(['composer', 'bridge', 'sdk'])

// The verbs that read or write a file at a path given, or delete, empty or
// rename a drawing.
const GUARDED: ReadonlySet<string> = new Set(['load', 'save', 'export', 'rm', 'clear', 'rename'])

const USAGE = [
  'Usage:',
  '  /draw [name]            open the editor on a drawing (default: the last one)',
  '  /draw new [name]        open a blank drawing (untitled, untitled-2, ... when unnamed)',
  '  /draw clear             empty the drawing and open the editor on it (u undoes it)',
  '  /draw list              list saved drawings',
  '  /draw show [name]       print a drawing here, where the model can read it',
  '  /draw copy [name]       copy a drawing as text',
  '  /draw insert [name]     put a drawing in the prompt as a fenced block',
  '  /draw export <path> [name]   write the text to a file',
  '  /draw save <path> [name]     write the editable drawing to a .json file',
  '  /draw load <path>       open an editable drawing from a .json file',
  '  /draw rename <name>     rename the drawing the editor holds',
  '  /draw rm <name>         delete a saved drawing',
  '  /draw close             close the editor (the drawing is already saved)',
  '',
  'In the editor: click the canvas to give it the keyboard, then s b l a t pick a tool, drag to draw,',
  'type to label, arrows move, shift+arrows resize, u undo, c copy, i insert, q close.',
].join('\n')

const current = atom({ plugin: 'ascii-canvas', key: 'current' } as const, {
  drawing: blank(DEFAULT_NAME),
  rev: 0,
  clears: 0,
  cleared: [],
})

const keyOf = (name: string): string => `drawing:${name}`

/**
 * The clear count as a number. A session can hold a `current` written before
 * the count existed, and an absent or NaN prop makes the engine refuse the pane.
 */
const clearsOf = (held: { clears?: unknown }): number =>
  typeof held.clears === 'number' && Number.isFinite(held.clears) ? held.clears : 0

/** The shapes the last clear removed. A `current` written before they were kept has none. */
const clearedOf = (held: { cleared?: unknown }): Shape[] =>
  Array.isArray(held.cleared) ? (held.cleared as Shape[]) : []

const isDrawable = (segments: Segment[]): boolean =>
  segments.some(one => one.kind === 'ascii') &&
  segments.every(one =>
    one.kind === 'ascii' ? one.lines.length <= MAX_LINES : one.text.length <= MAX_MARKDOWN,
  )

/**
 * Draws text that holds a closed ```ascii fence: each fence in a bordered
 * box, the prose around it as markdown. Undefined leaves the row to the engine.
 */
function drawBlocks($: EngineInterface, e: RenderInput, text: string) {
  if (!text.includes('```ascii')) return undefined
  const segments = parseBlocks(text)
  if (!isDrawable(segments)) return undefined
  const { Box, Text, Markdown } = $.ui.resolve(e)

  return (
    <Box flexDirection="column">
      {segments.map(one =>
        one.kind === 'markdown' ? (
          <Markdown text={one.text} />
        ) : (
          <Box
            flexDirection="column"
            alignSelf="flex-start"
            borderStyle="round"
            borderColor="cyan"
            borderDimColor
            paddingX={1}
          >
            {one.info === '' ? null : <Text dimColor>{one.info}</Text>}
            {one.lines.map(row => (
              <Text color="cyan" wrap="truncate-end">
                {row === '' ? ' ' : row}
              </Text>
            ))}
          </Box>
        ),
      )}
    </Box>
  )
}

/** The saved drawing of that name, or a blank one. */
async function load($: EngineInterface, name: string): Promise<Drawing> {
  return parseDrawing(await $.store.get(keyOf(name))) ?? blank(name)
}

/** The drawing a command means: the named one, else the one the editor holds. */
async function resolve($: EngineInterface, name: string | undefined): Promise<Drawing | string> {
  if (name === undefined) return (await read($, current)).drawing
  if (!NAME.test(name)) return `"${name}" is not a drawing name (letters, digits, - and _)`

  return load($, name)
}

async function names($: EngineInterface): Promise<string[]> {
  const prefix = keyOf('')

  return (await $.store.keys()).filter(key => key.startsWith(prefix)).map(key => key.slice(prefix.length))
}

async function save($: EngineInterface, drawing: Drawing): Promise<void> {
  await $.store.set(keyOf(drawing.name), drawing)
  await $.store.set(LAST, drawing.name)
}

/**
 * Appends a drawing to the prompt as a fenced block. A fence only reads as one
 * from the start of a line, so a draft that ends mid-line gets a line break first.
 */
async function insert($: EngineInterface, drawing: Drawing): Promise<void> {
  const draft = (await $.prompt.read()).text
  const lead = draft === '' || draft.endsWith('\n') ? '' : '\n'
  await $.prompt.fill({ text: `${lead}${fenced(drawing)}\n`, mode: 'append' })
}

/** Puts the pane up on the drawing the editor holds. An editor already open keeps its state. */
const place = ($: EngineInterface, name: string) =>
  $.ui.open({
    id: PANE,
    title: `draw: ${name}`,
    focus: true,
    rows: 22,
    columns: 90,
  })

/** Makes a drawing the editor's and opens the pane on it. */
async function open($: EngineInterface, drawing: Drawing): Promise<string> {
  await update($, current, held => ({ ...held, drawing, rev: held.rev + 1, cleared: [] }))
  await $.store.set(LAST, drawing.name)
  const opened = await place($, drawing.name)
  const count = `${drawing.shapes.length} shape${drawing.shapes.length === 1 ? '' : 's'}`

  return opened.isPlaced
    ? `Editing "${drawing.name}" (${count}). Click the canvas to draw. Changes save as you go.`
    : `"${drawing.name}" is ready (${count}), but the pane could not be placed here.`
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Open the drawing editor: diagrams, UI mocks and text graphics as editable shapes',
    })

    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const [verb, first, second] = e.args.trim().split(/\s+/).filter(Boolean)

    // The model, a peer session or another plugin may not.
    if (verb !== undefined && GUARDED.has(verb) && !PERSON.has(e.origin.kind)) {
      return { text: 'Only the person can load, save, export, delete, clear or rename a drawing.' }
    }

    if (verb === undefined) {
      const last = await $.store.get(LAST)
      const name = typeof last === 'string' && NAME.test(last) ? last : DEFAULT_NAME
      return { text: await open($, await load($, name)) }
    }
    if (verb === 'help') return { text: USAGE }
    if (verb === 'new') {
      const taken = await names($)
      if (first !== undefined && !NAME.test(first)) {
        return { text: `draw: "${first}" is not a drawing name (letters, digits, - and _)` }
      }
      if (first !== undefined && taken.includes(first)) {
        return { text: `draw: "${first}" already exists. /draw ${first} opens it.` }
      }
      // With no name given, the first of untitled, untitled-2, untitled-3 that nothing holds.
      let name = first ?? DEFAULT_NAME
      for (let n = 2; first === undefined && taken.includes(name); n += 1) name = `${DEFAULT_NAME}-${n}`
      const made = blank(name)
      await save($, made)
      return { text: await open($, made) }
    }
    if (verb === 'clear') {
      const held = await read($, current)
      const { name } = held.drawing
      if (held.drawing.shapes.length === 0) {
        const opened = await place($, name)
        return {
          text: opened.isPlaced
            ? `"${name}" is already empty. The editor is open on it: click the canvas to draw.`
            : `"${name}" is already empty.`,
        }
      }
      const cleared = { ...held.drawing, shapes: [] }
      await save($, cleared)
      // An open editor undoes from its own history. One opened now starts from `cleared`.
      await update($, current, now => ({
        ...now,
        drawing: cleared,
        clears: clearsOf(now) + 1,
        cleared: held.drawing.shapes,
      }))
      const opened = await place($, name)
      return {
        text: opened.isPlaced
          ? `Cleared "${name}". Click the canvas, then u brings it back.`
          : `Cleared "${name}", but the pane could not be placed here.`,
      }
    }
    if (verb === 'close') {
      await $.ui.close({ id: PANE })
      return { text: 'Closed the editor. /draw opens it again.' }
    }
    if (verb === 'rename') {
      if (first === undefined || !NAME.test(first)) {
        return { text: `draw: rename needs a new name (letters, digits, - and _)\n\n${USAGE}` }
      }
      const held = (await read($, current)).drawing
      if (first === held.name) return { text: `It is already named "${first}".` }
      if ((await names($)).includes(first)) {
        return { text: `draw: "${first}" already exists. Pick another name, or /draw rm ${first} first.` }
      }
      const renamed = { ...held, name: first }
      await save($, renamed)
      await $.store.delete(keyOf(held.name))
      await open($, renamed)
      return { text: `Renamed "${held.name}" to "${first}".` }
    }
    if (verb === 'list') {
      const all = await names($)
      return { text: all.length === 0 ? 'No saved drawings yet.' : `Saved drawings: ${all.join(', ')}` }
    }
    if (verb === 'rm') {
      if (first === undefined || !NAME.test(first)) return { text: `draw: rm needs a drawing name\n\n${USAGE}` }
      await $.store.delete(keyOf(first))
      return { text: `Deleted "${first}".` }
    }
    if (verb === 'load') {
      if (first === undefined) return { text: `draw: load needs a path\n\n${USAGE}` }
      let parsed: Drawing | undefined
      try {
        parsed = parseDrawing(JSON.parse(await $.fs.read(first)))
      } catch {
        parsed = undefined
      }
      if (parsed === undefined) return { text: `draw: ${first} is not a readable drawing file` }
      await save($, parsed)
      return { text: await open($, parsed) }
    }
    if (verb === 'export' || verb === 'save') {
      if (first === undefined) return { text: `draw: ${verb} needs a path\n\n${USAGE}` }
      const drawing = await resolve($, second)
      if (typeof drawing === 'string') return { text: `draw: ${drawing}` }
      const body = verb === 'save' ? JSON.stringify(drawing, null, 2) : toText(drawing)
      await $.fs.write(first, `${body}\n`)
      return { text: `Wrote "${drawing.name}" to ${first} as ${verb === 'save' ? 'an editable drawing' : 'text'}.` }
    }
    if (verb === 'show' || verb === 'copy' || verb === 'insert') {
      const drawing = await resolve($, first)
      if (typeof drawing === 'string') return { text: `draw: ${drawing}` }
      if (drawing.shapes.length === 0) return { text: `"${drawing.name}" is empty.` }
      if (verb === 'show') return { text: `${drawing.name}\n\n${fenced(drawing)}` }
      if (verb === 'insert') {
        await insert($, drawing)
        return { text: `Put "${drawing.name}" in the prompt.` }
      }
      const copied = await $.ui.copy({ text: toText(drawing) })
      return { text: copied.isCopied ? `Copied "${drawing.name}".` : `Could not copy "${drawing.name}" here.` }
    }
    if (first === undefined && NAME.test(verb)) return { text: await open($, await load($, verb)) }

    return { text: `draw: unknown subcommand "${verb}"\n\n${USAGE}` }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const held = await read($, current)
    const props: EditorProps = {
      ...held.drawing,
      rev: held.rev,
      clears: clearsOf(held),
      cleared: clearedOf(held),
    }
    if (e.surface === 'terminal' || e.surface === 'desktop') {
      const { Client } = $.ui.resolve(e)

      return (
        <Client
          key={EDITOR}
          module="./editor.tsx"
          props={props}
          width={Math.max(20, e.props.bodyColumns)}
          height={Math.max(MIN_ROWS, e.props.scroll.bodyRows)}
        />
      )
    }
    // A surface with no interactive region shows the drawing as it stands.
    const { Box, Text } = $.ui.resolve(e)

    return (
      <Box flexDirection="column">
        <Text dimColor>{`${held.drawing.name} (read-only on this surface)`}</Text>
        {toText(held.drawing)
          .split('\n')
          .map(row => (
            <Text>{row === '' ? ' ' : row}</Text>
          ))}
      </Box>
    )
  })

  // The editor posts the drawing as it stands. It is code's word, so it is
  // parsed like any outside data, and only the open drawing is accepted.
  on('ui.message', async ($, e, next) => {
    if (e.element !== EDITOR) return next(e)
    const posted = parseDrawing(e.data)
    const action = typeof e.data === 'object' && e.data !== null ? (e.data as { action?: unknown }).action : undefined
    const held = await read($, current)
    if (posted === undefined || posted.name !== held.drawing.name) return {}
    await save($, posted)
    await update($, current, now => ({ ...now, drawing: posted, cleared: [] }))
    if (action === 'copy') {
      const copied = await $.ui.copy({ text: toText(posted), surface: e.surface })
      $.ui.toast(copied.isCopied ? `Copied "${posted.name}"` : 'Could not copy here')
    }
    if (action === 'insert') {
      await insert($, posted)
      $.ui.toast(`Put "${posted.name}" in the prompt`)
    }
    if (action === 'close') await $.ui.close({ id: PANE })

    return {}
  })

  on('ui.render', { component: 'CommandOutput', props: { command: COMMAND } }, ($, e, next) =>
    (e.props.isErrored ? undefined : drawBlocks($, e, e.props.text)) ?? next(e),
  )

  on('ui.render', { component: 'AssistantMessage' }, ($, e, next) =>
    drawBlocks($, e, e.props.text) ?? next(e),
  )
}
