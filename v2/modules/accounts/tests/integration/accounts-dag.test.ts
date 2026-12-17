import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ACCOUNTS_AUTHORITY_CHIP,
  DEFAULT_ACCOUNTS_AUTHORITY_POLICY,
} from '../../src/operators/authority-chips.ts'

test('compile-time 4-slot Accounts circuit routes malformed request rejection to shared result without authority execution', () => {
  const inspected = ACCOUNTS_AUTHORITY_CHIP.inspect()
  assert.equal(inspected.graph.entry, 'arc.request')
  assert.equal(inspected.graph.exit, 'arc.accounts_result')
  assert.deepEqual(inspected.graph.nodes, [
    'accounts.request.validate',
    'accounts.authority.execute',
    'accounts.result.project',
  ])

  const malformed = ACCOUNTS_AUTHORITY_CHIP.run(DEFAULT_ACCOUNTS_AUTHORITY_POLICY, {
    accountId: '   ',
    action: 'machine.authorize',
    observedOutcome: 'confirmed',
  })
  assert.equal(malformed.authorityExecuted, false)
  assert.equal(malformed.operator, 'accounts.outcome.reject-request')
  assert.equal(malformed.errorCode, 'INVALID_REQUEST')

  // Cold-Slot swap flips malformed error code without modifying hot input
  const swapped = ACCOUNTS_AUTHORITY_CHIP.run(
    { ...DEFAULT_ACCOUNTS_AUTHORITY_POLICY, malformedErrorCode: 'ACCOUNTS_MALFORMED_INPUT' },
    { accountId: '', action: '' },
  )
  assert.equal(swapped.errorCode, 'ACCOUNTS_MALFORMED_INPUT')
})

test('compile-time 4-slot Accounts circuit classifies confirmed, rejected, failure and unknown outcomes distinctly', () => {
  const expected: ReadonlyArray<['confirmed' | 'rejected' | 'failure' | 'unknown', string]> = [
    ['confirmed', 'accounts.outcome.confirm'],
    ['rejected', 'accounts.outcome.reject'],
    ['failure', 'accounts.outcome.fail'],
    ['unknown', 'accounts.outcome.unknown'],
  ]
  const seenOperators = new Set<string>()
  for (const [observedOutcome, expectedOp] of expected) {
    const out = ACCOUNTS_AUTHORITY_CHIP.run(DEFAULT_ACCOUNTS_AUTHORITY_POLICY, {
      accountId: 'acct-1',
      action: 'workspace.access',
      observedOutcome,
    })
    assert.equal(out.authorityExecuted, true)
    assert.equal(out.status, observedOutcome)
    assert.equal(out.operator, expectedOp)
    assert.equal(seenOperators.has(out.operator), false)
    seenOperators.add(out.operator)
  }
})
