import { describe, expect, it } from 'vitest'
import {
  applyEvent,
  compatible,
  initialState,
  staleReasonOf,
  statusOf,
  type LedgerState,
} from '../src/core/verification-state.ts'

describe('verification state', () => {
  it('does not claim verification before a snapshot exists', () => {
    expect(statusOf(initialState(), 'tests')).toBe('UNKNOWN')
  })

  it('marks an unchanged successful check PASS, then STALE', () => {
    let state = applyEvent(initialState(), {
      type: 'snapshot.observed',
      scope: '/fixture/project',
      fingerprint: 'snapshot-a',
      untrackedPaths: [],
      tree: 'tree-a',
      files: {},
    })

    expect(statusOf(state, 'tests')).toBe('NOT RUN')

    state = applyEvent(state, {
      type: 'check.started',
      checkId: 'tests',
      fingerprint: 'snapshot-a',
      tree: 'tree-a',
      files: {},
      startedAt: 1000,
    })

    expect(statusOf(state, 'tests')).toBe('RUNNING')

    state = applyEvent(state, {
      type: 'check.finished',
      checkId: 'tests',
      fingerprintAfter: 'snapshot-a',
      untrackedPaths: [],
      tree: 'tree-a',
      files: {},
      exitCode: 0,
      outputTail: [],
      finishedAt: 2000,
    })

    expect(statusOf(state, 'tests')).toBe('PASS')

    state = applyEvent(state, {
      type: 'snapshot.observed',
      scope: '/fixture/project',
      fingerprint: 'snapshot-b',
      untrackedPaths: [],
      tree: 'tree-a',
      files: {},
    })

    expect(statusOf(state, 'tests')).toBe('STALE')
  })

  it('keeps the untracked paths of the latest snapshot', () => {
    let state = applyEvent(initialState(), {
      type: 'snapshot.observed',
      scope: '/fixture/project',
      fingerprint: 'snapshot-a',
      untrackedPaths: ['notes.md'],
      tree: 'tree-a',
      files: {},
    })

    expect(state.untrackedPaths).toEqual(['notes.md'])
    expect(state.scope).toBe('/fixture/project')

    state = applyEvent(state, {
      type: 'snapshot.failed',
      message: 'git failed',
    })

    expect(state.untrackedPaths).toEqual([])
    expect(state.scope).toBe('/fixture/project')
  })

  it('does not pass a check whose files changed during execution', () => {
    let state = applyEvent(initialState(), {
      type: 'check.started',
      checkId: 'tests',
      fingerprint: 'snapshot-a',
      tree: 'tree-a',
      files: {},
      startedAt: 1000,
    })

    state = applyEvent(state, {
      type: 'check.finished',
      checkId: 'tests',
      fingerprintAfter: 'snapshot-b',
      untrackedPaths: [],
      tree: 'tree-a',
      files: {},
      exitCode: 0,
      outputTail: [],
      finishedAt: 2000,
    })

    expect(statusOf(state, 'tests')).toBe('STALE')
  })

  function checked(
    during: Record<string, string>,
    after: Record<string, string>,
    tree = 'tree-a',
  ): LedgerState {
    let state = applyEvent(initialState(), {
      type: 'check.started',
      checkId: 'tests',
      fingerprint: 'snapshot-a',
      tree: 'tree-a',
      files: { 'kept.ts': '1', 'edited.ts': '1', 'reverted.ts': '1' },
      startedAt: 1000,
    })

    state = applyEvent(state, {
      type: 'check.finished',
      checkId: 'tests',
      fingerprintAfter: 'snapshot-b',
      untrackedPaths: [],
      tree: 'tree-a',
      files: during,
      exitCode: 0,
      outputTail: [],
      finishedAt: 2000,
    })

    return applyEvent(state, {
      type: 'snapshot.observed',
      scope: '/fixture/project',
      fingerprint: 'snapshot-c',
      untrackedPaths: [],
      tree,
      files: after,
    })
  }

  it('names the files that changed since a stale check started', () => {
    const state = checked(
      { 'kept.ts': '1', 'edited.ts': '1', 'reverted.ts': '1' },
      { 'kept.ts': '1', 'edited.ts': '2', 'added.ts': '1' },
    )

    expect(staleReasonOf(state, 'tests')).toEqual({
      paths: ['added.ts', 'edited.ts', 'reverted.ts'],
      treeChanged: false,
    })
  })

  it('keeps a file that changed during the run and was put back', () => {
    const start = { 'kept.ts': '1', 'edited.ts': '1', 'reverted.ts': '1' }
    const state = checked({ ...start, 'edited.ts': '2' }, start)

    expect(staleReasonOf(state, 'tests')).toEqual({
      paths: ['edited.ts'],
      treeChanged: false,
    })
  })

  it('reports a change to the committed tree', () => {
    const start = { 'kept.ts': '1', 'edited.ts': '1', 'reverted.ts': '1' }

    expect(staleReasonOf(checked(start, start, 'tree-b'), 'tests')).toEqual({
      paths: [],
      treeChanged: true,
    })
  })

  it('gives no stale reason for a check that is not stale', () => {
    expect(staleReasonOf(initialState(), 'tests')).toBeNull()
  })

  it('shows a check with no script as NOT CONFIGURED until the tree changes', () => {
    let state = applyEvent(initialState(), {
      type: 'snapshot.observed',
      scope: '/fixture/project',
      fingerprint: 'snapshot-a',
      untrackedPaths: [],
      tree: 'tree-a',
      files: {},
    })

    state = applyEvent(state, {
      type: 'check.unconfigured',
      checkId: 'lint',
      fingerprint: 'snapshot-a',
    })

    expect(statusOf(state, 'lint')).toBe('NOT CONFIGURED')
    expect(staleReasonOf(state, 'lint')).toBeNull()

    state = applyEvent(state, {
      type: 'snapshot.observed',
      scope: '/fixture/project',
      fingerprint: 'snapshot-b',
      untrackedPaths: [],
      tree: 'tree-a',
      files: { 'package.json': '1' },
    })

    expect(statusOf(state, 'lint')).toBe('NOT RUN')
  })

  it('stays plain JSON data through every event', () => {
    let state = applyEvent(initialState(), {
      type: 'check.unconfigured',
      checkId: 'lint',
      fingerprint: 'snapshot-a',
    })

    expect(JSON.parse(JSON.stringify(state))).toStrictEqual(state)

    state = applyEvent(state, {
      type: 'check.started',
      checkId: 'lint',
      fingerprint: 'snapshot-a',
      tree: 'tree-a',
      files: {},
      startedAt: 1000,
    })

    expect(JSON.parse(JSON.stringify(state))).toStrictEqual(state)
    expect(state.unconfigured).toStrictEqual({})

    state = applyEvent(state, {
      type: 'check.unconfigured',
      checkId: 'lint',
      fingerprint: 'snapshot-a',
    })

    expect(JSON.parse(JSON.stringify(state))).toStrictEqual(state)
    expect(state.checks).toStrictEqual({})
  })

  it('keeps a stored ledger of the current shape', () => {
    const stored = { ...initialState(), scope: '/fixture/project' }

    expect(compatible(stored)).toBe(stored)
  })

  it('replaces a stored ledger of another shape with an empty one', () => {
    const old = { currentFingerprint: 'old', snapshotError: null, checks: {} }

    expect(compatible(old)).toEqual(initialState())
    expect(compatible({ ...initialState(), version: 0 })).toEqual(initialState())
    expect(compatible(null)).toEqual(initialState())
  })
})
