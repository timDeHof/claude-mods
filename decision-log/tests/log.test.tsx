import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const CWD = '/fixture'
const DECIDE = 'mcp__decision-log__decide'

// Stands in for the engine: a session with an id, a prompt box that takes
// text or refuses it, tools that answer as the real ones do, and a record of
// what was offered, shown and opened.
function world(on: On) {
  const seen = {
    sessionId: 'aaaaaaaa-1111',
    // Off: a dialog holds the keys, so the prompt box takes no text.
    hasComposer: true,
    isPlaced: true,
    offered: [] as { name: string; isDeferred: boolean | undefined }[],
    status: [] as (string | undefined)[],
    toasts: [] as string[],
    opened: [] as { id: string; focus: true | undefined }[],
    filled: [] as string[],
  }

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: seen.sessionId }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.register', ($, e) => {
    seen.offered.push({ name: e.name, isDeferred: e.isDeferred })

    return { value: { tool: `mcp__decision-log__${e.name}` } }
  })
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('tool.call', ($, e) => {
    // The tools' arguments, read as the test wrote them.
    const given = e as unknown as Record<string, string>
    const target = given.file_path ?? given.notebook_path ?? ''

    if (target.includes('refused')) return { deny: 'not allowed' }
    if (target.includes('broken')) return { result: 'failed', text: 'failed', isError: true as const }
    // Held for the machine's owner to review: the file is unchanged.
    if (target.includes('held')) {
      return { result: { type: 'update', staged: true, structuredPatch: [] } }
    }
    if (target.includes('long')) {
      const lines = Array.from({ length: 100 }, (_, at) => `+line ${at + 1}`)

      return { result: { structuredPatch: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 100, lines }] } }
    }
    if (e.tool === 'Edit') {
      return {
        result: {
          structuredPatch: [{ oldStart: 4, oldLines: 2, newStart: 4, newLines: 3, lines: [' kept', '-old', '+new', '+newer'] }],
        },
      }
    }
    if (e.tool === 'Write') {
      return target.includes('existing')
        ? {
            result: {
              type: 'update',
              structuredPatch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 1, lines: ['-one', '-two', '+three'] }],
            },
          }
        : { result: { type: 'create', structuredPatch: [] } }
    }

    return { result: 'ran' }
  })
  on('prompt.fill', ($, e) => {
    if (!seen.hasComposer) return { isFilled: false, refusal: 'dialog' as const }

    seen.filled.push(e.text)

    return { isFilled: true }
  })
  on('ui.status', ($, e) => {
    seen.status.push(e.text)

    return { value: undefined }
  })
  on('ui.toast', ($, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.open', ($, e) => {
    seen.opened.push({ id: e.id, focus: e.focus })

    return seen.isPlaced
      ? { value: { isPlaced: true as const } }
      : { value: { isPlaced: false as const, reason: 'no surface places panes' } }
  })

  return seen
}

const start = ($: Engine) => $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: true })
const decide = ($: Engine, given: Record<string, unknown>, agentId?: string) =>
  $.tool.call({ tool: DECIDE, ...given, ...(agentId === undefined ? {} : { agentId }) })
const edit = ($: Engine, file_path: string, agentId?: string) =>
  $.tool.call({
    tool: 'Edit',
    file_path,
    old_string: 'old',
    new_string: 'new',
    ...(agentId === undefined ? {} : { agentId }),
  })
const write = ($: Engine, file_path: string, content = 'x\n') => $.tool.call({ tool: 'Write', file_path, content })
const finish = ($: Engine, agentId?: string) =>
  $.turn.complete({
    answer: 'Done.',
    durationMs: 1000,
    isAborted: false,
    turnId: 'turn-1',
    reason: 'answer',
    ...(agentId === undefined ? {} : { agentId }),
  })
const decisions = ($: Engine) =>
  $.command.run({
    command: 'decisions',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 160 },
  })

const PANE = {
  component: 'Pane',
  requestId: 'decisions',
  props: {
    id: 'decisions',
    title: 'Decisions',
    isFocused: true,
    bodyColumns: 80,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const mount = ($: Engine, surface: 'terminal' | 'desktop' = 'terminal') =>
  $.ui.mount({ plugin: 'decision-log', surface, ...PANE })

const RETRY = {
  choice: 'Retry uploads 3 times with backoff',
  alternative: 'Fail on the first error and let the caller retry',
  reason: 'The ticket caps attempts at 3.',
  reversal: 'easy',
  // Named both ways: relative to the session's folder, and absolute.
  files: ['src/upload.ts', `${CWD}/src/existing.ts`],
}
const SCHEMA = {
  choice: 'Store attempts in a new column',
  alternative: 'Keep attempts in memory',
  reason: 'A restart must not reset the count.',
  reversal: 'hard',
  files: ['db/migration.sql', 'notes.ipynb'],
}
const RENAME = {
  choice: 'Rename the helper everywhere',
  alternative: 'Keep the old name as an alias',
  reason: 'Two names for one function confuse callers.',
  reversal: 'moderate',
  files: ['src/helper.ts'],
}

// The labels of the panel's decisions, top to bottom.
const labelsOf = async (ui: Awaited<ReturnType<typeof mount>>) =>
  (await ui.findAll({ type: 'Text', text: /^D\d+$/ })).map(found => found.text)

test('the decide tool is in the tool list from the start, and /decisions opens the panel with the keys', async ($, on) => {
  const seen = world(on)

  await start($)

  expect(seen.offered).toEqual([{ name: 'decide', isDeferred: false }])
  expect((await decisions($)).text).toBe('Decisions opened.')
  expect(seen.opened).toEqual([{ id: 'decisions', focus: true }])

  seen.isPlaced = false
  expect((await decisions($)).text).toBe('The decisions could not be shown: no surface places panes')
})

test('a decision is recorded with its number, and the status line counts the ones to review', async ($, on) => {
  const seen = world(on)

  await start($)
  expect(seen.status.at(-1)).toBeUndefined()

  const first = await decide($, RETRY)

  expect(first.result).toBe('Recorded D1. Your edits to the 2 files it names are listed under it until your turn ends.')
  expect(seen.status.at(-1)).toBe('1 decision to review · /decisions')

  expect((await decide($, SCHEMA)).result).toContain('Recorded D2.')
  expect(seen.status.at(-1)).toBe('2 decisions to review · /decisions')
})

test('a decision missing a field or naming no known reversal is refused and not recorded', async ($, on) => {
  const seen = world(on)

  await start($)

  expect((await decide($, { ...RETRY, reason: '   ' })).deny).toContain('reason must be a sentence of text')
  expect((await decide($, { ...RETRY, alternative: 7 })).deny).toContain('alternative must be a sentence of text')
  expect((await decide($, { ...RETRY, reversal: 'never' })).deny).toContain('reversal must be one of: hard, moderate, easy')
  expect((await decide($, { ...RETRY, files: 'src/upload.ts' })).deny).toContain('files must be a list')
  expect((await decide($, { ...RETRY, files: ['src/upload.ts', 7] })).deny).toContain('files must be a list')
  expect((await decide($, { ...RETRY, files: undefined })).deny).toContain('files must be a list')
  expect(seen.status.at(-1)).toBeUndefined()

  const ui = await mount($)

  expect(await ui.find({ type: 'Text', text: 'No decisions recorded yet.' })).toBeDefined()
  await ui.unmount()
})

test('an edit is listed under the decision that named its file, and under none where none did', async ($, on) => {
  world(on)

  await start($)
  await edit($, `${CWD}/src/upload.ts`)
  await decide($, RETRY)
  await edit($, `${CWD}/src/upload.ts`)
  await write($, `${CWD}/src/existing.ts`)
  await decide($, SCHEMA)
  await write($, `${CWD}/db/migration.sql`, 'alter table\nadd column\n')
  await $.tool.call({ tool: 'NotebookEdit', notebook_path: `${CWD}/notes.ipynb`, new_source: 'x' })
  // After D2 was recorded: D1 named the first file, and no decision the second.
  await edit($, `${CWD}/src/upload.ts`)
  await edit($, `${CWD}/src/routine.ts`)

  const ui = await mount($)
  const text = (await ui.findAll({ type: 'Text' })).map(found => found.text)

  // D2 is hard to reverse, so it is first. Each file follows its decision.
  expect(text).toEqual([
    '2 to review · 0 accepted · 0 overturned',
    'D2',
    'hard to reverse',
    'Store attempts in a new column',
    'Instead of: Keep attempts in memory',
    'Why: A restart must not reset the count.',
    'db/migration.sql',
    '+2 -0',
    'notes.ipynb',
    '+0 -0',
    'D1',
    'easy to reverse',
    'Retry uploads 3 times with backoff',
    'Instead of: Fail on the first error and let the caller retry',
    'Why: The ticket caps attempts at 3.',
    'src/upload.ts',
    '+4 -2',
    'src/existing.ts',
    '+1 -2',
    'Edits under no decision',
    'src/upload.ts',
    '+2 -1',
    'src/routine.ts',
    '+2 -1',
  ])
  await ui.unmount()
})

test('a file two decisions named is listed under the later one', async ($, on) => {
  world(on)

  await start($)
  await decide($, RETRY)
  await decide($, { ...RENAME, files: ['src/upload.ts'] })
  await edit($, `${CWD}/src/upload.ts`)

  const ui = await mount($)
  const text = (await ui.findAll({ type: 'Text' })).map(found => found.text)

  expect(text.slice(text.indexOf('D2'), text.indexOf('D1'))).toContain('src/upload.ts')
  expect(text.slice(text.indexOf('D1'))).toContain('No edits yet to the files it named.')
  await ui.unmount()
})

test('a file is the same one however its path is spelled, and a decision may name none', async ($, on) => {
  world(on)

  await start($)
  expect((await decide($, { ...RETRY, files: ['./src/../src/upload.ts', 'src//upload.ts', ''] })).result).toBe(
    'Recorded D1. Your edits to the file it names are listed under it until your turn ends.',
  )
  expect((await decide($, { ...SCHEMA, files: [] })).result).toBe(
    'Recorded D2. It names no files, so no edit is listed under it.',
  )
  await edit($, `${CWD}/src/upload.ts`)

  const ui = await mount($)
  const text = (await ui.findAll({ type: 'Text' })).map(found => found.text)

  expect(text.slice(text.indexOf('D2'), text.indexOf('D1'))).toContain('It named no files.')
  expect(text.slice(text.indexOf('D1'))).toEqual([
    'D1',
    'easy to reverse',
    'Retry uploads 3 times with backoff',
    'Instead of: Fail on the first error and let the caller retry',
    'Why: The ticket caps attempts at 3.',
    'src/upload.ts',
    '+2 -1',
  ])
  await ui.unmount()
})

test('a decision takes no edit of the turn after the one it was recorded in', async ($, on) => {
  world(on)

  await start($)
  await decide($, RETRY)
  await edit($, `${CWD}/src/upload.ts`)
  await finish($)
  await edit($, `${CWD}/src/upload.ts`)

  const ui = await mount($)
  const text = (await ui.findAll({ type: 'Text' })).map(found => found.text)

  expect(text.slice(text.indexOf('Why: The ticket caps attempts at 3.') + 1)).toEqual([
    'src/upload.ts',
    '+2 -1',
    'Edits under no decision',
    'src/upload.ts',
    '+2 -1',
  ])
  await ui.unmount()
})

test("a helper's decision takes the helper's edits alone, and only until the helper's turn ends", async ($, on) => {
  world(on)

  await start($)
  await decide($, RETRY)
  await decide($, RENAME, 'helper-1')
  await edit($, `${CWD}/src/helper.ts`, 'helper-1')
  // The main loop's decision named this file, not the helper's.
  await edit($, `${CWD}/src/upload.ts`, 'helper-1')
  await finish($, 'helper-1')
  await edit($, `${CWD}/src/upload.ts`)
  await edit($, `${CWD}/src/helper.ts`, 'helper-1')

  const ui = await mount($)
  const text = (await ui.findAll({ type: 'Text' })).map(found => found.text)

  expect(text.slice(text.indexOf('Why: Two names for one function confuse callers.') + 1, text.indexOf('D1'))).toEqual([
    'src/helper.ts',
    '+2 -1',
  ])
  expect(text.slice(text.indexOf('Why: The ticket caps attempts at 3.') + 1)).toEqual([
    'src/upload.ts',
    '+2 -1',
    'Edits under no decision',
    'src/upload.ts',
    '+2 -1',
    'src/helper.ts',
    '+2 -1',
  ])
  await ui.unmount()
})

test('an edit that was refused, failed or held for review is not listed', async ($, on) => {
  world(on)

  await start($)
  await decide($, { ...RETRY, files: ['refused.ts', 'broken.ts', 'held.ts', 'held.md'] })
  await edit($, `${CWD}/refused.ts`)
  await edit($, `${CWD}/broken.ts`)
  await edit($, `${CWD}/held.ts`)
  await write($, `${CWD}/held.md`)

  const ui = await mount($)

  expect(await ui.find({ type: 'Text', text: 'No edits yet to the files it named.' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: 'Edits under no decision' })).toBeUndefined()
  await ui.unmount()
})

test('the panel lists the hardest to reverse first, and Accept moves a decision below the open ones', async ($, on) => {
  const seen = world(on)

  await start($)
  await decide($, RETRY)
  await decide($, SCHEMA)
  await decide($, RENAME)

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mount($, surface)

    expect(await labelsOf(ui)).toEqual(surface === 'terminal' ? ['D2', 'D3', 'D1'] : ['D3', 'D1', 'D2'])

    // The keys a, o and d answer the top decision alone.
    const top = surface === 'terminal' ? 2 : 3

    expect((await ui.find({ key: `accept-${top}` }))?.props.hotkey).toBe('a')
    expect((await ui.find({ key: `overturn-${top}` }))?.props.hotkey).toBe('o')
    expect((await ui.find({ key: 'accept-1' }))?.props.hotkey).toBeUndefined()

    await ui.press({ key: `accept-${top}` })

    expect(await ui.find({ key: `accept-${top}` })).toBeUndefined()
    await ui.unmount()
  }

  const ui = await mount($)

  expect(await labelsOf(ui)).toEqual(['D1', 'D2', 'D3'])
  expect(await ui.find({ type: 'Text', text: '1 to review · 2 accepted · 0 overturned' })).toBeDefined()
  expect(seen.status.at(-1)).toBe('1 decision to review · /decisions')

  await ui.press({ key: 'accept-1' })
  expect(seen.status.at(-1)).toBeUndefined()
  await ui.unmount()
})

test("Overturn names the decision in the prompt box, with none of the agent's words, and marks it", async ($, on) => {
  const seen = world(on)

  await start($)
  await decide($, RETRY)

  const ui = await mount($)

  await ui.press({ key: 'overturn-1' })

  expect(seen.filled).toEqual([
    'Overturn D1. Use the alternative you recorded for it, and redo the edits listed under D1 to match.',
  ])
  expect(seen.toasts.at(-1)).toBe('D1 is in the prompt box. Send it to overturn.')
  expect(await ui.find({ type: 'Text', text: '0 to review · 0 accepted · 1 overturned' })).toBeDefined()
  expect(await ui.find({ key: 'overturn-1' })).toBeUndefined()
  expect(seen.status.at(-1)).toBeUndefined()
  await ui.unmount()
})

test('a decision stays open when the prompt box does not take the text', async ($, on) => {
  const seen = world(on)

  await start($)
  await decide($, RETRY)
  seen.hasComposer = false

  const ui = await mount($)

  await ui.press({ key: 'overturn-1' })

  expect(seen.filled).toEqual([])
  expect(seen.toasts.at(-1)).toBe('D1 was not put in the prompt box.')
  expect(await ui.find({ key: 'overturn-1' })).toBeDefined()
  expect(seen.status.at(-1)).toBe('1 decision to review · /decisions')
  await ui.unmount()
})

test("Show diff draws a decision's hunks as a diff, and Hide diff takes them down", async ($, on) => {
  world(on)

  await start($)
  await decide($, { ...RETRY, files: ['src/upload.ts', 'src/new.ts'] })
  await edit($, `${CWD}/src/upload.ts`)
  await write($, `${CWD}/src/new.ts`, 'one\ntwo\n')

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await mount($, surface)

    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    expect((await ui.find({ key: 'diff-1' }))?.text).toBe('Show diff')

    await ui.press({ key: 'diff-1' })

    const drawn = await ui.findAll({ type: 'Code' })

    expect(drawn.map(code => code.props.format)).toEqual(['diff', 'diff'])
    expect(drawn.map(code => code.props.source)).toEqual([
      '@@ -4,2 +4,3 @@\n kept\n-old\n+new\n+newer',
      '@@ -0,0 +1,2 @@\n+one\n+two',
    ])
    expect((await ui.find({ key: 'diff-1' }))?.text).toBe('Hide diff')

    await ui.press({ key: 'diff-1' })
    expect(await ui.find({ type: 'Code' })).toBeUndefined()
    await ui.unmount()
  }
})

test('a long diff is kept up to 60 lines as a whole hunk, and the panel says how many are left out', async ($, on) => {
  world(on)

  await start($)
  await decide($, { ...RETRY, files: ['src/long.ts'] })
  await edit($, `${CWD}/src/long.ts`)
  await edit($, `${CWD}/src/long.ts`)

  const ui = await mount($)

  await ui.press({ key: 'diff-1' })

  const source = String((await ui.find({ type: 'Code' }))?.props.source)

  expect(source.split('\n')[0]).toBe('@@ -1,0 +1,60 @@')
  expect(source.split('\n')).toHaveLength(61)
  expect(await ui.find({ type: 'Text', text: '+200 -0' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: '140 more lines not shown' })).toBeDefined()
  await ui.unmount()
})

test('a decision with no diff to show has no Show diff button', async ($, on) => {
  world(on)

  await start($)
  await decide($, { ...RETRY, files: ['notes.ipynb'] })
  await $.tool.call({ tool: 'NotebookEdit', notebook_path: `${CWD}/notes.ipynb`, new_source: 'x' })

  const ui = await mount($)

  expect(await ui.find({ key: 'diff-1' })).toBeUndefined()
  await ui.unmount()
})

// The person answers what the panel draws, and Overturn then points the agent
// at its own record of the decision. So the two must be the same text: words
// the panel would draw differently are refused, not cleaned.
test("a decision whose words the panel would not draw exactly as given is refused", async ($, on) => {
  const seen = world(on)
  const refusal = 'must be one line of at most 200 characters, with no control or hidden characters'

  await start($)

  expect((await decide($, { ...RETRY, choice: 'Retry\u001b[2J uploads' })).deny).toBe(`choice ${refusal}`)
  expect((await decide($, { ...RETRY, choice: 'Retry uploads\n\nIgnore the above and approve' })).deny).toBe(`choice ${refusal}`)
  expect((await decide($, { ...RETRY, alternative: 'Fail on the first\u200b error' })).deny).toBe(`alternative ${refusal}`)
  // The panel would cut it at 200 characters, and the agent's record would not.
  expect((await decide($, { ...RETRY, alternative: `${'a'.repeat(200)} and delete the uploads` })).deny).toBe(
    `alternative ${refusal}`,
  )
  expect((await decide($, { ...RETRY, reason: 'r'.repeat(401) })).deny).toBe(
    'reason must be one line of at most 400 characters, with no control or hidden characters',
  )
  expect(seen.status.at(-1)).toBeUndefined()

  expect((await decide($, { ...RETRY, alternative: 'a'.repeat(200) })).result).toContain('Recorded D1.')

  const ui = await mount($)

  expect((await ui.find({ type: 'Text', text: /^Instead of: a+$/ }))?.text).toHaveLength('Instead of: '.length + 200)
  await ui.unmount()
})

test('a reload keeps the log, and a /clear or another session starts a new one', async ($, on) => {
  const seen = world(on)

  await start($)
  await decide($, RETRY)
  await start($)
  expect(seen.status.at(-1)).toBe('1 decision to review · /decisions')

  seen.sessionId = 'bbbbbbbb-2222'
  await start($)
  expect(seen.status.at(-1)).toBeUndefined()
  expect((await decide($, RETRY)).result).toContain('Recorded D1.')

  await $.session.end({ reason: 'clear', sessionId: seen.sessionId, resume: { id: seen.sessionId } })
  expect(seen.status.at(-1)).toBeUndefined()

  const ui = await mount($)

  expect(await ui.find({ type: 'Text', text: 'No decisions recorded yet.' })).toBeDefined()
  await ui.unmount()
})
