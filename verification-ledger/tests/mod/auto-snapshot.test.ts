import { expect, test } from 'claude-code/testing'

const ok = (stdout: string) => ({
  value: { stdout, stderr: '', exitCode: 0 },
})

// Stands in for the engine: a clean repository at /fixture/project whose
// tracked diff and tool answers the test controls.
function fakeRepository(on: Parameters<Parameters<typeof test>[1]>[1]) {
  const world = {
    diff: '',
    snapshots: 0,
    cwd: '/fixture/project',
    gitDirectories: [] as Array<string | undefined>,
  }

  on('session.cwd', () => ({ value: world.cwd }))
  on('clock.now', () => ({ value: 1000 }))

  on('fs.read', () => ({
    value: JSON.stringify({
      scripts: { typecheck: 'tsc', test: 'vitest', lint: 'oxlint' },
    }),
  }))
  on('fs.exists', ($, e) => ({
    value: e.path === '/fixture/project/package.json',
  }))

  on('process.run', ($, e) => {
    if (e.argv[0] !== 'git') return ok('')

    world.gitDirectories.push(e.init?.cwd)

    if (e.argv.includes('--show-toplevel')) return ok('/fixture/project\n')
    if (e.argv.includes('--show-prefix')) return ok('\n')
    if (e.argv.includes('rev-parse')) return ok(`${'a'.repeat(40)}\n`)

    if (e.argv.includes('diff')) {
      world.snapshots += 1
      return ok(world.diff)
    }

    return ok('')
  })

  on('tool.call', { tool: 'Edit' }, () => ({ result: {}, text: 'edited' }))

  on('tool.call', { tool: 'Read' }, () => ({
    result: {},
    text: 'read',
    isReadOnly: true,
  }))

  return world
}

const edit = {
  tool: 'Edit',
  file_path: '/fixture/project/src/a.ts',
  old_string: '1',
  new_string: '2',
} as const

test('an edit marks passed checks stale without a command', async ($, on) => {
  const world = fakeRepository(on)

  const ran = await $.command.run({ command: 'verify-run', args: '' })
  expect(ran.text).toContain('Tests        PASS')

  world.diff = 'diff --git a/src/a.ts b/src/a.ts\n+2\n'
  await $.tool.call(edit)

  const summary = await $.command.run({ command: 'verify-summary', args: '' })
  expect(summary.text).toContain('Tests        STALE')
  expect(summary.text).toContain('  src/a.ts')
})

test('a read-only tool call does not collect a snapshot', async ($, on) => {
  const world = fakeRepository(on)

  await $.command.run({ command: 'verify-snapshot', args: '' })
  const before = world.snapshots

  await $.tool.call({ tool: 'Read', file_path: '/fixture/project/src/a.ts' })

  expect(world.snapshots).toBe(before)
})

test('an edit collects a snapshot once one has been asked for', async ($, on) => {
  const world = fakeRepository(on)

  await $.command.run({ command: 'verify-snapshot', args: '' })
  const before = world.snapshots

  await $.tool.call(edit)

  expect(world.snapshots).toBe(before + 1)
})

test('an automatic snapshot stays in the directory that was asked for', async ($, on) => {
  const world = fakeRepository(on)

  await $.command.run({ command: 'verify-snapshot', args: '' })

  world.cwd = '/elsewhere/untrusted'
  world.gitDirectories.length = 0

  await $.tool.call(edit)

  expect(world.gitDirectories.length).toBeGreaterThan(0)
  expect([...new Set(world.gitDirectories)]).toEqual(['/fixture/project'])
})

test('the ledger is written to session state, where a reload keeps it', async ($, on) => {
  fakeRepository(on)

  let written: any

  on('state.set', ($, e, next) => {
    if (e.plugin === 'verification-ledger' && e.key === 'ledger') {
      written = e.value
    }

    return next(e)
  })

  await $.command.run({ command: 'verify-run', args: '' })

  expect(written.currentFingerprint).toMatch(/^[a-f0-9]{64}$/)
  expect(written.checks.tests.exitCode).toBe(0)
})

test('a ledger saved by an older version is discarded, not read', async ($, on) => {
  on('state.get', () => ({
    value: {
      value: { currentFingerprint: 'old', snapshotError: null, checks: {} },
      version: 3,
    },
  }))

  const summary = await $.command.run({ command: 'verify-summary', args: '' })

  expect(summary.text).toContain('Tests        UNKNOWN')
})
