import type { CheckId, LedgerEvent } from './events.ts'
import type { CheckRecord, LedgerState } from '../../types/index.d.ts'

export type CheckStatus =
  | 'NOT RUN'
  | 'RUNNING'
  | 'PASS'
  | 'FAIL'
  | 'STALE'
  | 'ERROR'
  | 'NOT CONFIGURED'
  | 'UNKNOWN'

export type { CheckRecord, LedgerState }

// Raise this whenever LedgerState or CheckRecord changes shape. The session
// keeps the ledger across plugin reloads, so new code can be handed a
// ledger that older code wrote.
export const LEDGER_VERSION = 1

// The stored ledger if this version wrote it, otherwise an empty one.
export function compatible(stored: unknown): LedgerState {
  return typeof stored === 'object' &&
    stored !== null &&
    (stored as LedgerState).version === LEDGER_VERSION
    ? (stored as LedgerState)
    : initialState()
}

export function initialState(): LedgerState {
  return {
    version: LEDGER_VERSION,
    scope: null,
    currentFingerprint: null,
    untrackedPaths: [],
    currentTree: null,
    currentFiles: {},
    snapshotError: null,
    checks: {},
    unconfigured: {},
  }
}

// Paths whose content differs between two snapshots, or that only one has.
function changedPaths(
  before: Record<string, string>,
  after: Record<string, string>,
): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (path) => before[path] !== after[path],
  )
}

// The record without `key`. The state is stored as JSON, which has no
// undefined, so a cleared entry is left out and not set to undefined.
function without<Value>(
  record: Partial<Record<CheckId, Value>>,
  key: CheckId,
): Partial<Record<CheckId, Value>> {
  return Object.fromEntries(
    Object.entries(record).filter(([name]) => name !== key),
  )
}

export function applyEvent(
  state: LedgerState,
  event: LedgerEvent,
): LedgerState {
  switch (event.type) {
    case 'snapshot.observed':
      return {
        ...state,
        scope: event.scope,
        currentFingerprint: event.fingerprint,
        untrackedPaths: event.untrackedPaths,
        currentTree: event.tree,
        currentFiles: event.files,
        snapshotError: null,
      }

    case 'snapshot.failed':
      return {
        ...state,
        currentFingerprint: null,
        untrackedPaths: [],
        currentTree: null,
        currentFiles: {},
        snapshotError: event.message,
      }

    case 'check.unconfigured':
      return {
        ...state,
        checks: without(state.checks, event.checkId),
        unconfigured: {
          ...state.unconfigured,
          [event.checkId]: event.fingerprint,
        },
      }

    case 'check.started':
      return {
        ...state,
        unconfigured: without(state.unconfigured, event.checkId),
        checks: {
          ...state.checks,
          [event.checkId]: {
            phase: 'running',
            fingerprint: event.fingerprint,
            tree: event.tree,
            files: event.files,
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
        currentTree: event.tree,
        currentFiles: event.files,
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
            pathsChangedDuringRun: changedPaths(previous.files, event.files),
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

  if (state.unconfigured[checkId] === state.currentFingerprint) {
    return 'NOT CONFIGURED'
  }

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

export interface StaleReason {
  paths: string[]
  treeChanged: boolean
}

export function staleReasonOf(
  state: LedgerState,
  checkId: CheckId,
): StaleReason | null {
  const record = state.checks[checkId]

  if (!record || statusOf(state, checkId) !== 'STALE') return null

  const paths = new Set([
    ...(record.pathsChangedDuringRun ?? []),
    ...changedPaths(record.files, state.currentFiles),
  ])

  return {
    paths: [...paths].sort(),
    treeChanged: record.tree !== state.currentTree,
  }
}
