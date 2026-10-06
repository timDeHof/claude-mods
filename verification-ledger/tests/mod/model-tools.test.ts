import { expect, test } from 'claude-code/testing'

const STATUS = 'mcp__verification-ledger__status'
const RUN = 'mcp__verification-ledger__run'

const ok = (stdout: string) => ({
  value: { stdout, stderr: '', exitCode: 0 },
})

// Stands in for the engine: a clean repository at /fixture/project whose
// tracked diff the test controls.
function fakeRepository(on: Parameters<Parameters<typeof test>[1]>[1]) {
  const world = {
    diff: '',
    snapshots: 0,
    gitRuns: 0,
    commands: [] as string[][],
    permission: 'allow' as 'allow' | 'ask' | 'deny',
    checked: [] as unknown[],
  }

  // The engine's permission decision for a tool call, as settings give it.
  on('tool.check', ($, e) => {
    world.checked.push({ tool: e.tool, input: e.input })

    return { decision: world.permission }
  })

  on('session.cwd', () => ({ value: '/fixture/project' }))
  on('clock.now', () => ({ value: 1000 }))

  on('fs.exists', ($, e) => ({
    value: e.path === '/fixture/project/package.json',
  }))

  on('fs.read', () => ({
    value: JSON.stringify({
      scripts: { typecheck: 'tsc', test: 'vitest', lint: 'oxlint' },
    }),
  }))

  on('process.run', ($, e) => {
    if (e.argv[0] !== 'git') {
      world.commands.push([...e.argv])
      return ok('')
    }

    world.gitRuns += 1

    if (e.argv.includes('--show-toplevel')) return ok('/fixture/project\n')
    if (e.argv.includes('--show-prefix')) return ok('\n')
    if (e.argv.includes('rev-parse')) return ok(`${'a'.repeat(40)}\n`)

    if (e.argv.includes('diff')) {
      world.snapshots += 1
      return ok(world.diff)
    }

    return ok('')
  })

  return world
}

test('the model is offered a status tool and a run tool', async ($, on) => {
  const offered: Record<string, string> = {}

  on('tool.register', ($, e) => {
    offered[e.name] = e.description

    return { value: { tool: `mcp__verification-ledger__${e.name}` } }
  })

  on('command.register', ($, e) => ({ value: { command: e.name } }))
  on('session.start', ($, e) => ({ cwd: e.cwd }))

  await $.session.start({ cwd: '/fixture/project' })

  expect(Object.keys(offered).sort()).toEqual(['run', 'status'])
  expect(offered.status).toContain('Only PASS is evidence')
})

test('the run tool runs the checks and reports each status', async ($, on) => {
  const world = fakeRepository(on)

  const ran = await $.tool.call({ tool: RUN })

  expect(world.commands).toEqual([
    ['npm', 'run', 'typecheck'],
    ['npm', 'run', 'test'],
    ['npm', 'run', 'lint'],
  ])
  expect(ran.result).toContain('Typecheck    PASS')
  expect(ran.result).toContain('Tests        PASS')
  expect(ran.result).toContain('Lint         PASS')
})

test('the run tool runs only the checks it is given', async ($, on) => {
  const world = fakeRepository(on)

  const ran = await $.tool.call({ tool: RUN, checks: ['lint'] })

  expect(world.commands).toEqual([['npm', 'run', 'lint']])
  expect(ran.result).toContain('Tests        NOT RUN')
})

test('the status tool reports a check as stale after the tree changes', async ($, on) => {
  const world = fakeRepository(on)

  await $.tool.call({ tool: RUN })
  world.diff = 'diff --git a/src/a.ts b/src/a.ts\n+2\n'

  const status = await $.tool.call({ tool: STATUS })

  expect(status.result).toContain('Tests        STALE')
  expect(status.result).toContain('  src/a.ts')
})

test('the run tool asks the engine for permission and runs nothing without it', async ($, on) => {
  const world = fakeRepository(on)
  world.permission = 'ask'

  const ran = await $.tool.call({ tool: RUN, checks: ['lint'] })

  expect(world.checked).toEqual([{ tool: RUN, input: { checks: ['lint'] } }])
  expect(world.commands).toEqual([])
  expect(world.gitRuns).toBe(0)
  expect(ran.result).toBeUndefined()
  expect(JSON.stringify(ran)).toContain('mcp__verification-ledger__run')
})

test('the run tool runs nothing when permission is denied', async ($, on) => {
  const world = fakeRepository(on)
  world.permission = 'deny'

  await $.tool.call({ tool: RUN })

  expect(world.commands).toEqual([])
  expect(world.gitRuns).toBe(0)
})

test('the status tool runs no Git before the person has asked for a snapshot', async ($, on) => {
  const world = fakeRepository(on)
  world.permission = 'ask'

  const status = await $.tool.call({ tool: STATUS })

  expect(world.gitRuns).toBe(0)
  expect(world.commands).toEqual([])
  expect(status.result).toContain('Tests        UNKNOWN')
  expect(status.result).toContain('No snapshot has been taken')
})

test('the status tool refreshes only the directory already asked for', async ($, on) => {
  const world = fakeRepository(on)

  await $.command.run({ command: 'verify-snapshot', args: '' })
  world.permission = 'ask'
  const before = world.snapshots

  const status = await $.tool.call({ tool: STATUS })

  expect(world.snapshots).toBe(before + 1)
  expect(world.commands).toEqual([])
  expect(status.result).toContain('Scope: /fixture/project')
})
