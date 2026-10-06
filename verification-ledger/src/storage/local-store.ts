import type { LedgerState } from '../core/verification-state.ts'

export interface PersistedLedger {
  schemaVersion: 1
  repositoryRoot: string
  savedAt: number
  state: LedgerState
}

export interface LedgerStore {
  load(repositoryRoot: string): Promise<PersistedLedger | null>
  save(record: PersistedLedger): Promise<void>
}

export function restoreEvidence(record: PersistedLedger): LedgerState {
  return {
    ...record.state,
    currentFingerprint: null,
    snapshotError: null,
  }
}
