import { expect, test } from 'claude-code/testing'

test('the scaffold exposes a verification summary', async ($) => {
  const response = await $.command.run({
    command: 'verify-summary',
    args: '',
  })

  expect(response.text).toContain('Verification Ledger scaffold loaded.')
  expect(response.text).toContain('UNKNOWN')
})

test('verify-run rejects an unknown check', async ($) => {
  const response = await $.command.run({
    command: 'verify-run',
    args: 'build',
  })

  expect(response.text).toContain('Unknown check: build')
})
