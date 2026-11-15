import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { outwardOf } from '../hooks/touches'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const CWD = '/fixture/project'
const RECORD = 'mcp__touch-log__record_touch'
// 2026-11-14 at noon, local time.
const NOW = new Date(2026, 10, 14, 12).getTime()
const size = (text: string) => new TextEncoder().encode(text).length

// Stands in for the engine: a project at CWD whose files are kept in memory,
// tools that change them, and a record of what was shown and read.
function world(on: On, files: Record<string, string> = {}) {
  const seen = {
    files: Object.fromEntries(Object.entries(files).map(([name, text]) => [name.startsWith('/') ? name : `${CWD}/${name}`, text])),
    reads: [] as string[],
    toasts: [] as string[],
    offered: [] as { name: string; isDeferred: boolean | undefined }[],
  }

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.id', () => ({ value: 'session-1' }))
  on('session.cwd', () => ({ value: CWD }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.register', ($, e) => {
    seen.offered.push({ name: e.name, isDeferred: e.isDeferred })

    return { value: { tool: `mcp__touch-log__${e.name}` } }
  })
  on('clock.now', () => ({ value: NOW }))
  on('env.get', () => ({ value: '/home/tim' }))
  on('fs.stat', ($, e) => {
    const text = seen.files[e.path]

    if (text === undefined) throw new Error('ENOENT')

    return { value: { kind: 'file' as const, size: size(text), mtimeMs: 0, isLink: false } }
  })
  on('fs.read', ($, e) => {
    const text = seen.files[e.path]

    if (text === undefined) throw new Error('ENOENT')
    seen.reads.push(e.path)

    return { value: text }
  })
  on('fs.write', ($, e) => {
    seen.files[e.path] = e.text

    return { value: undefined }
  })
  on('tool.call', ($, e) => {
    // The tools' arguments, read as the test wrote them.
    const given = e as unknown as Record<string, string>

    if (e.tool === 'Edit') {
      const path = given.file_path ?? ''

      seen.files[path] = (seen.files[path] ?? '').replace(given.old_string ?? '', given.new_string ?? '')
    }
    if (e.tool === 'Write') seen.files[given.file_path ?? ''] = given.content ?? ''

    return { result: 'ran' }
  })
  on('classic.Stop', () => ({}))
  on('ui.toast', ($, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.open', () => ({ value: { isPlaced: true as const } }))

  return seen
}

const start = ($: Engine) => $.session.start({ cwd: CWD, surface: 'terminal', isInteractive: true })
const edit = ($: Engine, name: string, old_string: string, new_string: string) =>
  $.tool.call({ tool: 'Edit', file_path: `${CWD}/${name}`, old_string, new_string })
const bash = ($: Engine, command: string) => $.tool.call({ tool: 'Bash', command })
const record = ($: Engine, given: Record<string, unknown>) => $.tool.call({ tool: RECORD, ...given })
const stop = ($: Engine) => $.classic.Stop({ stop_hook_active: false })
const touches = ($: Engine, args = '', kind: 'composer' | 'model' = 'composer') =>
  $.command.run({
    command: 'touches',
    args,
    origin: kind === 'composer' ? { kind } : ({ kind: 'model' } as never),
    presentation: { isFullscreen: true, columns: 160 },
  })

const PANE = {
  component: 'Pane',
  requestId: 'touches',
  props: {
    id: 'touches',
    title: 'Touches',
    isFocused: true,
    bodyColumns: 100,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 60 },
    view: {},
  },
} as const

const textsOf = async ($: Engine, surface: 'terminal' | 'desktop' = 'terminal') => {
  const ui = await $.ui.mount({ plugin: 'touch-log', surface, ...PANE })
  const texts = (await ui.findAll({ type: 'Text' })).map(found => found.text)
  const codes = (await ui.findAll({ type: 'Code' })).map(found => found.text)

  await ui.unmount()

  return { texts, codes }
}

const PUSH = {
  title: 'Push the branch',
  why: 'Tim asked for a PR.',
  before: 'The branch was local only.',
  after: 'origin/touch-log is at the new commit.',
}

test('record_touch is in the tool list from the start', async ($, on) => {
  const seen = world(on)

  await start($)

  expect(seen.offered).toEqual([{ name: 'record_touch', isDeferred: false }])
})

test('a file is copied once, before its first change, and its diff covers every change since', async ($, on) => {
  const seen = world(on, { 'src/a.ts': 'one\ntwo\nthree\n' })

  await start($)
  await edit($, 'src/a.ts', 'two', 'TWO')
  await edit($, 'src/a.ts', 'three', 'THREE')

  // One read for the copy, then one per change to diff against it.
  expect(seen.reads).toEqual([`${CWD}/src/a.ts`, `${CWD}/src/a.ts`, `${CWD}/src/a.ts`])

  const { texts, codes } = await textsOf($)

  expect(texts).toEqual(['0 records · 1 touch · 1 without a record', 'Without a record', '#1 Edit', 'src/a.ts', '+2 -2'])
  expect(codes).toEqual(['@@ -1,3 +1,3 @@\n one\n-two\n-three\n+TWO\n+THREE'])
})

test('a new file diffs as all added', async ($, on) => {
  world(on)

  await start($)
  await $.tool.call({ tool: 'Write', file_path: `${CWD}/new.md`, content: 'a\nb\n' })

  expect((await textsOf($)).texts).toContain('+2 -0')
})

test('reviewing a PR, creating a release and reopening an issue are touches, release reads are not', () => {
  expect(outwardOf('Bash', { command: 'gh pr review 12 --approve' })).toBe('reviews a GitHub PR')
  expect(outwardOf('Bash', { command: 'gh pr review 12 --comment -b "needs a test"' })).toBe('reviews a GitHub PR')
  expect(outwardOf('Bash', { command: 'gh release create v1.2.0 --notes "x"' })).toBe('creates a GitHub release')
  expect(outwardOf('Bash', { command: 'gh issue reopen 4' })).toBe('reopens a GitHub issue')
  expect(outwardOf('Bash', { command: 'gh release view v1.2.0' })).toBeNull()
  expect(outwardOf('Bash', { command: 'gh release list' })).toBeNull()
})

test('outward commands and tools are touches, reads are not', () => {
  const touches = [
    'gh pr create --title x --body y',
    'git push',
    'git push -u origin touch-log',
    'git -C /repo commit -m "fix: x"',
    'cd /repo && git add . && git commit -m x',
    'gh pr comment 12 --body "looks good"',
    'gh pr merge 12 --squash',
    'gh pr ready 12',
    'gh issue close 4',
    'gh api -X PATCH repos/o/r/issues/comments/1 -f body=x',
    'gh api --method=DELETE repos/o/r/git/refs/heads/x',
    'gh api repos/o/r/issues/1/comments -f body=x',
    "gh api graphql -f query='mutation { addStar(input: {}) { clientMutationId } }'",
    "bash -c 'git push'",
    'GIT_TRACE=1 git push',
  ]
  const reads = [
    'gh pr view 12',
    'gh pr checks 12',
    'git status',
    'git log --grep push',
    'git diff',
    'git fetch --all --prune',
    'gh api repos/o/r/pulls/1',
    'gh api -X GET search/issues -f q=x',
    "gh api graphql -f query='{ viewer { login } }'",
    'echo "git push"',
    'grep -r "gh pr create" .',
  ]

  for (const command of touches) expect(outwardOf('Bash', { command })).not.toBeNull()
  for (const command of reads) expect(outwardOf('Bash', { command })).toBeNull()

  const sends = [
    'mcp__claude_ai_Slack__slack_send_message',
    'mcp__claude_ai_Gmail__send_message',
    'mcp__claude_ai_Gmail__reply',
    'mcp__claude_ai_Claude_Docs__create',
    'mcp__claude_ai_Claude_Docs__batch',
    'mcp__claude_ai_Slack__slack_update_canvas',
    'mcp__claude_ai_Google_Calendar__create_event',
    'mcp__plugin_gitkraken_gitkraken__git_push',
    'mcp__plugin_gitkraken_gitkraken__pull_request_create',
    'mcp__plugin_gitkraken_gitkraken__issues_add_comment',
  ]
  const looks = [
    'mcp__claude_ai_Slack__slack_send_message_draft',
    'mcp__claude_ai_Slack__slack_read_channel',
    'mcp__claude_ai_Gmail__search_threads',
    'mcp__claude_ai_Claude_Docs__read',
    'mcp__MCP_DOCKER__create_entities',
    'Read',
    'Grep',
  ]

  for (const tool of sends) expect(outwardOf(tool, {})).not.toBeNull()
  for (const tool of looks) expect(outwardOf(tool, {})).toBeNull()

  expect(outwardOf('Artifact', { file_path: 'x.html' })).toBe('publishes an artifact')
  expect(outwardOf('Artifact', { action: 'delete', url: 'u' })).toBe('deletes an artifact')
  expect(outwardOf('Artifact', { action: 'read', url: 'u' })).toBeNull()
  expect(outwardOf('ArtifactData', { action: 'set' })).not.toBeNull()
  expect(outwardOf('ArtifactData', { action: 'query' })).toBeNull()
})

test('a session tracks gh pr create and git push, and not gh pr view or git status', async ($, on) => {
  world(on)

  await start($)
  await bash($, 'gh pr view 12')
  await bash($, 'git status')
  await bash($, 'gh pr create --title "Add touch-log" --body x')
  await bash($, 'git push origin touch-log')

  const { texts } = await textsOf($)

  expect(texts).toEqual([
    '0 records · 2 touches · 2 without a record',
    'Without a record',
    '#1 Bash',
    'gh pr create --title "Add touch-log" --body x',
    'creates a GitHub PR',
    '#2 Bash',
    'git push origin touch-log',
    'pushes with git',
  ])
})

test('record_touch covers touches by id and by path, and asks before and after of an action', async ($, on) => {
  world(on, { 'src/a.ts': 'one\n' })

  await start($)
  await edit($, 'src/a.ts', 'one', 'two')
  await bash($, 'git push origin touch-log')

  expect((await record($, { title: 'x', why: 'y', covers: ['src/missing.ts'] })).deny).toBe(
    'No touch matches src/missing.ts. Touches without a record: #1 Edit src/a.ts +1 -1; #2 Bash git push origin touch-log (pushes with git).',
  )
  expect((await record($, { title: 'Push', why: 'y', covers: ['#2'] })).deny).toBe(
    'before and after are required when a record covers an outward action (#2).',
  )
  expect((await record($, { title: '  ', why: 'y', covers: ['#2'] })).deny).toContain('title')
  expect((await record($, { title: 'x', why: 'y', covers: [] })).deny).toContain('covers')

  expect((await record($, { title: 'Rename one to two', why: 'Clearer.', covers: ['src/a.ts'] })).result).toBe(
    'Recorded T1, covering #1. Still without a record: #2 Bash git push origin touch-log (pushes with git).',
  )
  expect((await record($, { ...PUSH, covers: ['#2'] })).result).toBe('Recorded T2, covering #2.')
})

test('a change to a file after its record opens a new touch, diffed from then', async ($, on) => {
  world(on, { 'a.txt': 'one\n' })

  await start($)
  await edit($, 'a.txt', 'one', 'two')
  await record($, { title: 'First', why: 'y', covers: [`${CWD}/a.txt`] })
  await edit($, 'a.txt', 'two', 'three')

  expect((await stop($)).block).toContain('#2 Edit a.txt +1 -1')
  expect((await record($, { title: 'Second', why: 'y', covers: ['a.txt'] })).result).toBe('Recorded T2, covering #2.')
})

test('the turn-end check sends the agent back once for each touch no record covers', async ($, on) => {
  const seen = world(on)

  await start($)
  expect((await stop($)).block).toBeUndefined()

  await bash($, 'git push')

  const first = await stop($)

  expect(first.block).toBe(
    [
      'Touch Log: this touch has no record yet:',
      '- #1 Bash git push (pushes with git)',
      `Call ${RECORD} once per logical change to cover it (by id, path or command), then finish. You are asked once per touch.`,
    ].join('\n'),
  )
  expect(seen.toasts).toEqual(['Touch Log: 1 touch has no record. Asked the agent to write it up.'])

  // The agent did not record it: the turn ends this time.
  expect((await stop($)).block).toBeUndefined()

  // A new touch is asked about, and the one already asked about is not.
  await bash($, 'gh issue comment 4 --body x')

  const second = await stop($)

  expect(second.block).toContain('#2 Bash gh issue comment 4 --body x')
  expect(second.block).not.toContain('#1')
  expect(seen.toasts).toHaveLength(2)
})

test('the pane lists each record with what actually ran beside the agent words', async ($, on) => {
  world(on, { 'src/a.ts': 'one\n' })

  await start($)
  await edit($, 'src/a.ts', 'one', 'two')
  await bash($, 'git push origin touch-log')
  await $.tool.call({ tool: 'mcp__claude_ai_Slack__slack_send_message', channel_id: 'C1', message: 'PR is up' })
  await record($, { ...PUSH, covers: ['git push', 'src/a.ts'] })

  for (const surface of ['terminal', 'desktop'] as const) {
    const { texts } = await textsOf($, surface)

    expect(texts).toEqual([
      '1 record · 3 touches · 1 without a record',
      'T1. Push the branch',
      'Why: Tim asked for a PR.',
      'Before: The branch was local only.',
      'After: origin/touch-log is at the new commit.',
      '#1 Edit',
      'src/a.ts',
      '+1 -1',
      '#2 Bash',
      'git push origin touch-log',
      'pushes with git',
      'Without a record',
      '#3 mcp__claude_ai_Slack__slack_send_message',
      'mcp__claude_ai_Slack__slack_send_message',
      'sends a message or email',
      '{"channel_id":"C1","message":"PR is up"}',
    ])
  }

  expect((await touches($)).text).toBe('Touches opened: 1 record · 3 touches · 1 without a record.')
})

test('export numbers on from the highest Tn in the file, and starts a new work log only after another section', async ($, on) => {
  const log = '## Work log: 2026-11-13\n\n### T1. Old\n\n- **What:** x.\n\n### T8. Older\n\n- **What:** y.\n'
  const after = `${log}\n## Follow-up\n\nText.\n`
  const seen = world(on, { 'src/a.ts': 'one\n', '/home/tim/log.md': log, '/home/tim/after.md': after })

  await start($)
  await edit($, 'src/a.ts', 'one', 'two')
  await record($, { title: 'Rename one to two', why: 'Clearer.', covers: ['src/a.ts'] })

  expect((await touches($, 'export ~/log.md')).text).toBe('Appended T9 to /home/tim/log.md.')
  expect(seen.files['/home/tim/log.md']).toBe(
    `${log}\n### T9. Rename one to two\n\n- **What:** \`src/a.ts\` (+1 -1).\n- **Why:** Clearer.\n`,
  )

  expect((await touches($, 'export ~/after.md')).text).toBe('Appended T9 to /home/tim/after.md.')
  expect(seen.files['/home/tim/after.md']).toBe(
    `${after}\n## Work log: 2026-11-14\n\nOne change from one session, T9.\n\n### T9. Rename one to two\n\n- **What:** \`src/a.ts\` (+1 -1).\n- **Why:** Clearer.\n`,
  )
})

test('export appends the records in the work-log format, and a second export keeps the first', async ($, on) => {
  const seen = world(on, { 'src/a.ts': 'one\n', '/home/tim/log.md': '# Log\n\nEarlier notes.\n' })

  await start($)
  expect((await touches($, 'export ~/log.md')).text).toBe('Nothing to export: no change has a record yet.')

  await edit($, 'src/a.ts', 'one', 'two')
  await bash($, 'git push origin touch-log')
  await record($, { title: 'Rename one to two', why: 'Clearer.', covers: ['src/a.ts'] })
  await record($, { ...PUSH, covers: ['#2'] })

  expect((await touches($, 'export ~/log.md', 'model')).text).toBe('Only the person can export the touch log.')
  expect((await touches($, 'export ~/log.md')).text).toBe('Appended T1 to T2 to /home/tim/log.md.')

  const section = [
    '## Work log: 2026-11-14',
    '',
    '2 changes from one session, T1 to T2.',
    '',
    '### T1. Rename one to two',
    '',
    '- **What:** `src/a.ts` (+1 -1).',
    '- **Why:** Clearer.',
    '',
    '### T2. Push the branch',
    '',
    '- **What:** `git push origin touch-log`.',
    '- **Why:** Tim asked for a PR.',
    '- **Before:** The branch was local only.',
    '- **After:** origin/touch-log is at the new commit.',
    '',
  ].join('\n')

  expect(seen.files['/home/tim/log.md']).toBe(`# Log\n\nEarlier notes.\n\n${section}`)

  // A second export numbers on from the file's last entry and stays under its work log heading.
  expect((await touches($, 'export ~/log.md')).text).toBe('Appended T3 to T4 to /home/tim/log.md.')

  const continued = [
    '### T3. Rename one to two',
    '',
    '- **What:** `src/a.ts` (+1 -1).',
    '- **Why:** Clearer.',
    '',
    '### T4. Push the branch',
    '',
    '- **What:** `git push origin touch-log`.',
    '- **Why:** Tim asked for a PR.',
    '- **Before:** The branch was local only.',
    '- **After:** origin/touch-log is at the new commit.',
    '',
  ].join('\n')

  expect(seen.files['/home/tim/log.md']).toBe(`# Log\n\nEarlier notes.\n\n${section}\n${continued}`)

  // A new file is made, relative to where the session runs.
  expect((await touches($, 'export notes/worklog.md')).text).toBe(`Appended T1 to T2 to ${CWD}/notes/worklog.md.`)
  expect(seen.files[`${CWD}/notes/worklog.md`]).toBe(section)
})

test('a command entry covers a touch when each of its words is in the command, flags and all', async ($, on) => {
  world(on)

  await start($)
  await bash($, 'git commit -q -m "Fix it" && git push -q origin touch-log')

  expect((await record($, { ...PUSH, covers: ['git push upstream touch-log'] })).deny).toContain(
    'No touch matches git push upstream touch-log.',
  )
  expect((await record($, { ...PUSH, covers: ['git push origin touch-log'] })).result).toBe('Recorded T1, covering #1.')
})
