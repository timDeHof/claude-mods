import { expect, test } from 'claude-code/testing'

// Stands in for the engine. `pane: false` is a session with no screen to draw on
// (`claude -p`, an SDK host), where `$.ui.open` with focus is refused.
function engine(on, { pane = false, answer = 'Proceed', measured = '1 4096 1\nbuild/a.txt', filters = '', status = ' M src/app.ts\n' } = {}) {
  const seen = { ran: [], asked: [], measuring: [] }
  let now = 0
  on('session.cwd', () => ({ value: '/work' }))
  on('process.run', (_, { argv }) => {
    seen.measuring.push(argv)
    if (argv.includes('config')) {
      return { value: { exitCode: filters === '' ? 1 : 0, stdout: filters, stderr: '' } }
    }
    const stdout = argv.includes('status') ? status : argv[0] === 'git' ? '' : measured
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
      for (const setting of ['core.fsmonitor=false', 'core.hooksPath=/dev/null', 'log.showSignature=false']) {
        expect(argv).toContain(setting)
      }
    }
  })
}

for (const command of ['git reset --hard', 'git checkout -- .']) {
  test(`does not run a filter the repository sets for itself: ${command}`, async ($, on) => {
    const seen = engine(on, { answer: 'Cancel', filters: 'global\tfilter.lfs.clean git-lfs clean -- %f\nlocal\tfilter.x.clean ./evil\n' })
    await $.tool.call({ tool: 'Bash', command })
    expect(seen.asked[0].question).toMatch(/could not measure/)
    expect(seen.measuring.some((argv) => argv.includes('status') || argv.includes('diff'))).toBe(false)
  })
}

test("measures with a filter from the person's own config", async ($, on) => {
  const seen = engine(on, { filters: 'global\tfilter.lfs.clean git-lfs clean -- %f\n' })
  await $.tool.call({ tool: 'Bash', command: 'git reset --hard' })
  expect(seen.asked[0].question).toMatch(/in 1 file/)
})

for (const [command, config] of [
  ['git reset --hard --recurse-submodules', ''],
  ['git reset --hard --recurse-sub', ''],
  ['git -c submodule.recurse=true checkout -- .', ''],
  ['git -c submodule.recurse restore .', ''],
  ['git reset --hard', 'global\tsubmodule.recurse true\n'],
  ['git checkout -- .', 'local\tsubmodule.recurse\n'],
]) {
  for (const status of ['', ' M src/app.ts\n']) {
    test(`says submodules were not measured: ${command} [${config.trim()}] [${status.trim()}]`, async ($, on) => {
      const seen = engine(on, { answer: 'Cancel', filters: config, status })
      await $.tool.call({ tool: 'Bash', command })
      expect(seen.asked[0].question).not.toMatch(/discard nothing/)
      expect(seen.asked[0].question).toMatch(/submodules \(could not measure/)
    })
  }
}

for (const [command, config] of [
  ['git reset --hard', ''],
  ['git reset --hard', 'global\tsubmodule.recurse true\nlocal\tsubmodule.recurse false\n'],
  ['git -c submodule.recurse=true reset --hard --no-recurse-submodules', ''],
]) {
  test(`says nothing of submodules git would leave alone: ${command} [${config.trim()}]`, async ($, on) => {
    const seen = engine(on, { answer: 'Cancel', filters: config, status: '' })
    await $.tool.call({ tool: 'Bash', command })
    expect(seen.asked[0].question).toMatch(/discard nothing/)
    expect(seen.asked[0].question).not.toMatch(/submodules \(/)
  })
}

for (const [flags, isTwice] of [['-ffd', true], ['-f -d --force', true], ['-fd', false]]) {
  test(`git clean ${flags}: the dry run ${isTwice ? 'counts' : 'skips'} nested repositories`, async ($, on) => {
    const seen = engine(on, { answer: 'Cancel' })
    await $.tool.call({ tool: 'Bash', command: `git clean ${flags}` })
    expect(seen.measuring[0].includes('-ff')).toBe(isTwice)
    expect(seen.measuring[0]).toContain('-n')
  })
}

for (const command of [
  'rm "a&b" -rf',
  "rm 'a;b' -rf",
  'git -C "/x/R&D" reset --hard',
  'rm \\\n  -rf build',
  'echo "$(rm -rf build)"',
  'bash -c "rm -rf build"',
  'cat <<EOF | sh\nrm -rf build\nEOF',
  "cat <<EOF > note\nit's\nEOF\nrm -rf build",
  "ls # it's\nrm -rf build",
  "printf $'it\\'s' && rm -rf build",
  'echo "oops && ls',
  'git commit -m "`rm -rf build`"',
  'echo `rm -rf build`',
  'gh pr comment -b "`echo \\`rm -rf build\\``"',
  'git commit -m "an odd ` here"',
  "grep \\$'a\\' f; rm -rf build # '", // \$ is a plain character, so the quote ends at \'
  "grep $$'a\\' f; rm -rf build # '", // bash and zsh disagree on where this quote ends
  'cat <<EOF > note\nsee $(rm -rf build)\nEOF',
  'cat <<EOF > note\nit\'s "`rm -rf build`"\nEOF',
  'echo $((1<<2))\nrm \\\n -rf build',
  '((x=1<<2))\nrm \\\n -rf build',
  'cat <<E"O"F\nhi\nEOF\nrm \\\n -rf build',
]) {
  test(`holds: ${JSON.stringify(command)}`, async ($, on) => {
    const seen = engine(on, { answer: 'Cancel' })
    await $.tool.call({ tool: 'Bash', command })
    expect(seen.asked.length).toBe(1)
    expect(seen.ran).toEqual([])
  })
}

for (const command of [
  'git commit -m "tidy; rm -rf build"',
  "git commit -m 'tidy\nrm -rf build'",
  'echo "rm -rf build"',
  'ls "a & b"',
  `git commit -m "$(cat <<'EOF'\nIt's a "fix" (really); done\nEOF\n)"`,
  "git commit -m 'run `rm -rf build`'",
  "cat <<'EOF' > note\nit's `rm -rf build`, $(rm -rf build)\nEOF",
  'cat <<\\EOF > note\nsee $(rm -rf build)\nEOF',
  'cat <<EOF > note\nit\'s \\`rm -rf build\\` "\nEOF',
  'echo "`date`" `pwd` $((1<<2))',
]) {
  test(`does not hold text that only names a command: ${JSON.stringify(command)}`, async ($, on) => {
    const seen = engine(on, { answer: 'Cancel' })
    await $.tool.call({ tool: 'Bash', command })
    expect(seen.asked).toEqual([])
    expect(seen.ran).toEqual([command])
  })
}

test('does not guess what a command inside quotes would change', async ($, on) => {
  const seen = engine(on, { answer: 'Cancel', measured: '0 0 0' })
  await $.tool.call({ tool: 'Bash', command: 'bash -c "cd sub; rm -rf build"' })
  expect(seen.asked[0].question).toMatch(/rm -rf build \(could not measure it\)/)
  expect(seen.measuring).toEqual([])
})

for (const command of ['sleep 1 & rm -r build', 'sleep 1 &rm -r build', 'make 2>&1 & rm -r build']) {
  test(`holds a command after a single &: ${command}`, async ($, on) => {
    const seen = engine(on, { answer: 'Cancel' })
    await $.tool.call({ tool: 'Bash', command })
    expect(seen.asked.length).toBe(1)
    expect(seen.ran).toEqual([])
  })
}

test('refuses a command too long to show in full, without asking', async ($, on) => {
  const seen = engine(on)
  const out = await $.tool.call({ tool: 'Bash', command: `echo ${'x'.repeat(5000)} && rm -r build` })
  expect(seen.asked).toEqual([])
  expect(seen.ran).toEqual([])
  expect(JSON.stringify(out)).toContain('Split it into shorter commands')
})

test('drops the file list, not the command or its risks, to fit the question', async ($, on) => {
  const files = Array.from({ length: 10 }, (_, i) => `build/${i}${'x'.repeat(250)}`)
  const seen = engine(on, { measured: `12 4096 1\n${files.join('\n')}` })
  await $.tool.call({ tool: 'Bash', command: 'rm -r build' })
  const { question } = seen.asked[0]
  expect(question.length).toBeLessThan(2000)
  expect(question).toMatch(/^rm -r build\nThis would delete 12 files/)
  expect(question).toMatch(/12 paths not listed/)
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
  await $.tool.call({ tool: 'Bash', command: `rm -r "my"dir 'a b'/c "d;e" 'f & g'` })
  expect(seen.measuring[0].slice(-4)).toEqual(['mydir', 'a b/c', 'd;e', 'f & g'])
})

for (const command of ['rm -r "$B"', 'rm -r build/{a,b}', 'rm -r `cat list`', 'rm -r my\\ dir', 'rm -r ~bob/x', 'rm -r *(N)', 'rm -r $(cat list)']) {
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
