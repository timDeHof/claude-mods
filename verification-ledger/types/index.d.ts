// The contract for what this plugin keeps in `$.state`. `claude plugin
// validate` reads this file on its own, so the types are written here and
// src/core re-exports them.

export type CheckId = 'typecheck' | 'tests' | 'lint'

export type CheckRecord = {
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

export type LedgerState = {
  // The shape this ledger was written in: LEDGER_VERSION at the time.
  version: number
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

declare module 'claude-code' {
  interface PluginState {
    'verification-ledger': { ledger: LedgerState }
  }
}
