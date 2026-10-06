export type CheckId = 'typecheck' | 'tests' | 'lint'

export type LedgerEvent =
  | {
      type: 'snapshot.observed'
      fingerprint: string
      untrackedPaths: string[]
    }
  | {
      type: 'snapshot.failed'
      message: string
    }
  | {
      type: 'check.started'
      checkId: CheckId
      fingerprint: string
      startedAt: number
    }
  | {
      type: 'check.finished'
      checkId: CheckId
      fingerprintAfter: string
      untrackedPaths: string[]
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
