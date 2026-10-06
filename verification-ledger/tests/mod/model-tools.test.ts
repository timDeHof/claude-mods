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
    cwd: '/fixture/project',
    session: 'session-one',
    packages: new Set(['/fixture/project', '/elsewhere/untrusted']),
    commands: [] as string[][],
    directories: [] as Array<string | undefined>,
    permission: 'allow' as 'allow' | 'ask' | 'deny',
    checked: [] as unknown[],
  }

  // The engine's permission decision for a tool call, as settings give it.
  on('tool.check', ($, e) => {
    world.checked.push({ tool: e.tool, input: e.input })

    return { decision: world.permission }
  })

  on('session.cwd', () => ({ value: world.cwd }))
  on('session.id', () => ({ value: world.session }))
  on('clock.now', () => ({ value: 1000 }))

  on('fs.exists', ($, e) => ({
    value: [...world.packages].some(
      (directory) => e.path === `${directory}/package.json`,
    ),
  }))

  on('fs.read', () => ({
    value: JSON.stringify({
      scripts: { typecheck: 'tsc', test: 'vitest', lint: 'oxlint' },
    }),
  }))

  on('process.run', ($, e) => {
    if (e.argv[0] !== 'git') {
      world.commands.push([...e.argv])
      world.directories.push(e.init?.cwd)
      return ok('')
    }

    world.gitRuns += 1
    world.directories.push(e.init?.cwd)

    if (e.argv.includes('--show-toplevel')) {
      return ok(
        e.init?.cwd?.startsWith('/elsewhere')
          ? '/elsewhere/untrusted\n'
          : '/fixture/project\n',
      )
    }

    if (e.argv.includes('--show-prefix')) {
      return ok(
        `${(e.init?.cwd ?? '').replace(/^\/(fixture\/project|elsewhere\/untrusted)\/?/, '')}\n`,
      )
    }

    if (e.argv.includes('rev-parse')) return ok(`${'a'.repeat(40)}\n`)

    if (e.argv.includes('diff')) {
      world.snapshots += 1
      return ok(world.diff)
    }

    return ok('')
  })

  return world
}

// The person runs a verify command in the fixture project, which is what
// makes it a directory the tools may work in. Counters start over after.
async function personAsks(
  $: Parameters<Parameters<typeof test>[1]>[0],
  world: ReturnType<typeof fakeRepository>,
) {
  await $.command.run({
    command: 'verify-snapshot',
    args: '',
    origin: { kind: 'composer' },
  })

  world.snapshots = 0
  world.gitRuns = 0
  world.commands.length = 0
  world.directories.length = 0
  world.checked.length = 0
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
  await personAsks($, world)

  const ran = await $.tool.call({ tool: RUN })

  expect(world.checked).toEqual([{ tool: RUN, input: {} }])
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
  await personAsks($, world)

  const ran = await $.tool.call({ tool: RUN, checks: ['lint'] })

  expect(world.checked).toEqual([{ tool: RUN, input: { checks: ['lint'] } }])
  expect(world.commands).toEqual([['npm', 'run', 'lint']])
  expect(ran.result).toContain('Tests        NOT RUN')
})

test('the run tool runs nothing while the engine would ask', async ($, on) => {
  const world = fakeRepository(on)
  await personAsks($, world)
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
  await personAsks($, world)
  world.permission = 'deny'

  await $.tool.call({ tool: RUN })

  expect(world.commands).toEqual([])
  expect(world.gitRuns).toBe(0)
})

for (const checks of [['lint tests'], ['lint', 'build'], 'tests', [7], {}]) {
  test(`the run tool refuses the input ${JSON.stringify(checks)} without asking or running`, async ($, on) => {
    const world = fakeRepository(on)
    await personAsks($, world)

    const ran = await $.tool.call({ tool: RUN, checks } as never)

    expect(world.checked).toEqual([])
    expect(world.commands).toEqual([])
    expect(world.gitRuns).toBe(0)
    expect(ran.result).toBeUndefined()
  })
}

test('the run tool runs nothing before the person has run a verify command', async ($, on) => {
  const world = fakeRepository(on)

  const ran = await $.tool.call({ tool: RUN })

  expect(world.checked).toEqual([])
  expect(world.commands).toEqual([])
  expect(world.gitRuns).toBe(0)
  expect(JSON.stringify(ran)).toContain('/verify-run')
})

test('the run tool stays in the directory the person asked for', async ($, on) => {
  const world = fakeRepository(on)
  await personAsks($, world)
  world.cwd = '/elsewhere/untrusted'

  await $.tool.call({ tool: RUN, checks: ['tests'] })

  expect(world.commands).toEqual([['npm', 'run', 'test']])
  expect([...new Set(world.directories)]).toEqual(['/fixture/project'])

  world.directories.length = 0
  const status = await $.tool.call({ tool: STATUS })

  expect(status.result).toContain('Scope: /fixture/project')
  expect([...new Set(world.directories)]).toEqual(['/fixture/project'])
})

test('the status tool reports a check as stale after the tree changes', async ($, on) => {
  const world = fakeRepository(on)
  await personAsks($, world)

  await $.tool.call({ tool: RUN })
  world.diff = 'diff --git a/src/a.ts b/src/a.ts\n+2\n'

  const status = await $.tool.call({ tool: STATUS })

  expect(status.result).toContain('Tests        STALE')
  expect(status.result).toContain('  src/a.ts')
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
  await personAsks($, world)
  world.permission = 'ask'

  const status = await $.tool.call({ tool: STATUS })

  expect(world.snapshots).toBe(1)
  expect(world.commands).toEqual([])
  expect(status.result).toContain('Scope: /fixture/project')
})

test('a verify command the person did not type opens no directory to the run tool', async ($, on) => {
  const world = fakeRepository(on)

  await $.command.run({
    command: 'verify-snapshot',
    args: '',
    origin: { kind: 'peer' },
  })

  const ran = await $.tool.call({ tool: RUN })

  expect(world.checked).toEqual([])
  expect(world.commands).toEqual([])
  expect(JSON.stringify(ran)).toContain('/verify-run')
})

test('a verify command the person did not type does not move the run tool', async ($, on) => {
  const world = fakeRepository(on)
  await personAsks($, world)
  world.cwd = '/elsewhere/untrusted'

  await $.command.run({
    command: 'verify-snapshot',
    args: '',
    origin: { kind: 'peer' },
  })

  world.directories.length = 0
  await $.tool.call({ tool: RUN, checks: ['tests'] })

  expect(world.commands).toEqual([['npm', 'run', 'test']])
  expect([...new Set(world.directories)]).toEqual(['/fixture/project'])
})

test('the run tool does not climb to a package above the one the person asked for', async ($, on) => {
  const world = fakeRepository(on)
  world.packages.add('/fixture/project/packages/app')
  world.cwd = '/fixture/project/packages/app'
  await personAsks($, world)
  world.packages.delete('/fixture/project/packages/app')

  const ran = await $.tool.call({ tool: RUN, checks: ['tests'] })

  expect(world.commands).toEqual([])
  expect([...new Set(world.directories)]).toEqual([
    '/fixture/project/packages/app',
  ])
  expect(ran.result).toContain('Tests        ERROR')

  world.directories.length = 0
  world.packages.add('/fixture/project/packages/app')
  await $.tool.call({ tool: RUN, checks: ['tests'] })

  expect(world.commands).toEqual([['npm', 'run', 'test']])
  expect([...new Set(world.directories)]).toEqual([
    '/fixture/project/packages/app',
  ])
})

test('a directory approved in one session is not open to the run tool in another', async ($, on) => {
  const world = fakeRepository(on)
  await personAsks($, world)
  world.session = 'session-two'

  const ran = await $.tool.call({ tool: RUN })

  expect(world.checked).toEqual([])
  expect(world.commands).toEqual([])
  expect(world.gitRuns).toBe(0)
  expect(JSON.stringify(ran)).toContain('/verify-run')
})
