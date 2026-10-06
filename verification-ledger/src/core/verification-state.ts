import type { CheckId, LedgerEvent } from './events.ts'

export type CheckStatus =
  | 'NOT RUN'
  | 'RUNNING'
  | 'PASS'
  | 'FAIL'
  | 'STALE'
  | 'ERROR'
  | 'UNKNOWN'

export interface CheckRecord {
  phase: 'running' | 'finished' | 'error'
  fingerprint: string
  startedAt: number
  finishedAt?: number
  exitCode?: number
  outputTail?: string[]
  changedDuringRun?: boolean
  error?: string
}

export interface LedgerState {
  currentFingerprint: string | null
  untrackedPaths: string[]
  snapshotError: string | null
  checks: Partial<Record<CheckId, CheckRecord>>
}

export function initialState(): LedgerState {
  return {
    currentFingerprint: null,
    untrackedPaths: [],
    snapshotError: null,
    checks: {},
  }
}

export function applyEvent(
  state: LedgerState,
  event: LedgerEvent,
): LedgerState {
  switch (event.type) {
    case 'snapshot.observed':
      return {
        ...state,
        currentFingerprint: event.fingerprint,
        untrackedPaths: event.untrackedPaths,
        snapshotError: null,
      }

    case 'snapshot.failed':
      return {
        ...state,
        currentFingerprint: null,
        untrackedPaths: [],
        snapshotError: event.message,
      }

    case 'check.started':
      return {
        ...state,
        checks: {
          ...state.checks,
          [event.checkId]: {
            phase: 'running',
            fingerprint: event.fingerprint,
            startedAt: event.startedAt,
          },
        },
      }

    case 'check.finished': {
      const previous = state.checks[event.checkId]

      if (!previous || previous.phase !== 'running') {
        throw new Error(`Check ${event.checkId} was not running`)
      }

      return {
        ...state,
        currentFingerprint: event.fingerprintAfter,
        untrackedPaths: event.untrackedPaths,
        snapshotError: null,
        checks: {
          ...state.checks,
          [event.checkId]: {
            ...previous,
            phase: 'finished',
            exitCode: event.exitCode,
            outputTail: event.outputTail,
            finishedAt: event.finishedAt,
            changedDuringRun:
              previous.fingerprint !== event.fingerprintAfter,
          },
        },
      }
    }

    case 'check.errored': {
      const previous = state.checks[event.checkId]

      if (!previous || previous.phase !== 'running') {
        throw new Error(`Check ${event.checkId} was not running`)
      }

      return {
        ...state,
        checks: {
          ...state.checks,
          [event.checkId]: {
            ...previous,
            phase: 'error',
            error: event.message,
            finishedAt: event.finishedAt,
          },
        },
      }
    }
  }
}

export function statusOf(
  state: LedgerState,
  checkId: CheckId,
): CheckStatus {
  const record = state.checks[checkId]

  if (record?.phase === 'running') return 'RUNNING'
  if (!state.currentFingerprint || state.snapshotError) return 'UNKNOWN'
  if (!record) return 'NOT RUN'
  if (record.phase === 'error') return 'ERROR'

  if (
    record.changedDuringRun ||
    record.fingerprint !== state.currentFingerprint
  ) {
    return 'STALE'
  }

  return record.exitCode === 0 ? 'PASS' : 'FAIL'
}
