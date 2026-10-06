import type { CheckId, LedgerEvent } from './events.ts'

export type CheckStatus =
  | 'NOT RUN'
  | 'RUNNING'
  | 'PASS'
  | 'FAIL'
  | 'STALE'
  | 'ERROR'
  | 'NOT CONFIGURED'
  | 'UNKNOWN'

export interface CheckRecord {
  phase: 'running' | 'finished' | 'error'
  fingerprint: string
  tree: string
  files: Record<string, string>
  startedAt: number
  finishedAt?: number
  exitCode?: number
  outputTail?: string[]
  changedDuringRun?: boolean
  pathsChangedDuringRun?: string[]
  error?: string
}

export interface LedgerState {
  // The directory the latest snapshot covered. A failed snapshot keeps it,
  // so the next one is taken in the same place.
  scope: string | null
  currentFingerprint: string | null
  untrackedPaths: string[]
  currentTree: string | null
  currentFiles: Record<string, string>
  snapshotError: string | null
  checks: Partial<Record<CheckId, CheckRecord>>
  // The fingerprint at which a check was found to have no script.
  unconfigured: Partial<Record<CheckId, string>>
}

export function initialState(): LedgerState {
  return {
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
        checks: { ...state.checks, [event.checkId]: undefined },
        unconfigured: {
          ...state.unconfigured,
          [event.checkId]: event.fingerprint,
        },
      }

    case 'check.started':
      return {
        ...state,
        unconfigured: { ...state.unconfigured, [event.checkId]: undefined },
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
