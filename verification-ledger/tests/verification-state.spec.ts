import { describe, expect, it } from 'vitest'
import {
  applyEvent,
  initialState,
  statusOf,
} from '../src/core/verification-state.ts'

describe('verification state', () => {
  it('does not claim verification before a snapshot exists', () => {
    expect(statusOf(initialState(), 'tests')).toBe('UNKNOWN')
  })

  it('marks an unchanged successful check PASS, then STALE', () => {
    let state = applyEvent(initialState(), {
      type: 'snapshot.observed',
      fingerprint: 'snapshot-a',
      untrackedPaths: [],
    })

    expect(statusOf(state, 'tests')).toBe('NOT RUN')

    state = applyEvent(state, {
      type: 'check.started',
      checkId: 'tests',
      fingerprint: 'snapshot-a',
      startedAt: 1000,
    })

    expect(statusOf(state, 'tests')).toBe('RUNNING')

    state = applyEvent(state, {
      type: 'check.finished',
      checkId: 'tests',
      fingerprintAfter: 'snapshot-a',
      untrackedPaths: [],
      exitCode: 0,
      outputTail: [],
      finishedAt: 2000,
    })

    expect(statusOf(state, 'tests')).toBe('PASS')

    state = applyEvent(state, {
      type: 'snapshot.observed',
      fingerprint: 'snapshot-b',
      untrackedPaths: [],
    })

    expect(statusOf(state, 'tests')).toBe('STALE')
  })

  it('keeps the untracked paths of the latest snapshot', () => {
    let state = applyEvent(initialState(), {
      type: 'snapshot.observed',
      fingerprint: 'snapshot-a',
      untrackedPaths: ['notes.md'],
    })

    expect(state.untrackedPaths).toEqual(['notes.md'])

    state = applyEvent(state, {
      type: 'snapshot.failed',
      message: 'git failed',
    })

    expect(state.untrackedPaths).toEqual([])
  })

  it('does not pass a check whose files changed during execution', () => {
    let state = applyEvent(initialState(), {
      type: 'check.started',
      checkId: 'tests',
      fingerprint: 'snapshot-a',
      startedAt: 1000,
    })

    state = applyEvent(state, {
      type: 'check.finished',
      checkId: 'tests',
      fingerprintAfter: 'snapshot-b',
      untrackedPaths: [],
      exitCode: 0,
      outputTail: [],
      finishedAt: 2000,
    })

    expect(statusOf(state, 'tests')).toBe('STALE')
  })
})
