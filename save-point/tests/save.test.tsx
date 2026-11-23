import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { EMPTY, backupOf, confined, resolve, shownOf, unpacked } from '../hooks/core'
import type { SavePoint, SavedFile, Saves } from '../types'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const CWD = '/fixture/project'
const size = (text: string) => new TextEncoder().encode(text).length

// Stands in for the engine: a project at CWD whose files are kept in memory,
// and tools that change them. An Edit of a file named `refused` is denied.
function world(on: On, files: Record<string, string> = {}, stored?: Saves) {
  const seen = {
    files: Object.fromEntries(Object.entries(files).map(([name, text]) => [`${CWD}/${name}`, text])),
    // Files whose size on disk is not their text's: not text.
    binary: [] as string[],
    toasts: [] as string[],
    commands: [] as string[],
    opened: [] as unknown[],
    // The bar another plugin draws above the prompt beneath this one.
    beneath: '',
    // Symbolic links: a path under the first lands under the second.
    links: [] as (readonly [string, string])[],
    // Links that are there and lead nowhere: they do not stat, and a
    // listing of their folder names them.
    dangling: [] as string[],
    // The file system answers no stat, or no listing.
    isBlind: false,
    isUnlistable: false,
    // Where the session runs now: a shell `cd` moves it, the project stays.
    cwd: CWD,
    // Makes the next prompt one a hook beneath drops.
    drop: undefined as string | undefined,
  }
  // Where a path lands: its spelling worked out, then its links followed.
  const at = (path: string) => {
    let real = resolve(path, CWD)

    for (const [link, target] of seen.links) {
      if (real === link || real.startsWith(`${link}/`)) real = target + real.slice(link.length)
    }

    return real
  }

  // What an earlier session left in the store, when the test names it.
  mock.store(on, stored === undefined ? {} : { [`saves:${CWD}`]: stored })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  // As Claude Code does: /undo is its own name for /rewind, so a plugin may not take it.
  on('command.register', ($, e) => {
    if (e.name === 'undo') throw new Error('"/undo" refused: it is the built-in /rewind')
    seen.commands.push(e.name)
    return { value: { command: e.name } }
  })
  on('session.cwd', () => ({ value: seen.cwd }))
  on('session.root', () => ({ value: CWD }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('fs.exists', ($, e) => {
    const real = at(e.path)
    const isDir = real === CWD || Object.keys(seen.files).some(file => file.startsWith(`${real}/`))

    return { value: real in seen.files || isDir }
  })
  on('fs.stat', ($, e) => {
    if (seen.isBlind) throw new Error('EACCES')

    const real = at(e.path)
    const text = seen.files[real]
    const isDir = Object.keys(seen.files).some(file => file.startsWith(`${real}/`)) || real === CWD

    if (text === undefined && !isDir) throw new Error('ENOENT')

    const extra = seen.binary.includes(real) ? 7 : 0

    return {
      value: {
        kind: text === undefined ? ('dir' as const) : ('file' as const),
        size: text === undefined ? 0 : size(text) + extra,
        mtimeMs: 0,
        isLink: false,
        ...(e.resolve ? { realPath: real } : {}),
      },
    }
  })
  on('fs.list', ($, e) => {
    if (seen.isUnlistable) throw new Error('EACCES')

    const folder = `${at(e.path)}/`
    const names = [...Object.keys(seen.files), ...seen.dangling]
      .filter(file => file.startsWith(folder))
      .map(file => file.slice(folder.length).split('/')[0] ?? '')

    return {
      value: [...new Set(names)].map(name => ({
        name,
        kind: 'other' as const,
        size: 0,
        mtimeMs: 0,
        isLink: seen.dangling.includes(`${folder}${name}`),
      })),
    }
  })
  on('fs.read', ($, e) => {
    const text = seen.files[at(e.path)]

    if (text === undefined) throw new Error('ENOENT')

    return { value: text }
  })
  on('fs.write', ($, e) => {
    seen.files[at(e.path)] = e.text

    return { value: undefined }
  })
  on('tool.call', ($, e) => {
    if (e.tool !== 'Edit' && e.tool !== 'Write') return { result: 'ran' }

    // The tools' arguments, read as the test wrote them.
    const given = e as unknown as Record<string, string>
    // A relative path is read from where the session runs now.
    const path = at(resolve(given.file_path ?? '', seen.cwd))

    if (path.includes('refused')) return { deny: 'not allowed' }

    seen.files[path] =
      e.tool === 'Write'
        ? (given.content ?? '')
        : (seen.files[path] ?? '').replace(given.old_string ?? '', given.new_string ?? '')

    return { result: 'ran' }
  })
  on('prompt.submit', ($, e) =>
    seen.drop === undefined ? { text: e.text } : { drop: seen.drop },
  )
  on('ui.toast', ($, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.open', ($, e) => {
    seen.opened.push(e)

    return { value: { isPlaced: true as const } }
  })
  // What is drawn above the prompt beneath this plugin: another plugin's bar
  // when the test names one, and otherwise nothing, as the engine draws.
  on('ui.render', ($, e) => {
    const { Box, Text } = $.ui.resolve(e)

    return <Box>{seen.beneath !== '' && <Text>{seen.beneath}</Text>}</Box>
  })

  return seen
}

// A message sent, which starts no save point by itself.
const send = ($: Engine, text: string) =>
  $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
// A turn of the main conversation begins.
const begin = ($: Engine, text: string) => $.turn.start({ text, turnId: `turn-${text}` })
const edit = ($: Engine, file: string, from: string, to: string) =>
  $.tool.call({ tool: 'Edit', file_path: file, old_string: from, new_string: to })
const write = ($: Engine, file: string, content: string) =>
  $.tool.call({ tool: 'Write', file_path: file, content })
const run = ($: Engine, command: string, args = '', kind: 'composer' | 'plugin' = 'composer') =>
  $.command.run({
    command,
    args,
    origin: kind === 'composer' ? { kind } : { kind, name: 'other' },
    presentation: { isFullscreen: true, columns: 120 },
  })

const BAND = {
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 80,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const PANE = {
  component: 'Pane',
  requestId: 'save-point',
  props: {
    id: 'save-point',
    title: 'History',
    isFocused: false,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const

for (const surface of ['terminal', 'desktop'] as const) {
  test(`a file is copied before its first change, and Undo puts it back (${surface})`, async ($, on) => {
    const seen = world(on, { 'pricing.html': '<b>$29</b>' })
    const ui = await $.ui.mount({ plugin: 'save-point', surface, ...BAND })
    const has = async (text: string | RegExp) => (await ui.find({ type: 'Text', text })) !== undefined

    expect(await ui.find({ key: 'undo' })).toBeUndefined()

    await begin($, 'Raise the price to $39')
    await edit($, 'pricing.html', '$29', '$35')
    await edit($, `${CWD}/pricing.html`, '$35', '$39')
    await write($, 'notes/new.md', 'Raised.')

    expect(seen.files[`${CWD}/pricing.html`]).toBe('<b>$39</b>')
    // The copy is of the file before the first change, not the second.
    expect(unpacked(seen.files[backupOf(CWD, 1, 1)] ?? '')).toBe('<b>$29</b>')
    expect(seen.files[`${CWD}/.claude/save-points/.gitignore`]).toBe('*\n')
    expect(await has('Save point 1')).toBe(true)
    expect(await has('Raise the price to $39 · pricing.html, notes/new.md')).toBe(true)

    await ui.press({ key: 'undo' })

    expect(seen.files[`${CWD}/pricing.html`]).toBe('<b>$29</b>')
    // A file that was new is left where it is, and a toast says so.
    expect(seen.files[`${CWD}/notes/new.md`]).toBe('Raised.')
    expect(seen.toasts).toEqual(['Save Point left new files in place: notes/new.md'])
    expect(await has('✓ Put it back')).toBe(true)
    expect(await has('pricing.html')).toBe(true)
    expect(await ui.find({ key: 'undo' })).toBeUndefined()

    await ui.press({ key: 'history' })

    expect(seen.opened).toEqual([{ id: 'save-point', title: 'History' }])
    expect((await run($, 'savepoints', 'undo')).text).toBe('Nothing to undo.')
    await ui.unmount()
  })
}

test('the history lists the save points newest first, and rewinds to one', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one', 'b.txt': 'uno' })
  const ui = await $.ui.mount({ plugin: 'save-point', surface: 'desktop', ...PANE })

  expect(await ui.find({ type: 'Text', text: /No save points yet/ })).toBeDefined()

  await begin($, 'first')
  await edit($, 'a.txt', 'one', 'two')
  await begin($, 'second')
  await edit($, 'a.txt', 'two', 'three')
  await edit($, 'b.txt', 'uno', 'dos')
  await begin($, 'third')
  await write($, 'a.txt', 'four')

  const titles = (await ui.findAll({ type: 'Text', text: /^Save point \d/ })).map(one => one.text)

  expect(titles).toEqual(['Save point 3: third', 'Save point 2: second', 'Save point 1: first'])

  await ui.press({ key: 'rewind-2' })

  // Each file reads as it did when the second message was sent.
  expect(seen.files[`${CWD}/a.txt`]).toBe('two')
  expect(seen.files[`${CWD}/b.txt`]).toBe('uno')
  expect(await ui.find({ key: 'rewind-3' })).toBeUndefined()
  expect(await ui.find({ key: 'rewind-2' })).toBeUndefined()
  expect(await ui.find({ key: 'rewind-1' })).toBeDefined()

  const listed = (await run($, 'savepoints')).text ?? ''

  expect(listed.indexOf('Save point 3: third (put back)')).toBe(0)
  expect(listed).toContain('Save point 1: first\n  a.txt')

  const undone = await run($, 'savepoints', 'undo')

  expect(undone.text).toBe('Put it back: a.txt.')
  expect(undone.context?.[0]).toContain('Read a file again')
  expect(seen.files[`${CWD}/a.txt`]).toBe('one')
  await ui.unmount()
})

test('only the last twenty save points are kept', async ($, on) => {
  const seen = world(on, { 'a.txt': '0' })

  for (let n = 1; n <= 21; n += 1) {
    await begin($, `message ${n}`)
    await write($, 'a.txt', String(n))
  }

  const listed = (await run($, 'savepoints')).text ?? ''

  expect(listed.match(/^Save point /gm)?.length).toBe(20)
  expect(listed).toContain('Save point 21: message 21')
  expect(listed).toContain('Save point 2: message 2')
  expect(listed).not.toContain('Save point 1: message 1')
  // The twenty-first point took the first one's folder.
  expect(backupOf(CWD, 21, 1)).toBe(backupOf(CWD, 1, 1))
  expect(unpacked(seen.files[backupOf(CWD, 21, 1)] ?? '')).toBe('20')
})

test('a change that did not happen starts no save point', async ($, on) => {
  const seen = world(on, { 'refused.txt': 'kept', 'a.txt': 'one' })

  await begin($, 'try it')
  await edit($, 'refused.txt', 'kept', 'gone')

  expect((await run($, 'savepoints')).text).toContain('No save points yet.')

  // The id the refused change took is free again.
  await edit($, 'a.txt', 'one', 'two')

  expect((await run($, 'savepoints')).text).toContain('Save point 1: try it\n  a.txt')
  expect(seen.files[`${CWD}/refused.txt`]).toBe('kept')
})

test('a file that is not text is changed without a copy, and a toast says so', async ($, on) => {
  const seen = world(on, { 'logo.png': 'bytes' })

  seen.binary.push(`${CWD}/logo.png`)
  await begin($, 'replace the logo')
  await write($, 'logo.png', 'new')

  expect(seen.files[`${CWD}/logo.png`]).toBe('new')
  expect(seen.toasts.length).toBe(1)
  expect(seen.toasts[0]).toContain('could not copy logo.png')
  expect((await run($, 'savepoints')).text).toContain('No save points yet.')
})

test('a change that was refused leaves no copy of the file behind', async ($, on) => {
  const seen = world(on, { 'refused.env': 'KEY=secret' })

  await begin($, 'try it')
  await edit($, 'refused.env', 'secret', 'changed')

  const copies = Object.entries(seen.files).filter(([name]) => name.includes('save-points'))

  expect(copies.some(([, text]) => text.includes('secret'))).toBe(false)
})

test('a copy changed since it was made is not put back', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one' })

  await begin($, 'change it')
  await edit($, 'a.txt', 'one', 'two')
  seen.files[backupOf(CWD, 1, 1)] = JSON.stringify({ path: `${CWD}/a.txt`, text: 'planted' })

  expect((await run($, 'savepoints', 'undo')).text).toBe('Could not put back: a.txt.')
  expect(seen.files[`${CWD}/a.txt`]).toBe('two')
})

test('a file that has become a link elsewhere is not written through', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one' })

  seen.files['/elsewhere/rc'] = 'theirs'
  await begin($, 'change it')
  await edit($, 'a.txt', 'one', 'two')
  seen.links.push([`${CWD}/a.txt`, '/elsewhere/rc'])

  expect((await run($, 'savepoints', 'undo')).text).toContain('Could not put back: a.txt.')
  expect(seen.files['/elsewhere/rc']).toBe('theirs')
})

test('a file that has become a link to nowhere is not written through', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one', 'b.txt': 'uno' })

  await begin($, 'change it')
  await edit($, 'a.txt', 'one', 'two')
  delete seen.files[`${CWD}/a.txt`]
  seen.dangling.push(`${CWD}/a.txt`, `${CWD}/new.txt`)

  expect((await run($, 'savepoints', 'undo')).text).toContain('Could not put back: a.txt.')
  expect(seen.files[`${CWD}/a.txt`]).toBeUndefined()

  // Nor is a new file written through one given a save point.
  await begin($, 'again')
  await write($, 'new.txt', 'x')

  expect((await run($, 'savepoints')).text).not.toContain('new.txt')
})

test('the own folder is guarded when the file system answers nothing', async ($, on) => {
  const seen = world(on)

  seen.isBlind = true
  await begin($, 'poke')

  expect((await write($, '.claude/save-points/01/1.json', 'x')).deny).toContain(
    'Save Point keeps its copies there',
  )
  expect((await write($, 'src/a.txt', 'x')).deny).toBeUndefined()
})

test('a file is not put back when its folder cannot be read to rule a link out', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one', 'b.txt': 'uno' })

  await begin($, 'change it')
  await edit($, 'a.txt', 'one', 'two')
  delete seen.files[`${CWD}/a.txt`]
  seen.isUnlistable = true

  expect((await run($, 'savepoints', 'undo')).text).toContain('Could not put back: a.txt.')
  expect(seen.files[`${CWD}/a.txt`]).toBeUndefined()
})

test('the own folder is told apart from no other spelling of its name', async ($, on) => {
  world(on)
  await begin($, 'poke')

  expect((await write($, '.Claude/Save-Points/01/1.json', 'x')).deny).toContain(
    'Save Point keeps its copies there',
  )
})

test('the agent may not write into the save points own folder', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one' })

  seen.links.push([`${CWD}/alias`, `${CWD}/.claude/save-points`])
  await begin($, 'poke')
  await edit($, 'a.txt', 'one', 'two')

  const direct = await write($, '.claude/save-points/01/1.json', 'x')
  const linked = await write($, 'alias/01/1.json', 'x')

  expect(direct.deny).toContain('Save Point keeps its copies there')
  expect(linked.deny).toContain('Save Point keeps its copies there')
  expect(seen.files[`${CWD}/.claude/save-points/01/1.json`]).not.toBe('x')
  expect((await run($, 'savepoints')).text).toBe('Save point 1: poke\n  a.txt')
})

test('a file is covered where its path lands, and not when that is outside the project', async ($, on) => {
  const seen = world(on, { 'docs/a.txt': 'one' })

  seen.files['/elsewhere/rc'] = 'old'
  seen.links.push([`${CWD}/link`, `${CWD}/docs`], [`${CWD}/out`, '/elsewhere'])
  await begin($, 'through links')
  await edit($, 'link/a.txt', 'one', 'two')
  await edit($, 'docs/a.txt', 'two', 'three')
  await write($, 'out/rc', 'new')
  await write($, '/elsewhere/rc', 'newer')

  // Each file once, under its real name, copied before its first change. A
  // file outside the project gets no copy: its text is not brought into it.
  expect((await run($, 'savepoints')).text).toBe('Save point 1: through links\n  docs/a.txt')
  expect(Object.values(seen.files).some(text => text.includes('old'))).toBe(false)
  expect(seen.toasts).toEqual([
    'Save Point does not copy /elsewhere/rc: it is outside the project. Undo will not put it back.',
  ])

  await run($, 'savepoints', 'undo')

  expect(seen.files[`${CWD}/docs/a.txt`]).toBe('one')
  expect(seen.files['/elsewhere/rc']).toBe('newer')
})

test('a path whose place cannot be told is changed without a copy', async ($, on) => {
  world(on)
  await begin($, 'home')
  await write($, '~/notes.txt', 'x')

  expect((await run($, 'savepoints')).text).toContain('No save points yet.')
})

test('/savepoints hide and show the bar, and only the person can undo', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one' })
  const ui = await $.ui.mount({ plugin: 'save-point', surface: 'terminal', ...BAND })

  await begin($, 'change it')
  await edit($, 'a.txt', 'one', 'two')

  expect(await ui.find({ key: 'undo' })).toBeDefined()
  expect((await run($, 'savepoints', 'hide')).text).toBe('Save Point bar hidden.')
  expect(await ui.find({ key: 'undo' })).toBeUndefined()
  expect((await run($, 'savepoints', 'show')).text).toBe('Save Point bar shown.')
  expect(await ui.find({ key: 'undo' })).toBeDefined()
  expect((await run($, 'savepoints', 'what')).text).toContain('/savepoints hide')

  expect((await run($, 'savepoints', 'undo', 'plugin')).text).toBe('Only the person can undo.')
  expect(seen.files[`${CWD}/a.txt`]).toBe('two')
  await ui.unmount()
})

// S1
test('no copy is written through a link put in the copies folder', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one', 'b.txt': 'uno' })

  seen.files['/elsewhere/victim'] = 'theirs'
  seen.links.push([backupOf(CWD, 1, 1), '/elsewhere/victim'])
  await begin($, 'first')
  await edit($, 'a.txt', 'one', 'two')

  expect(seen.files['/elsewhere/victim']).toBe('theirs')
  expect(seen.toasts.at(-1)).toContain('could not copy a.txt')
  expect((await run($, 'savepoints')).text).toContain('No save points yet.')
})

// S1
test('a dropped copy is not blanked through a link put in its place', async ($, on) => {
  const seen = world(on, { 'a.txt': '0' })

  seen.files['/elsewhere/victim'] = 'theirs'

  for (let n = 1; n <= 20; n += 1) {
    await begin($, `message ${n}`)
    await write($, 'a.txt', String(n))
  }

  // The first point's copy becomes a link, then the point falls off the list.
  delete seen.files[backupOf(CWD, 1, 1)]
  seen.links.push([backupOf(CWD, 1, 1), '/elsewhere/victim'])
  await begin($, 'message 21')
  await write($, 'a.txt', '21')

  expect(seen.files['/elsewhere/victim']).toBe('theirs')
})

// S2
test('the copies stay in the project when the session moves elsewhere', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one' })

  seen.files['/elsewhere/x.txt'] = 'x'
  seen.cwd = '/elsewhere'
  await begin($, 'moved')
  await edit($, `${CWD}/a.txt`, 'one', 'two')
  await edit($, 'x.txt', 'x', 'y')

  const copies = Object.keys(seen.files).filter(name => name.includes('save-points'))

  expect(copies.every(name => name.startsWith(`${CWD}/.claude/save-points/`))).toBe(true)
  // The file that hides the folder and the one copy: none of the file outside.
  expect(copies.length).toBe(2)
  expect((await write($, `${CWD}/.claude/save-points/01/1.json`, 'x')).deny).toContain(
    'Save Point keeps its copies there',
  )
  expect((await run($, 'savepoints')).text).toBe('Save point 1: moved\n  a.txt')

  await run($, 'savepoints', 'undo')

  expect(seen.files[`${CWD}/a.txt`]).toBe('one')
  expect(seen.files['/elsewhere/x.txt']).toBe('y')
})

// S3
test('a file that could not be put back stays to be put back', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one', 'b.txt': 'uno' })
  const ui = await $.ui.mount({ plugin: 'save-point', surface: 'terminal', ...BAND })

  await begin($, 'first')
  await edit($, 'a.txt', 'one', 'two')
  await begin($, 'second')
  await edit($, 'a.txt', 'two', 'three')
  await edit($, 'b.txt', 'uno', 'dos')

  const copy = backupOf(CWD, 2, 2)
  const made = seen.files[copy] ?? ''

  seen.files[copy] = JSON.stringify({ path: `${CWD}/b.txt`, text: 'planted' })

  expect((await run($, 'savepoints')).text).toContain('Save point 2: second\n  a.txt, b.txt')
  expect((await run($, 'savepoints', 'undo')).text).toBe('Put it back: a.txt.\nCould not put back: b.txt.')
  expect(seen.files[`${CWD}/a.txt`]).toBe('two')
  expect(seen.files[`${CWD}/b.txt`]).toBe('dos')
  // The bar says both: what went back, and what is still owed.
  expect(await ui.find({ type: 'Text', text: '✓ Put it back' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✗ Could not put back' })).toBeDefined()
  expect((await ui.find({ key: 'undo' }))?.props.label).toBe('⏪ Try again')
  // The point stays open for the file still owed, and Undo tries it again.
  expect((await run($, 'savepoints')).text).toContain('Save point 2: second\n  b.txt')

  seen.files[copy] = made

  expect((await run($, 'savepoints', 'undo')).text).toBe('Put it back: b.txt.')
  expect(seen.files[`${CWD}/b.txt`]).toBe('uno')
  // The first point was not touched by either try.
  expect(seen.files[`${CWD}/a.txt`]).toBe('two')
  expect(await ui.find({ type: 'Text', text: '✓ Put it back' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '✗ Could not put back' })).toBeUndefined()
  await ui.unmount()
})

// S4
test('a save point starts with a turn, not with a message sent during one', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one', 'b.txt': 'uno' })

  await begin($, 'first')
  await edit($, 'a.txt', 'one', 'two')
  // Typed while the first turn runs, and one that a hook drops.
  await send($, 'second')
  seen.drop = 'blocked'
  await send($, 'never entered')
  await edit($, 'b.txt', 'uno', 'dos')

  expect((await run($, 'savepoints')).text).toBe('Save point 1: first\n  a.txt, b.txt')

  await begin($, 'second')
  await edit($, 'a.txt', 'two', 'three')
  await begin($, '')
  await edit($, 'b.txt', 'dos', 'tres')

  expect((await run($, 'savepoints')).text).toBe(
    [
      'Save point 3: Changes without a message\n  b.txt',
      'Save point 2: second\n  a.txt',
      'Save point 1: first\n  a.txt, b.txt',
    ].join('\n'),
  )
})

test('paths resolve by spelling on both kinds of file system', async () => {
  expect(resolve('src/../a.txt', CWD)).toBe('/fixture/project/a.txt')
  expect(resolve('/tmp/./x', CWD)).toBe('/tmp/x')
  expect(resolve('src\\a.txt', 'C:\\work\\app')).toBe('C:\\work\\app\\src\\a.txt')
  expect(resolve('D:/other/b.txt', 'C:\\work\\app')).toBe('D:\\other\\b.txt')
  expect(shownOf('/fixture/project/src/a.txt', CWD)).toBe('src/a.txt')
  expect(shownOf('/fixture/projects/a.txt', CWD)).toBe('/fixture/projects/a.txt')
  expect(backupOf(CWD, 7, 2)).toBe('/fixture/project/.claude/save-points/07/2.json')
})

test('the bar is drawn with the bar of the plugin beneath, not in its place', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one' })

  seen.beneath = '✓ DONE'

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ plugin: 'save-point', surface, ...BAND })
    const has = async (text: string | RegExp) => (await ui.find({ type: 'Text', text })) !== undefined

    await begin($, 'change it')
    await edit($, 'a.txt', 'one', 'two')

    expect(await has(/^Save point \d+$/)).toBe(true)
    expect(await ui.find({ key: 'undo' })).toBeDefined()
    expect(await has('✓ DONE')).toBe(true)

    await ui.press({ key: 'undo' })

    expect(await has('✓ Put it back')).toBe(true)
    expect(await has('✓ DONE')).toBe(true)
    await ui.unmount()
  }
})

// F1
test('a folder Git is not told to ignore is told before a copy joins it', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one', '.claude/save-points/.gitignore': '' })

  await begin($, 'first')
  await edit($, 'a.txt', 'one', 'two')

  expect(seen.files[`${CWD}/.claude/save-points/.gitignore`]).toBe('*\n')
  expect(unpacked(seen.files[backupOf(CWD, 1, 1)] ?? '')).toBe('one')
})

// F1
test('no copy is kept in a folder Git cannot be told to ignore', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one' })

  // The file that hides the folder is a link: Git reads no rules through one.
  seen.files['/elsewhere/rules'] = '*\n'
  seen.links.push([`${CWD}/.claude/save-points/.gitignore`, '/elsewhere/rules'])
  await begin($, 'first')
  await edit($, 'a.txt', 'one', 'two')

  expect(seen.files[`${CWD}/a.txt`]).toBe('two')
  expect(seen.files[backupOf(CWD, 1, 1)]).toBeUndefined()
  expect(seen.toasts.at(-1)).toContain('could not copy a.txt')
  expect((await run($, 'savepoints')).text).toContain('No save points yet.')
})

// F2
test('Try again goes back to the point the rewind was for, not the newest', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one' })
  const pane = await $.ui.mount({ plugin: 'save-point', surface: 'terminal', ...PANE })

  await begin($, 'first')
  await edit($, 'a.txt', 'one', 'two')
  await begin($, 'second')
  await edit($, 'a.txt', 'two', 'three')

  const copy = backupOf(CWD, 1, 1)
  const made = seen.files[copy] ?? ''

  seen.files[copy] = JSON.stringify({ path: `${CWD}/a.txt`, text: 'planted' })
  await pane.press({ key: 'rewind-1' })
  await pane.unmount()

  expect(seen.files[`${CWD}/a.txt`]).toBe('three')

  seen.files[copy] = made

  const ui = await $.ui.mount({ plugin: 'save-point', surface: 'terminal', ...BAND })

  expect((await ui.find({ key: 'undo' }))?.props.label).toBe('⏪ Try again')

  await ui.press({ key: 'undo' })

  // As it was when the first message was sent, which is what was asked for.
  expect(seen.files[`${CWD}/a.txt`]).toBe('one')
  expect(await ui.find({ type: 'Text', text: '✗ Could not put back' })).toBeUndefined()
  expect((await run($, 'savepoints', 'undo')).text).toBe('Nothing to undo.')
  await ui.unmount()
})

test('a rewind past where a file was created puts back its oldest copy', async ($, on) => {
  const seen = world(on, {})
  const ui = await $.ui.mount({ plugin: 'save-point', surface: 'terminal', ...PANE })

  await begin($, 'create it')
  await write($, 'a.txt', 'ten')
  await write($, 'b.txt', 'kept')
  await begin($, 'change it')
  await edit($, 'a.txt', 'ten', 'twenty')
  await begin($, 'change it again')
  await edit($, 'a.txt', 'twenty', 'thirty')

  expect((await run($, 'savepoints', 'undo')).text).toBe('Put it back: a.txt.')
  expect(seen.files[`${CWD}/a.txt`]).toBe('twenty')

  await ui.press({ key: 'rewind-1' })

  // The file stays, as it was first written: the oldest copy made of it.
  expect(seen.files[`${CWD}/a.txt`]).toBe('ten')
  // A new file with no later copy is left as it is.
  expect(seen.files[`${CWD}/b.txt`]).toBe('kept')
  expect(seen.toasts.at(-1)).toBe('Save Point left new files in place: a.txt, b.txt')
  expect(await ui.find({ key: 'rewind-2' })).toBeUndefined()
  expect((await run($, 'savepoints', 'undo')).text).toBe('Nothing to undo.')
  await ui.unmount()
})

test('each turn tells Git again to ignore the copies, once there are some', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one' })
  const rules = `${CWD}/.claude/save-points/.gitignore`

  await begin($, 'first')

  // No folder is made for a project that has no copy yet.
  expect(seen.files[rules]).toBeUndefined()

  await edit($, 'a.txt', 'one', 'two')
  seen.files[rules] = ''
  await begin($, 'second')

  expect(seen.files[rules]).toBe('*\n')
  expect(seen.toasts).toEqual([])

  // A link in its place cannot be written over, and the person is told.
  delete seen.files[rules]
  seen.files['/elsewhere/rules'] = ''
  seen.links.push([rules, '/elsewhere/rules'])
  await begin($, 'third')

  expect(seen.files['/elsewhere/rules']).toBe('')
  expect(seen.toasts).toEqual([
    'Save Point could not tell Git to ignore .claude/save-points: its copies may be picked up.',
  ])
})

const hashOf = async (text: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))]
    .map(byte => byte.toString(16).padStart(2, '0'))
    .join('')
const session = ($: Engine) => $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: true })

// H1, H2
test('a kept list puts back no file outside the project', async ($, on) => {
  const copies = [backupOf(CWD, 1, 1), backupOf(CWD, 1, 2)] as const
  const files: SavedFile[] = [
    { path: '/elsewhere/rc', shown: '/elsewhere/rc', backup: copies[0], hash: await hashOf('old') },
    { path: `${CWD}/a.txt`, shown: 'a.txt', backup: copies[1], hash: await hashOf('one') },
  ]
  const seen = world(on, { 'a.txt': 'two' }, {
    ...EMPTY,
    points: [{ id: 1, label: 'earlier', files, copies: 2, isUndone: false }],
    next: 2,
  })

  seen.files['/elsewhere/rc'] = 'new'
  seen.files[copies[0]] = JSON.stringify({ path: '/elsewhere/rc', text: 'old' })
  seen.files[copies[1]] = JSON.stringify({ path: `${CWD}/a.txt`, text: 'one' })
  await session($)

  expect((await run($, 'savepoints')).text).toBe('Save point 1: earlier\n  a.txt')
  expect((await run($, 'savepoints', 'undo')).text).toBe('Put it back: a.txt.')
  expect(seen.files[`${CWD}/a.txt`]).toBe('one')
  expect(seen.files['/elsewhere/rc']).toBe('new')
})

// H3
test('a kept list blanks no file that is not a copy', async ($, on) => {
  const points: SavePoint[] = []

  for (let id = 1; id <= 20; id += 1) {
    const file: SavedFile = {
      path: `${CWD}/a.txt`,
      shown: 'a.txt',
      // The oldest point names a file of the project as its copy.
      backup: id === 1 ? `${CWD}/b.txt` : backupOf(CWD, id, 1),
      hash: await hashOf(String(id)),
    }

    points.push({ id, label: `message ${id}`, files: [file], copies: 1, isUndone: false })
  }

  const seen = world(on, { 'a.txt': '20', 'b.txt': 'mine' }, { ...EMPTY, points, next: 21 })

  await session($)
  await begin($, 'message 21')
  await write($, 'a.txt', '21')

  expect(seen.files[`${CWD}/b.txt`]).toBe('mine')
})

test('a list is held to the project and to the copies folder', async () => {
  const file = (path: string, backup: string | null): SavedFile => ({
    path,
    shown: path,
    backup,
    hash: backup === null ? null : 'hash',
  })
  const point = (id: number, files: SavedFile[]): SavePoint => ({
    id,
    label: '',
    files,
    copies: files.length,
    isUndone: false,
  })
  const inside = file(`${CWD}/a.txt`, backupOf(CWD, 1, 1))
  const created = file(`${CWD}/new.txt`, null)
  const held = confined(
    {
      ...EMPTY,
      points: [
        point(1, [inside, created, file('/elsewhere/rc', backupOf(CWD, 1, 2))]),
        point(2, [file(`${CWD}/b.txt`, `${CWD}/c.txt`)]),
        point(3, [file(`${CWD}-other/a.txt`, backupOf(CWD, 3, 1))]),
      ],
      next: 4,
    },
    CWD,
  )

  // A point left with no file is not kept.
  expect(held.points.map(one => one.id)).toEqual([1])
  expect(held.points[0]?.files).toEqual([inside, created])
  // The names its copies were given are not given again.
  expect(held.points[0]?.copies).toBe(3)
  expect(held.next).toBe(4)
})

test('no /undo is registered, since Claude Code refuses it as the built-in /rewind', async ($, on) => {
  const seen = world(on, {})

  await session($)

  expect(seen.commands).toEqual(['savepoints'])
})
