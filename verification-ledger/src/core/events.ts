import type { CheckId } from '../../types/index.d.ts'

export type { CheckId }

export type LedgerEvent =
  | {
      type: 'snapshot.observed'
      scope: string
      fingerprint: string
      untrackedPaths: string[]
      tree: string
      files: Record<string, string>
    }
  | {
      type: 'snapshot.failed'
      message: string
    }
  | {
      type: 'check.started'
      checkId: CheckId
      fingerprint: string
      tree: string
      files: Record<string, string>
      startedAt: number
    }
  | {
      type: 'check.finished'
      checkId: CheckId
      fingerprintAfter: string
      untrackedPaths: string[]
      tree: string
      files: Record<string, string>
      exitCode: number
      outputTail: string[]
      finishedAt: number
    }
  | {
      type: 'check.errored'
      checkId: CheckId
      message: string
      finishedAt: number
    }
  | {
      type: 'check.unconfigured'
      checkId: CheckId
      fingerprint: string
    }
