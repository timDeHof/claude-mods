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
    sessionId: 'session-1',
    now: NOW,
    // What the plugin's store holds, as JSON, and whether it can be used.
    store: new Map<string, string>(),
    isReadable: true,
    isWritable: true,
    // Runs as the store is read, and the read waits for it.
    onRead: async () => {},
  }

  on('store.keys', () => ({ value: [...seen.store.keys()] }))
  on('store.get', async ($, e) => {
    await seen.onRead()
    if (!seen.isReadable) throw new Error('the store cannot be read')

    const text = seen.store.get(e.key)

    return { value: text === undefined ? undefined : JSON.parse(text) }
  })
  on('store.set', ($, e) => {
    if (!seen.isWritable) throw new Error('the store is full')
    seen.store.set(e.key, JSON.stringify(e.value))

    return { value: undefined }
  })
  on('store.delete', ($, e) => {
    seen.store.delete(e.key)

    return { value: undefined }
  })
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.end', ($, e) => ({ sessionId: e.sessionId }))
  on('session.id', () => ({ value: seen.sessionId }))
  on('session.cwd', () => ({ value: CWD }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('tool.register', ($, e) => {
    seen.offered.push({ name: e.name, isDeferred: e.isDeferred })

    return { value: { tool: `mcp__touch-log__${e.name}` } }
  })
  on('clock.now', () => ({ value: seen.now }))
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

test('gh-post-comment.sh and gh-edit-body.sh write are touches run by path, in a heredoc or with bash', () => {
  const comments = 'comments on a GitHub PR or issue'
  const commentsAndChanges = 'comments on a GitHub PR or issue and changes its title or state'
  const edits = 'edits a GitHub PR, issue or comment'
  const touches: [string, string][] = [
    ['/Users/me/home/scripts/gh-post-comment.sh pr:12 note.md --repo o/r; echo "exit=$?"', comments],
    ['scripts/gh-post-comment.sh "$TARGET" note.md', comments],
    ["bash <<'B'\nset -eu\nscripts/gh-post-comment.sh issue:4 $F --repo $R\nB", comments],
    ['bash scripts/gh-post-comment.sh pr:12 note.md', comments],
    ['scripts/gh-post-comment.sh issue:4 note.md --repo o/r --close completed', commentsAndChanges],
    ['scripts/gh-post-comment.sh issue:4 note.md --title "New title"', commentsAndChanges],
    ['/Users/me/home/scripts/gh-edit-body.sh write pr:12 body.md --repo o/r', edits],
    ['bash scripts/gh-edit-body.sh write comment:7 body.md', edits],
  ]

  expect(touches.map(([command]) => [command, outwardOf('Bash', { command })])).toEqual(touches)
})

test('gh-edit-body.sh fetch, and help, reads and tests of the posting scripts, are not touches', () => {
  const reads = [
    '/Users/me/home/scripts/gh-edit-body.sh fetch pr:12 body.md --repo o/r',
    'bash scripts/gh-edit-body.sh fetch pr:12 write',
    'scripts/gh-post-comment.sh --help',
    'sed -n 1,30p scripts/gh-post-comment.sh',
    // Home's tests of the two scripts have the same file names.
    'bash scripts/tests/gh-post-comment.sh > out.log 2>&1',
    'scripts/tests/gh-edit-body.sh',
  ]

  expect(reads.filter(command => outwardOf('Bash', { command }) !== null)).toEqual([])
})

test('a script run through a variable set earlier in the same command is a touch', () => {
  const comments = 'comments on a GitHub PR or issue'
  const edits = 'edits a GitHub PR, issue or comment'
  const touches: [string, string][] = [
    ['R=o/r; G=/Users/me/home/scripts/gh-post-comment.sh; $G issue:3447 note.md --repo $R || rc=$?', comments],
    ['G="$HOME/scripts/gh-post-comment.sh" && "${G}" pr:12 note.md', comments],
    ['E=/Users/me/home/scripts/gh-edit-body.sh\n$E fetch pr:12 body.md && $E write pr:12 body.md', edits],
    ["bash <<'B'\nR=o/r E=scripts/gh-edit-body.sh\n$E write pr:12 body.md --repo $R\nB", edits],
    ['E=scripts/gh-edit-body.sh; bash "$E" write comment:7 body.md', edits],
  ]

  expect(touches.map(([command]) => [command, outwardOf('Bash', { command })])).toEqual(touches)
})

test('a variable that runs a fetch, or does not hold the script when it runs, is not a touch', () => {
  const reads = [
    'E=/Users/me/home/scripts/gh-edit-body.sh; $E fetch pr:12 body.md',
    'E=scripts/gh-edit-body.sh; bash "$E" fetch pr:12 write',
    '$G issue:4 note.md',
    '$G issue:4 note.md; G=scripts/gh-post-comment.sh',
    'G=scripts/gh-post-comment.sh; G=cat; $G issue:4 note.md',
    // Set for `true` alone.
    'G=scripts/gh-post-comment.sh true; $G issue:4 note.md',
    'G=scripts/gh-post-comment.sh; echo $G issue:4 note.md',
    'T=scripts/tests/gh-post-comment.sh; bash $T > out.log 2>&1',
  ]

  expect(reads.filter(command => outwardOf('Bash', { command }) !== null)).toEqual([])
})

const PUSHES = 'pushes with git'
// Heredoc text whose apostrophe is not a quote.
const NOTE = "cat > note.md <<'EOF'\nthe city's name\nEOF\n"

test('a command after heredoc text with an apostrophe is a touch', () => {
  const touches: [string, string][] = [
    [`${NOTE}git push`, PUSHES],
    [
      `E=scripts/gh-edit-body.sh; $E fetch pr:12 note.md && ${NOTE}$E write pr:12 note.md; echo "exit $?"`,
      'edits a GitHub PR, issue or comment',
    ],
    ["cat > note.md <<EOF\nthe city's name\nEOF\ngit push", PUSHES],
    ["cat > note.md <<-'END OF NOTE'\n\tthe city's name\n\tEND OF NOTE\ngit push", PUSHES],
    ["cat <<'A' <<\"B\"\nthe city's name\nA\nit's\nB\ngit push", PUSHES],
  ]

  expect(touches.map(([command]) => [command, outwardOf('Bash', { command })])).toEqual(touches)
})

test('heredoc text that no shell runs is not a touch', () => {
  const reads = [
    "cat > note.md <<'EOF'\ngit push\nEOF",
    'cat > note.md <<EOF\ngit push\nEOF',
    "cat > note.md <<-'EOF'\n\tgit push\n\tEOF",
    "cat > note.md <<'EOF'\nscripts/gh-post-comment.sh pr:12 note.md\nEOF\ngit status",
    "cat > note.md <<'EOF'\n$(git push) and `git push`\nEOF",
    'cat > note.md <<EOF\n\\$(git push) and \\`git push\\`\nEOF',
    "bash <<'B'\ncat > note.md <<'EOF'\ngit push\nEOF\nB",
    "bash -n run.sh\ncat > note.md <<'EOF'\ngit push\nEOF",
  ]

  expect(reads.filter(command => outwardOf('Bash', { command }) !== null)).toEqual([])
})

test('heredoc text that a shell runs is a touch', () => {
  const touches: [string, string][] = [
    ["bash <<'B'\ngit push\nB", PUSHES],
    ["cd /repo && timeout 60 /bin/zsh -s <<'Z'\ngit push\nZ", PUSHES],
    ["cat <<'EOF' | bash\ngit push\nEOF", PUSHES],
    ["cat <<'EOF' |\ngit push\nEOF\nbash", PUSHES],
    [`${NOTE}bash <<'B'\ngit push\nB`, PUSHES],
    [`bash <<'B'\n${NOTE}git push\nB`, PUSHES],
    [`${NOTE}cat <<'EOF' | bash\ngit push\nEOF`, PUSHES],
  ]

  expect(touches.map(([command]) => [command, outwardOf('Bash', { command })])).toEqual(touches)
})

// Heredoc text that pushes, saved as a script.
const SCRIPT = "cat > run.sh <<'EOF'\ngit push\nEOF\n"

test('heredoc text is a touch when a shell comes later in the same call', () => {
  const touches: [string, string][] = [
    [`${SCRIPT}bash run.sh`, PUSHES],
    [`${SCRIPT}chmod +x run.sh\ncd /repo && /bin/sh run.sh`, PUSHES],
    ["{ cat <<'EOF'\ngit push\nEOF\n} | bash", PUSHES],
    ["(cat <<'EOF'\ngit push\nEOF\n) | zsh", PUSHES],
    [`${SCRIPT}${NOTE}bash run.sh`, PUSHES],
    [`bash <<'B'\n${SCRIPT}bash run.sh\nB`, PUSHES],
    [`bash <<'B'\n${SCRIPT}B\nbash run.sh`, PUSHES],
    // The same text twice, with a shell after only the first.
    [`bash <<'B'\n${SCRIPT}B\nbash run.sh\nbash <<'B'\n${SCRIPT}B`, PUSHES],
    [`${SCRIPT}cat > out.md <<END\n$(bash run.sh)\nEND`, PUSHES],
  ]

  expect(touches.map(([command]) => [command, outwardOf('Bash', { command })])).toEqual(touches)
})

test('heredoc text is not a touch when no shell is on its row or later', () => {
  const reads = [
    `${SCRIPT}cat run.sh`,
    "cat <<'EOF' |\ngit push\nEOF\ntee note.md",
    `bash -n old.sh\n${SCRIPT}git status`,
    // The only shell is in heredoc text that nothing runs.
    "cat > note.md <<'EOF'\ngit push\nbash run.sh\nEOF\ngit status",
    `${SCRIPT}cat > note.md <<'END'\nbash run.sh\nEND`,
    // The outer shell comes before the script, not after it.
    `bash <<'B'\n${SCRIPT}git status\nB`,
  ]

  expect(reads.filter(command => outwardOf('Bash', { command }) !== null)).toEqual([])
})

test('a command substituted into unquoted heredoc text is a touch', () => {
  const touches: [string, string][] = [
    ['cat > note.md <<EOF\n$(git push)\nEOF', PUSHES],
    ["cat > note.md <<EOF\nthe city's name: $(git push)\nEOF", PUSHES],
    ["cat > note.md <<EOF\nthe city's name: `git push`\nEOF", PUSHES],
    ["cat > note.md <<EOF\nthe city's name: $(echo $(date) && (git push))\nEOF", PUSHES],
    ["bash <<B\necho \"the result: $(git push)\"\nB", PUSHES],
  ]

  expect(touches.map(([command]) => [command, outwardOf('Bash', { command })])).toEqual(touches)
})

test('a command substituted into heredoc text that a shell runs is a touch, in quotes or a quoted heredoc', () => {
  const touches: [string, string][] = [
    ['bash <<B\necho "$(echo "$(git push)")"\nB', PUSHES],
    ['bash <<B\necho "$(echo "`git push`")"\nB', PUSHES],
    ["bash <<B\necho 'the result: $(git push)'\nB", PUSHES],
    ["bash <<B\ncat > note.md <<'EOF'\n$(git push)\nEOF\nB", PUSHES],
    ['bash <<B\necho "$(grep -c \'(\' note.md)"\ngit push\nB', PUSHES],
    ['bash <<B\necho "$(grep -c \'(\' note.md; git push)"\nB', PUSHES],
    // A later `)` does not end the substitution.
    ['bash <<B\nN="$(grep -c \'(\' note.md)"\ngit push\necho "done :)"\nB', PUSHES],
    ['bash <<B\necho "$(grep -c \'(\' note.md)"\n(cd . && git push)\necho "2) ok"\nB', PUSHES],
    ['bash <<B\nscripts/gh-post-comment.sh "$(cat target)" note.md\nB', 'comments on a GitHub PR or issue'],
    ['bash <<B\necho "$(bash <<\'C\'\necho "$(git push)"\nC\n)"\nB', PUSHES],
  ]

  expect(touches.map(([command]) => [command, outwardOf('Bash', { command })])).toEqual(touches)
})

test('quoted text that a substitution does not print, or an escaped one, in heredoc text that a shell runs is not a touch', () => {
  const reads = [
    "bash <<B\necho '\\$(git push)'\nB",
    "bash <<B\necho \"$(grep -c '$(git push)' note.md)\"\nB",
    "bash <<B\necho $(grep -c '$(git push)' note.md)\nB",
    "bash <<B\n$(cat > note.md <<'EOF'\n$(git push)\nEOF\n)\nB",
    "bash <<B\necho \"$(cat > note.md <<'EOF'\n$(git push)\nEOF\n)\"\nB",
  ]

  expect(reads.filter(command => outwardOf('Bash', { command }) !== null)).toEqual([])
})

test('a command after `<<` that starts no heredoc is a touch', () => {
  const touches: [string, string][] = [
    ['echo $((1<<2))\ngit push', PUSHES],
    ["cat <<< 'one line'\ngit push", PUSHES],
    ["cat > note.md <<'EOF'\nno end line\ngit push", PUSHES],
    ['echo "a << b"\ngit push', PUSHES],
  ]

  expect(touches.map(([command]) => [command, outwardOf('Bash', { command })])).toEqual(touches)
})

test('a session tracks a comment posted and a body written by script, and not the body fetched', async ($, on) => {
  world(on)

  await start($)
  await bash($, 'scripts/gh-edit-body.sh fetch pr:12 body.md')
  await bash($, 'scripts/gh-edit-body.sh write pr:12 body.md')
  await bash($, 'scripts/gh-post-comment.sh pr:12 note.md')

  const { texts } = await textsOf($)

  expect(texts).toEqual([
    '0 records · 2 touches · 2 without a record',
    'Without a record',
    '#1 Bash',
    'scripts/gh-edit-body.sh write pr:12 body.md',
    'edits a GitHub PR, issue or comment',
    '#2 Bash',
    'scripts/gh-post-comment.sh pr:12 note.md',
    'comments on a GitHub PR or issue',
  ])
})

// A push inside unquoted heredocs, each in a `$(...)` in the one around it.
function nestedPush(levels: number, quote = '', first = ''): string {
  let command = 'git push'

  for (let level = levels; level > 0; level--) {
    command = `bash <<E${level}\necho ${quote}$(${first}${command}\n)${quote}\nE${level}`
  }

  return command
}

test('a session tracks a push inside 22 nested unquoted heredocs', async ($, on) => {
  world(on)

  await start($)
  await bash($, nestedPush(22))

  const { texts } = await textsOf($)

  expect(texts[0]).toBe('0 records · 1 touch · 1 without a record')
})

test('a session tracks a push inside 22 nested unquoted heredocs, each in quotes', async ($, on) => {
  world(on)

  await start($)
  await bash($, nestedPush(22, '"'))

  const { texts } = await textsOf($)

  expect(texts[0]).toBe('0 records · 1 touch · 1 without a record')
})

test('a session tracks a push inside 40 nested unquoted heredocs, each in quotes with an open parenthesis', async ($, on) => {
  world(on)

  await start($)
  await bash($, nestedPush(40, '"', "grep '(' note.md; "))

  const { texts } = await textsOf($)

  expect(texts[0]).toBe('0 records · 1 touch · 1 without a record')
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

type Seen = ReturnType<typeof world>

// Starts `id` as a new process would: with no log of its own in memory. The
// test's memory outlives a process, so another session starts in between.
const restart = async ($: Engine, seen: Seen, id: string) => {
  seen.sessionId = `not ${id}`
  await start($)
  seen.sessionId = id
  await start($)
}
const summary = async ($: Engine) => (await touches($)).text
const LOAD_WARNING =
  'Touch Log could not load the log saved for this session, so nothing new is saved. Run /touches export <path> before you restart.'
const SAVE_WARNING = 'Touch Log could not save the log. Run /touches export <path> before you restart.'

test('a session that starts again has its touches and records back, and numbers on from them', async ($, on) => {
  const seen = world(on)

  await start($)
  await bash($, 'git push')
  await record($, { ...PUSH, covers: ['#1'] })

  seen.sessionId = 'session-2'
  await start($)
  expect(await summary($)).toBe('Touches opened: 0 records · 0 touches · 0 without a record.')

  await restart($, seen, 'session-1')
  expect(await summary($)).toBe('Touches opened: 1 record · 1 touch · 0 without a record.')

  await bash($, 'git push origin touch-log')
  expect((await record($, { ...PUSH, covers: ['#2'] })).result).toBe('Recorded T2, covering #2.')
})

test('/clear starts an empty log, and each session keeps its own saved one', async ($, on) => {
  const seen = world(on)

  await start($)
  await bash($, 'git push')
  await $.session.end({ reason: 'clear', sessionId: 'session-1', resume: { id: 'session-1' } })
  seen.sessionId = 'session-2'
  expect(await summary($)).toContain('0 touches')

  await bash($, 'git push')
  await bash($, 'git push origin touch-log')

  await restart($, seen, 'session-1')
  expect(await summary($)).toContain('1 touch ·')

  await restart($, seen, 'session-2')
  expect(await summary($)).toContain('2 touches')
})

test('a session switched to with no start does not have its saved log replaced', async ($, on) => {
  const seen = world(on)

  await start($)
  await bash($, 'git push')
  await bash($, 'git push origin touch-log')
  seen.sessionId = 'session-2'
  await start($)
  await bash($, 'git push')

  // A resume inside the process: another id, and no session.start.
  seen.sessionId = 'session-1'
  await bash($, 'git push')

  await restart($, seen, 'session-1')
  expect(await summary($)).toContain('2 touches')
})

test('a failed save warns once until a save works, and the touch and its record are still kept', async ($, on) => {
  const seen = world(on)

  await start($)
  seen.isWritable = false
  await bash($, 'git push')
  expect((await record($, { ...PUSH, covers: ['#1'] })).result).toBe('Recorded T1, covering #1.')
  expect(seen.toasts).toEqual([SAVE_WARNING])

  seen.isWritable = true
  await bash($, 'git push')
  seen.isWritable = false
  await bash($, 'git push')
  expect(seen.toasts).toEqual([SAVE_WARNING, SAVE_WARNING])
  expect(await summary($)).toContain('1 record · 3 touches')
})

const SESSIONS = Array.from({ length: 21 }, (_, at) => `session-${at + 1}`)
// The sessions whose log is in the store, told apart by the branch each pushed.
const heldOf = (seen: Seen) =>
  SESSIONS.filter(id => [...seen.store.values()].some(text => text.includes(`"git push origin ${id}"`)))

test('the 20 logs saved last are kept, and nothing else in the store is removed', async ($, on) => {
  const seen = world(on)
  const push = async (id: string) => {
    seen.sessionId = id
    seen.now++
    await start($)
    await bash($, `git push origin ${id}`)
  }

  seen.store.set('other', '1')
  for (const id of SESSIONS.slice(0, 20)) await push(id)
  // The oldest session saves again, so session-2 is the one saved longest ago.
  await push('session-1')
  await push('session-21')

  expect(heldOf(seen)).toEqual(SESSIONS.filter(id => id !== 'session-2'))
  expect(seen.store.get('other')).toBe('1')
})

test("a session's own log is not removed when it starts, however long ago it was saved", async ($, on) => {
  const seen = world(on)

  await start($)
  for (const id of SESSIONS) {
    // A /clear goes on under another id with no session.start, which removes logs.
    if (id !== 'session-1') await $.session.end({ reason: 'clear', sessionId: seen.sessionId, resume: { id: seen.sessionId } })
    seen.sessionId = id
    seen.now++
    await bash($, `git push origin ${id}`)
  }
  expect(heldOf(seen)).toEqual(SESSIONS)

  seen.sessionId = 'session-1'
  await start($)

  expect(heldOf(seen)).toEqual(SESSIONS.filter(id => id !== 'session-2'))
})

test("a saved log that is damaged or another session's is not loaded or written over, and warns", async ($, on) => {
  const seen = world(on)
  const damages: ((text: string) => string)[] = [
    () => 'null',
    () => '"text"',
    () => '[]',
    () => '{}',
    text => text.replaceAll('"session-1"', '"session-9"'),
    text => text.replaceAll('"id":1', '"id":"1"'),
    text => text.replace('"kind":"action"', '"kind":"other"'),
    text => text.replace('"target":"git push"', '"target":1'),
    text => text.replace('"isFlagged":false', '"isFlagged":0'),
    text => text.replace('"added":1', '"added":"1"'),
    text => text.replace('"lines":[', '"lines":[1,'),
    text => text.replace('"isOutOfDate":false', '"isOutOfDate":0'),
    text => text.replace('"touches":[', '"touches":[null,'),
    text => text.replace('"records":[', '"records":[null,'),
    text => text.replace('"why":"', '"why":1,"was":"'),
    text => text.replace(`"before":"`, '"before":1,"was":"'),
    text => text.replace('"covers":[1,2]', '"covers":["1",2]'),
  ]

  for (const [at, damage] of damages.entries()) {
    seen.store.clear()
    await restart($, seen, 'session-1')
    await $.tool.call({ tool: 'Write', file_path: `${CWD}/new-${at}.md`, content: 'a\n' })
    await bash($, 'git push')
    await record($, { ...PUSH, covers: ['#1', '#2'] })
    expect(seen.store.size).toBe(1)

    const [key = '', text = ''] = [...seen.store][0] ?? []
    const damaged = damage(text)

    expect(damaged).not.toBe(text)
    seen.store.set(key, damaged)
    seen.toasts.length = 0

    await restart($, seen, 'session-1')
    expect([at, await summary($)]).toEqual([at, 'Touches opened: 0 records · 0 touches · 0 without a record.'])
    expect([at, seen.toasts]).toEqual([at, [LOAD_WARNING]])

    await bash($, 'git push')
    expect([at, seen.store.get(key)]).toEqual([at, damaged])
  }
})

test('a saved log that could not be read is not written over, after a reload too', async ($, on) => {
  const seen = world(on)

  await start($)
  await bash($, 'git push')
  await bash($, 'git push origin touch-log')

  // The other session has no log, so only session-1's start needs the store.
  seen.sessionId = 'session-2'
  await start($)
  seen.isReadable = false
  seen.sessionId = 'session-1'
  await start($)
  await bash($, 'gh pr create')
  expect(seen.toasts).toEqual([LOAD_WARNING])

  // A reload starts the session again, and the store can be read now.
  seen.isReadable = true
  await start($)
  await bash($, 'gh pr merge 1')
  expect(await summary($)).toContain('0 records · 2 touches')

  await restart($, seen, 'session-1')
  await bash($, 'gh pr ready 1')
  expect((await textsOf($)).texts).toContain('git push origin touch-log')
})

test('a touch made while the saved log is read is kept with it', async ($, on) => {
  const seen = world(on)

  await start($)
  await bash($, 'git push')
  seen.sessionId = 'session-2'
  await start($)

  // Made once the start is reading the store. The read does not wait for the
  // whole call, which may wait for the start, only long enough for it to be made.
  let pushing: Promise<unknown> | undefined

  seen.onRead = async () => {
    pushing ??= bash($, 'git push origin touch-log')
    for (let one = 0; one < 1000; one++) await Promise.resolve()
  }
  seen.sessionId = 'session-1'
  await start($)
  expect(pushing).toBeDefined()
  await pushing

  expect(await summary($)).toContain('2 touches')
})

test('a touch made before the session starts does not replace its saved log', async ($, on) => {
  const seen = world(on)
  const saved = JSON.stringify({ savedAt: NOW, log: { sessionId: 'session-1', cwd: CWD, touches: [], records: [] } })

  seen.store.set('log:session-1', saved)
  await bash($, 'git push')
  await start($)

  expect(seen.store.get('log:session-1')).toBe(saved)
  expect(seen.toasts).toEqual([LOAD_WARNING])
  expect(await summary($)).toContain('1 touch ·')
})

test('a /clear after the saved log could not be loaded saves the new session', async ($, on) => {
  const seen = world(on)

  seen.store.set('log:session-1', 'null')
  await start($)
  expect(seen.toasts).toEqual([LOAD_WARNING])

  await $.session.end({ reason: 'clear', sessionId: 'session-1', resume: { id: 'session-1' } })
  seen.sessionId = 'session-2'
  await bash($, 'git push')

  await restart($, seen, 'session-2')
  expect(await summary($)).toContain('1 touch ·')
  expect(seen.store.get('log:session-1')).toBe('null')
})

test('a reload keeps the touches a failed save left out of the saved log', async ($, on) => {
  const seen = world(on)

  await start($)
  await bash($, 'git push')
  seen.isWritable = false
  await bash($, 'git push origin touch-log')
  await start($)

  expect(await summary($)).toContain('2 touches')
})

test('every kind of touch and record comes back as it was', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one\n', 'big.txt': `one${'x'.repeat(1_000_001)}`, 'b.txt': 'one\n' })

  await start($)
  await edit($, 'a.txt', 'one', 'two')
  await edit($, 'big.txt', 'one', 'two')
  await record($, { title: 'Files only, with no before or after', why: 'y', covers: ['#1', '#2'] })
  await bash($, 'git push')
  await record($, { ...PUSH, covers: ['#3'] })
  await $.tool.call({ tool: 'mcp__claude_ai_Slack__slack_send_message', channel_id: 'C1', message: 'PR is up' })
  await edit($, 'b.txt', 'one', 'two')
  expect((await stop($)).block).toContain('#4')

  const before = await textsOf($)

  expect(before.texts).toContain('not diffed')
  expect(before.texts[0]).toBe('2 records · 5 touches · 2 without a record')

  await restart($, seen, 'session-1')

  expect(await textsOf($)).toEqual(before)
  // The turn-end check already asked about these.
  expect((await stop($)).block).toBeUndefined()
  expect(seen.toasts).not.toContain(LOAD_WARNING)
})

test('a change after a restart keeps the saved diff, marked out of date wherever it is counted', async ($, on) => {
  const seen = world(on, { 'a.txt': 'one\n' })

  await start($)
  await edit($, 'a.txt', 'one', 'two')
  await restart($, seen, 'session-1')
  expect((await textsOf($)).texts).toContain('+1 -1')

  // The copy from before the first change went with the process.
  await edit($, 'a.txt', 'two', 'three')

  const shown = await textsOf($)

  expect(shown.texts).toContain('+1 -1, out of date')
  expect(shown.codes).toEqual(['@@ -1,1 +1,1 @@\n-one\n+two'])

  await restart($, seen, 'session-1')
  expect(await textsOf($)).toEqual(shown)
  expect((await stop($)).block).toContain('- #1 Edit a.txt +1 -1, out of date')

  await record($, { title: 'Change one to three', why: 'y', covers: ['#1'] })
  await touches($, 'export ~/log.md')
  expect(seen.files['/home/tim/log.md']).toContain('`a.txt` (+1 -1, out of date)')
})

test('a diff is out of date while the file is too large to diff, and not once it can be diffed', async ($, on) => {
  world(on, { 'a.txt': 'one\n' })

  const write = (content: string) => $.tool.call({ tool: 'Write', file_path: `${CWD}/a.txt`, content })

  await start($)
  await edit($, 'a.txt', 'one', 'two')
  await write('x'.repeat(1_000_001))
  expect((await textsOf($)).texts).toContain('+1 -1, out of date')

  await write('three\nfour\n')
  expect((await textsOf($)).texts).toContain('+2 -1')
})
