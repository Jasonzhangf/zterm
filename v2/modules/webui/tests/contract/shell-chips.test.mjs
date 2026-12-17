import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  MACHINE_CONNECTION_PROJECTION_CHIP,
  TERMINAL_PANE_PROJECTION_CHIP,
  VIEWPORT_ADAPTATION_CHIP,
  WORKSPACE_RECORD_VALIDATION_CHIP,
} from '../../src/controllers/shell-chips.mjs'
import { WEBUI_SHELL_COLD_POLICY } from '../../src/state/ontology.mjs'

test('VIEWPORT_ADAPTATION_CHIP compiles 3-step typed circuit and flips desktop/mobile via Cold Slot swap', () => {
  const inspected = VIEWPORT_ADAPTATION_CHIP.inspect()
  assert.equal(inspected.graph.id, 'v2.webui.shell.viewport_adaptation')
  assert.deepEqual(inspected.graph.nodes, [
    'sanitize_viewport_geometry',
    'classify_viewport_fact',
    'decide_viewport_mode',
  ])

  const desktopDefault = VIEWPORT_ADAPTATION_CHIP.run(WEBUI_SHELL_COLD_POLICY.viewport, {
    width: 1280,
    height: 800,
    userAgent: 'Mozilla/5.0 Macintosh',
  })
  assert.equal(desktopDefault.viewportMode, 'desktop')
  assert.equal(desktopDefault.closeMobileNav, true)

  // Cold-Table swap: raise narrowWidthPx threshold to 1400 without changing Hot Input
  const kioskMobilePolicy = Object.freeze({
    ...WEBUI_SHELL_COLD_POLICY.viewport,
    narrowWidthPx: 1400,
  })
  const flipped = VIEWPORT_ADAPTATION_CHIP.run(kioskMobilePolicy, {
    width: 1280,
    height: 800,
    userAgent: 'Mozilla/5.0 Macintosh',
  })
  assert.equal(flipped.viewportMode, 'mobile')
  assert.equal(flipped.fact, 'narrow_width')
  assert.equal(flipped.closeMobileNav, false)
})

test('TERMINAL_PANE_PROJECTION_CHIP projects pane states and flips error policy on Cold Slot swap', () => {
  const inspected = TERMINAL_PANE_PROJECTION_CHIP.inspect()
  assert.equal(inspected.execution.length, 3)

  const paneInput = {
    member: { memberId: 'm-1' },
    handle: { status: 'degraded', getSnapshot: () => ({ deliveredFrameCount: 2 }) },
    memberRuntimeState: null,
    isVisible: true,
    hasTerminalClient: true,
  }

  const defaultOut = TERMINAL_PANE_PROJECTION_CHIP.run(WEBUI_SHELL_COLD_POLICY.terminalPanes, paneInput)
  assert.equal(defaultOut.isAttached, false)
  assert.equal(defaultOut.terminalStatus, 'starting')

  // Cold-Table swap: include 'degraded' in healthyStatuses
  const tolerantPolicy = Object.freeze({
    ...WEBUI_SHELL_COLD_POLICY.terminalPanes,
    healthyStatuses: Object.freeze(['attached', 'ready', 'online', 'degraded']),
  })
  const tolerantOut = TERMINAL_PANE_PROJECTION_CHIP.run(tolerantPolicy, paneInput)
  assert.equal(tolerantOut.isAttached, true)
  assert.equal(tolerantOut.terminalStatus, 'attached')
  assert.equal(tolerantOut.showPendingBanner, false)
})

test('MACHINE_CONNECTION_PROJECTION_CHIP gates unverified peer identity and swaps fallback status via Cold Slot', () => {
  const input = {
    connection: {
      machineId: 'mac-1',
      status: 'connected',
      freshness: 'fresh',
      peerIdentityVerified: false,
      peerIdentity: 'unverified-host',
      capabilities: { channelKinds: ['terminal', 42], transportKind: 'ws' },
    },
    observation: null,
    nowIso: '2026-12-16T00:00:00.000Z',
  }

  const defaultProj = MACHINE_CONNECTION_PROJECTION_CHIP.run(WEBUI_SHELL_COLD_POLICY.machineProjection, input)
  assert.equal(defaultProj.connection.peerIdentity, null)
  assert.deepEqual(defaultProj.connection.capabilities.channelKinds, ['terminal'])
  assert.equal(defaultProj.status, 'unavailable')

  const customPolicy = Object.freeze({
    ...WEBUI_SHELL_COLD_POLICY.machineProjection,
    defaultStatus: 'pending_probe',
  })
  const customProj = MACHINE_CONNECTION_PROJECTION_CHIP.run(customPolicy, input)
  assert.equal(customProj.status, 'pending_probe')
})

test('WORKSPACE_RECORD_VALIDATION_CHIP enforces workspace scope and flips mismatch code via Cold Slot', () => {
  const valid = WORKSPACE_RECORD_VALIDATION_CHIP.run(WEBUI_SHELL_COLD_POLICY.workspaceValidation, {
    record: { ticketId: 'T-1', title: 'Ok', status: 'open' },
    expectedWorkspaceId: 'ws-alpha',
    requiredStringFields: ['ticketId', 'title', 'status'],
    errorCode: 'TICKET_RESPONSE_INVALID',
    stampWorkspace: true,
  })
  assert.equal(valid.workspaceId, 'ws-alpha')

  const customValidationPolicy = Object.freeze({
    ...WEBUI_SHELL_COLD_POLICY.workspaceValidation,
    scopeMismatchCode: 'CUSTOM_TENANT_ISOLATION_VIOLATION',
  })
  assert.throws(
    () => WORKSPACE_RECORD_VALIDATION_CHIP.run(customValidationPolicy, {
      record: { ticketId: 'T-1', title: 'Cross', status: 'open', workspaceId: 'ws-beta' },
      expectedWorkspaceId: 'ws-alpha',
      requiredStringFields: ['ticketId'],
    }),
    (err) => err && err.code === 'CUSTOM_TENANT_ISOLATION_VIOLATION',
  )
})
