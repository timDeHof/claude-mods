import { expect, test } from 'claude-code/testing'

// Stands in for the engine. `pane: false` is a session with no screen to draw on
// (`claude -p`, an SDK host), where `$.ui.open` with focus is refused.
function engine(on, { pane = false, answer = 'Proceed', measured = '1 4096 1\nbuild/a.txt' } = {}) {
  const seen = { ran: [], asked: [] }
  let now = 0
  on('session.cwd', () => ({ value: '/work' }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: measured, stderr: '' } }))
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

for (const command of ['rm -r "$B"', 'rm -r build/{a,b}', 'rm -r `cat list`', 'rm -r my\\ dir']) {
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
