import { expect, test } from 'claude-code/testing'

test('the scaffold exposes a verification summary', async ($) => {
  const response = await $.command.run({
    command: 'verify-summary',
    args: '',
  })

  expect(response.text).toContain('Verification Ledger scaffold loaded.')
  expect(response.text).toContain('UNKNOWN')
})
