import { expect, test } from 'claude-code/testing'

// Stands in for the engine. `pane: false` is a session with no screen to draw on
// (`claude -p`, an SDK host), where `$.ui.open` with focus is refused.
function engine(on, { pane = false, answer = 'Proceed', measured = '1 4096 1\nbuild/a.txt' } = {}) {
  const seen = { ran: [], asked: [], measuring: [] }
  let now = 0
  on('session.cwd', () => ({ value: '/work' }))
  on('process.run', (_, { argv }) => {
    seen.measuring.push(argv)
    const stdout = argv.includes('status') ? ' M src/app.ts\n' : argv[0] === 'git' ? '' : measured
    return { value: { exitCode: 0, stdout, stderr: '' } }
  })
  on('clock.now', () => ({ value: (now += 6 * 60 * 1000) })) // two polls pass the 10 minute limit
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('ui.close', () => ({ value: undefined }))
  on('ui.open', () => (pane ? { value: { isPlaced: true } } : { deny: 'no surface has attached' }))
  on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
    const { question, options } = e.questions[0]
    seen.asked.push({ question, options: options.map((o) => o.label) })
    return answer === null
      ? { deny: 'dismissed' }
      : { result: { questions: e.questions, answers: { [question]: answer } } }
  })
  on('tool.call', { tool: 'Bash' }, (_, e) => {
    seen.ran.push(e.command)
    return { result: { stdout: '', stderr: '', interrupted: false } }
  })
  return seen
}

test('no screen: asks, and Proceed runs the command once', async ($, on) => {
  const seen = engine(on)
  await $.tool.call({ tool: 'Bash', command: 'rm -r build' })
  expect(seen.asked.length).toBe(1)
  expect(seen.asked[0].question).toMatch(/rm -r build/)
  expect(seen.asked[0].question).toMatch(/delete 1 file/)
  expect(seen.asked[0].options).toEqual(['Cancel', 'Proceed'])
  expect(seen.ran).toEqual(['rm -r build'])
})

for (const answer of ['Cancel', 'proceed, but only a.txt']) {
  test(`no screen: the answer "${answer}" refuses and is passed on`, async ($, on) => {
    const seen = engine(on, { answer })
    const out = await $.tool.call({ tool: 'Bash', command: 'rm -r build' })
    expect(seen.ran).toEqual([])
    expect(JSON.stringify(out)).toContain(answer)
  })
}

test('no screen: a question nobody answers refuses and says why', async ($, on) => {
  const seen = engine(on, { answer: null })
  const out = await $.tool.call({ tool: 'Bash', command: 'rm -r build' })
  expect(seen.ran).toEqual([])
  expect(JSON.stringify(out)).toContain('dismissed')
})

test('reports every risky command on the line, not only the first', async ($, on) => {
  const seen = engine(on)
  await $.tool.call({ tool: 'Bash', command: 'rm -r build && ls && git reset --hard' })
  const { question } = seen.asked[0]
  expect(question).toMatch(/2 risky commands/)
  expect(question).toMatch(/delete 1 file/)
  expect(question).toMatch(/discard uncommitted changes in 1 file/)
  expect(question).toMatch(/build\/a\.txt/)
  expect(question).toMatch(/src\/app\.ts/)
})

for (const command of ['python3 manage.py migrate', 'npx prisma migrate deploy', 'bin/rails db:migrate', 'alembic upgrade head']) {
  test(`runs nothing of the project's before the answer: ${command}`, async ($, on) => {
    const seen = engine(on, { answer: 'Cancel' })
    await $.tool.call({ tool: 'Bash', command })
    expect(seen.asked[0].question).toMatch(/not listed/)
    expect(seen.measuring).toEqual([])
    expect(seen.ran).toEqual([])
  })
}

for (const command of ['git reset --hard', 'git checkout -- .', 'git clean -fd', 'git push --force origin main', 'git push --force']) {
  test(`measuring turns off the programs a repo's git config can name: ${command}`, async ($, on) => {
    const seen = engine(on, { answer: 'Cancel' })
    await $.tool.call({ tool: 'Bash', command })
    expect(seen.measuring.length).toBeGreaterThan(0)
    for (const argv of seen.measuring) {
      expect(argv.slice(0, 5)).toEqual(['git', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false'])
    }
  })
}

for (const command of ['sleep 1 & rm -r build', 'sleep 1 &rm -r build', 'make 2>&1 & rm -r build']) {
  test(`holds a command after a single &: ${command}`, async ($, on) => {
    const seen = engine(on, { answer: 'Cancel' })
    await $.tool.call({ tool: 'Bash', command })
    expect(seen.asked.length).toBe(1)
    expect(seen.ran).toEqual([])
  })
}

test('a question fits the 2,000 character limit, and says what it left out', async ($, on) => {
  const seen = engine(on)
  await $.tool.call({ tool: 'Bash', command: `echo ${'x'.repeat(5000)} && rm -r build` })
  const { question } = seen.asked[0]
  expect(question.length).toBeLessThan(2000)
  expect(question).toMatch(/characters not shown/)
  expect(question).toMatch(/&& rm -r build\nThis would delete 1 file/)
})

test('an & in a redirect does not split the command',async ($, on) => {
  const seen = engine(on, { answer: 'Cancel' })
  await $.tool.call({ tool: 'Bash', command: 'rm -r a 2>&1 b &> log' })
  const [argv] = seen.measuring
  expect(argv).toContain('a')
  expect(argv).toContain('b')
})

test('joins the quoted and unquoted parts of one path', async ($, on) => {
  const seen = engine(on, { answer: 'Cancel' })
  await $.tool.call({ tool: 'Bash', command: `rm -r "my"dir 'a b'/c` })
  expect(seen.measuring[0].slice(-2)).toEqual(['mydir', 'a b/c'])
})

for (const command of ['rm -r "$B"', 'rm -r build/{a,b}', 'rm -r `cat list`', 'rm -r my\\ dir', 'rm -r ~bob/x', 'rm -r "a;b"', "rm -r 'a & b'", 'rm -r *(N)']) {
  test(`never says "delete nothing" for a path it can't read: ${command}`, async ($, on) => {
    const seen = engine(on, { answer: 'Cancel', measured: '0 0 0' })
    const out = await $.tool.call({ tool: 'Bash', command })
    expect(JSON.stringify(out)).not.toContain('delete nothing')
    expect(JSON.stringify(out)).toContain('could not measure')
    expect(seen.ran).toEqual([])
  })
}

test('with a pane: does not ask, and no answer in 10 minutes refuses', async ($, on) => {
  const seen = engine(on, { pane: true })
  const out = await $.tool.call({ tool: 'Bash', command: 'rm -r build' })
  expect(seen.asked).toEqual([])
  expect(seen.ran).toEqual([])
  expect(JSON.stringify(out)).toContain('no answer within 10 minutes')
})

test('a harmless command runs without being held', async ($, on) => {
  const seen = engine(on)
  await $.tool.call({ tool: 'Bash', command: 'ls build' })
  expect(seen.asked).toEqual([])
  expect(seen.ran).toEqual(['ls build'])
})
