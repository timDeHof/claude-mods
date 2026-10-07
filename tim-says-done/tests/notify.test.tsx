import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

type Engine = Parameters<TestBody>[0]
type On = Parameters<TestBody>[1]

const CWD = '/fixture/project'

// Stands in for the engine: a store in memory, a sounds folder holding the
// wav files the test names, and a record of what was played and shown.
function world(on: On, stored: Record<string, unknown> = {}, wavs: readonly string[] = []) {
  const seen = { played: [] as string[], toasts: [] as string[] }

  mock.store(on, stored)
  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('session.cwd', () => ({ value: CWD }))
  on('turn.start', ($, e) => ({ turnId: e.turnId }))
  on('turn.complete', ($, e) => ({ text: e.answer }))
  on('tool.call', () => ({ result: 'ran' }))
  on('classic.PermissionRequest', () => ({}))
  on('fs.stat', ($, e) => {
    if (!wavs.some(wav => e.path.endsWith(`/sounds/${wav}`))) throw new Error('ENOENT')

    return { value: { kind: 'file' as const, size: 1, mtimeMs: 0, isLink: false } }
  })
  on('process.run', ($, e) => {
    seen.played.push(e.argv.join(' '))

    return {
      value: { exitCode: 0, stdout: '', stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
    }
  })
  on('ui.toast', ($, e) => {
    seen.toasts.push(e.text)

    return { value: undefined }
  })
  on('ui.log', () => ({ value: undefined }))

  return seen
}

// The sound is started and not waited for: give it its turns to finish.
const settle = async () => {
  for (let turn = 0; turn < 50; turn += 1) await Promise.resolve()
}
const end = async (
  $: Engine,
  seconds: number,
  reason: 'answer' | 'aborted' | 'error' = 'answer',
  agentId?: string,
) => {
  await $.turn.complete({
    answer: 'ok',
    durationMs: seconds * 1000,
    isAborted: reason === 'aborted',
    turnId: 'turn-1',
    reason,
    ...(agentId === undefined ? {} : { agentId }),
  })
  await settle()
}
const run = ($: Engine, command: string, args = '') =>
  $.command.run({
    command,
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: true, columns: 120 },
  })

test('a task longer than 20 seconds plays the done sound and shows what changed', async ($, on) => {
  const seen = world(on)

  await $.turn.start({ text: 'go', turnId: 'turn-1' })
  await $.tool.call({ tool: 'Write', file_path: `${CWD}/src/a.ts`, content: 'a' })
  await end($, 84)

  expect(seen.played).toEqual(['afplay /System/Library/Sounds/Glass.aiff'])
  expect(seen.toasts).toEqual(['Done in 1m 24s, 1 file changed: src/a.ts'])
})

test('a task of 20 seconds or less, an interrupted one and a subagent turn stay quiet', async ($, on) => {
  const seen = world(on)

  await end($, 20)
  await end($, 90, 'aborted')
  await end($, 90, 'answer', 'agent-1')

  expect(seen.played).toEqual([])
  expect(seen.toasts).toEqual([])
})

test('/tim-after changes the 20, keeps it, and 0 means every task', async ($, on) => {
  const seen = world(on)

  expect((await run($, 'tim-after', '45')).text).toBe('The done sound now plays after tasks longer than 45s.')
  await end($, 30)
  expect(seen.toasts).toEqual([])
  await end($, 46)
  expect(seen.toasts).toEqual(['Done in 46s, no files changed'])

  expect((await run($, 'tim-after', 'soon')).text).toContain('is not a number of seconds')
  expect((await run($, 'tim-after')).text).toContain('plays after 45s')
  expect((await run($, 'tim-after', '0')).text).toBe('The done sound now plays after every task.')
  await end($, 1)
  expect(seen.toasts).toHaveLength(2)
})

test('a permission prompt plays the need-you sound and says what is asked', async ($, on) => {
  const seen = world(on)

  await $.classic.PermissionRequest({ tool_name: 'Bash', tool_input: { command: 'curl -sI https://example.com' } })
  await $.classic.PermissionRequest({ tool_name: 'AskUserQuestion', tool_input: {} })
  await settle()

  expect(seen.played).toEqual([
    'afplay /System/Library/Sounds/Funk.aiff',
    'afplay /System/Library/Sounds/Funk.aiff',
  ])
  expect(seen.toasts).toEqual([
    'Need your OK: Bash curl -sI https://example.com',
    'Claude has a question for you',
  ])
})

test('a task that ends on an error plays the oops sound and says so', async ($, on) => {
  const seen = world(on)

  await end($, 62, 'error')

  expect(seen.played).toEqual(['afplay /System/Library/Sounds/Basso.aiff'])
  expect(seen.toasts).toEqual(['Oops, an error ended the task after 1m 2s'])
})

test('a task the model refused plays the oops sound and says so', async ($, on) => {
  const seen = world(on)

  await $.turn.complete({
    answer: '',
    durationMs: 5000,
    isAborted: false,
    turnId: 'turn-1',
    reason: 'refusal',
    refusal: { category: null, explanation: null },
  })
  await settle()

  expect(seen.played).toEqual(['afplay /System/Library/Sounds/Basso.aiff'])
  expect(seen.toasts).toEqual(['Oops, the model refused after 5s'])
})

test('/tim-test oops plays the oops sound and shows the failure pop-up', async ($, on) => {
  const seen = world(on)

  expect((await run($, 'tim-test', 'oops')).text).toBe('Played /System/Library/Sounds/Basso.aiff')
  expect(seen.toasts).toEqual(['Oops, an error ended the task after 0s'])
  expect((await run($, 'tim-test', 'loud')).text).toContain('is not a test')
  expect(seen.played).toHaveLength(1)
})

test('a wav file in the sounds folder is played in place of the system sound', async ($, on) => {
  const seen = world(on, {}, ['done.wav'])

  await end($, 30)
  await end($, 30, 'error')

  expect(seen.played[0]).toMatch(/^afplay .*\/sounds\/done\.wav$/)
  expect(seen.played[1]).toBe('afplay /System/Library/Sounds/Basso.aiff')
})

test('/tim-mute silences the sounds, keeps the pop-ups, and /tim-test still plays', async ($, on) => {
  const seen = world(on)

  expect((await run($, 'tim-mute')).text).toContain('Sounds are off')
  await end($, 30)
  await end($, 30, 'error')
  expect(seen.played).toEqual([])
  expect(seen.toasts).toHaveLength(2)

  expect((await run($, 'tim-test')).text).toBe('Played /System/Library/Sounds/Glass.aiff')
  expect((await run($, 'tim-mute')).text).toBe('Sounds are back on.')
  await end($, 30)
  expect(seen.played).toHaveLength(2)
})
