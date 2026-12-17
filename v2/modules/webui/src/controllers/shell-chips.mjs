import { bindTypedChips, chip } from '../../../../../packages/runtime-contracts/dist/operators/chips.js'
import { decideRow, lookupRow, WEBUI_SHELL_COLD_POLICY } from '../state/ontology.mjs'
import { normalizeTypedError } from './session-controller.mjs'

export const VIEWPORT_ADAPTATION_CHIP = bindTypedChips(
  'v2.webui.shell.viewport_adaptation',
  'raw_viewport_input',
  'viewport_decision',
  [
    chip('sanitize_viewport_geometry', 'raw_viewport_input', 'sanitized_viewport', 'Pure', (ctx, input = {}) => {
      const width = Number.isFinite(Number(input.width)) && Number(input.width) > 0 ? Number(input.width) : ctx.defaultWidthPx
      const height = Number.isFinite(Number(input.height)) && Number(input.height) > 0 ? Number(input.height) : ctx.defaultHeightPx
      return { width, height, aspectRatio: width / height, mobileUa: ctx.mobileUaPattern.test(String(input.userAgent || '')) }
    }),
    chip('classify_viewport_fact', 'sanitized_viewport', 'classified_viewport_fact', 'Pure', (ctx, geom) => {
      const fact = geom.width < ctx.narrowWidthPx
        ? 'narrow_width'
        : (geom.aspectRatio < ctx.portraitMaxAspect && geom.width < ctx.portraitMaxWidthPx)
          ? 'portrait_compact'
          : (geom.mobileUa && (geom.width < ctx.mobileUaMaxWidthPx || geom.height < ctx.mobileUaMaxHeightPx))
            ? 'mobile_ua_compact'
            : 'desktop_wide'
      return { ...geom, fact }
    }),
    chip('decide_viewport_mode', 'classified_viewport_fact', 'viewport_decision', 'Pure', (ctx, classified) => {
      const row = decideRow(ctx.rows, (candidate) => candidate.fact === classified.fact)
      const viewportMode = row.viewportMode
      return {
        width: classified.width,
        height: classified.height,
        aspectRatio: classified.aspectRatio,
        mobileUa: classified.mobileUa,
        fact: classified.fact,
        viewportMode,
        closeMobileNav: row.closeMobileNav,
        badgeLabel: `${viewportMode === 'mobile' ? '自适应窄屏' : '自适应桌面'} (${classified.width}×${classified.height})`,
      }
    }),
  ],
)

export const TERMINAL_PANE_PROJECTION_CHIP = bindTypedChips(
  'v2.webui.shell.terminal_pane_projection',
  'raw_terminal_pane_input',
  'projected_terminal_pane',
  [
    chip('inspect_pane_runtime', 'raw_terminal_pane_input', 'inspected_pane_runtime', 'Pure', (ctx, input) => {
      const { member, handle, memberRuntimeState, isVisible, hasTerminalClient } = input
      const isHealthyHandle = Boolean(
        handle && ctx.healthyStatuses.includes(handle.status)
        && (typeof handle.isBodyActive !== 'function' || handle.isBodyActive()),
      )
      const isAttached = Boolean(isVisible && isHealthyHandle)
      const snapshot = isAttached && typeof handle.getSnapshot === 'function' ? handle.getSnapshot() : null
      const frameCount = Number.isFinite(snapshot?.deliveredFrameCount) ? snapshot.deliveredFrameCount : 0
      const handleError = memberRuntimeState?.lastError
        || (handle && handle.status === 'unavailable' && handle.lastError ? handle.lastError : null)
      return { member, handle, isVisible, hasTerminalClient, isAttached, frameCount, handleError }
    }),
    chip('classify_pane_fact', 'inspected_pane_runtime', 'classified_pane_fact', 'Pure', (_ctx, s) => {
      const fact = s.isAttached
        ? (s.frameCount > 0 ? 'attached_with_frames' : 'attached_awaiting_frame')
        : (s.isVisible && s.hasTerminalClient && !s.handleError)
          ? 'visible_starting_clean'
          : !s.hasTerminalClient
            ? 'client_missing'
            : !s.isVisible
              ? 'pane_not_visible'
              : s.handleError
                ? 'handle_failed'
                : 'fallback_starting'
      return { ...s, fact }
    }),
    chip('materialize_pane_descriptor', 'classified_pane_fact', 'projected_terminal_pane', 'Pure', (ctx, state) => {
      const row = decideRow(ctx.rows, (candidate) => candidate.fact === state.fact)
      const error = row.isAttached
        ? null
        : row.useHandleError
          ? state.handleError
          : normalizeTypedError({ code: row.errorCode, category: 'terminal', message: row.errorMessage, retryable: row.retryable }, row.errorCode)
      return {
        fact: state.fact,
        terminalStatus: row.terminalStatus,
        isAttached: row.isAttached,
        showPendingBanner: row.showPendingBanner,
        pendingMessage: row.pendingMessage,
        error,
      }
    }),
  ],
)

export const MACHINE_CONNECTION_PROJECTION_CHIP = bindTypedChips(
  'v2.webui.shell.machine_connection_projection',
  'raw_machine_payload',
  'projected_machine_view',
  [
    chip('normalize_connection_record', 'raw_machine_payload', 'normalized_connection_stage', 'Pure', (ctx, input = {}) => {
      const raw = input.connection
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { rawObservation: input.observation, nowIso: input.nowIso, connection: null }
      }
      const capabilities = raw.capabilities && typeof raw.capabilities === 'object' ? raw.capabilities : {}
      const backpressure = raw.backpressure && typeof raw.backpressure === 'object' ? raw.backpressure : {}
      const connection = {
        machineId: String(raw.machineId ?? ''),
        status: String(raw.status ?? ctx.defaultStatus),
        freshness: String(raw.freshness ?? ctx.defaultFreshness),
        observedAt: typeof raw.observedAt === 'string' ? raw.observedAt : null,
        transportKind: typeof raw.transportKind === 'string' ? raw.transportKind : null,
        path: typeof raw.path === 'string' ? raw.path : null,
        peerIdentityVerified: raw.peerIdentityVerified === true,
        peerIdentity: raw.peerIdentityVerified === true && typeof raw.peerIdentity === 'string' ? raw.peerIdentity : null,
        capabilities: {
          channelKinds: Array.isArray(capabilities.channelKinds) ? capabilities.channelKinds.filter((x) => typeof x === 'string') : [],
          transportKind: typeof capabilities.transportKind === 'string' ? capabilities.transportKind : null,
        },
        backpressure: {
          queuedBytes: Number(backpressure.queuedBytes) || 0,
          bufferedBytes: Number(backpressure.bufferedBytes) || 0,
          backpressured: backpressure.backpressured === true,
        },
        ...(raw.generation !== undefined && raw.generation !== null ? { generation: raw.generation } : {}),
      }
      return { rawObservation: input.observation, nowIso: input.nowIso, connection }
    }),
    chip('normalize_observation_record', 'normalized_connection_stage', 'normalized_observation_stage', 'Pure', (ctx, stage) => {
      const obs = stage.rawObservation
      if (!obs || typeof obs !== 'object' || Array.isArray(obs)) return { ...stage, observation: null }
      const value = obs.value && typeof obs.value === 'object' ? obs.value : {}
      return {
        ...stage,
        observation: {
          source: typeof obs.source === 'string' ? obs.source : ctx.defaultSource,
          observedAt: typeof obs.observedAt === 'string' ? obs.observedAt : null,
          value: {
            machineId: typeof value.machineId === 'string' ? value.machineId : '',
            generation: value.generation ?? null,
            status: typeof value.status === 'string' ? value.status : ctx.defaultStatus,
            freshness: typeof value.freshness === 'string' ? value.freshness : ctx.defaultFreshness,
            sessions: Number.isInteger(value.sessions) ? value.sessions : null,
          },
        },
      }
    }),
    chip('merge_connection_state', 'normalized_observation_stage', 'projected_machine_view', 'Pure', (ctx, stage) => {
      const { connection, observation, nowIso } = stage
      const obsStatus = observation?.value?.status
      return {
        connection,
        observation,
        status: typeof obsStatus === 'string' ? obsStatus : ctx.defaultStatus,
        freshness: observation?.value?.freshness || connection?.freshness || ctx.defaultFreshness,
        observedAt: observation?.observedAt || connection?.observedAt || nowIso || null,
      }
    }),
  ],
)

export const WORKSPACE_RECORD_VALIDATION_CHIP = bindTypedChips(
  'v2.webui.shell.workspace_record_validation',
  'raw_scoped_record_input',
  'validated_scoped_record',
  [
    chip('assert_record_envelope', 'raw_scoped_record_input', 'verified_record_envelope', 'Pure', (ctx, input) => {
      const errorCode = input.errorCode || ctx.defaultErrorCode
      const record = input.record
      if (!record || typeof record !== 'object' || Array.isArray(record)) {
        throw normalizeTypedError({ code: errorCode, category: 'protocol', message: 'Backend returned a malformed record.', retryable: false }, errorCode)
      }
      return { ...input, errorCode, record }
    }),
    chip('verify_workspace_scope', 'verified_record_envelope', 'scope_checked_record', 'Pure', (ctx, state) => {
      const { record, expectedWorkspaceId } = state
      if (record.workspaceId !== undefined && record.workspaceId !== null && String(record.workspaceId) !== String(expectedWorkspaceId)) {
        throw normalizeTypedError({
          code: ctx.scopeMismatchCode,
          category: 'protocol',
          message: `Response workspaceId (${record.workspaceId}) does not match requested workspaceId (${expectedWorkspaceId}).`,
          retryable: false,
        }, ctx.scopeMismatchCode)
      }
      return state
    }),
    chip('verify_required_authority_fields', 'scope_checked_record', 'validated_scoped_record', 'Pure', (_ctx, state) => {
      const { record, requiredStringFields = [], requiredArrayFields = [], errorCode, expectedWorkspaceId, stampWorkspace = false } = state
      for (const field of requiredStringFields) {
        if (typeof record[field] !== 'string' || record[field].trim() === '') {
          throw normalizeTypedError({ code: errorCode, category: 'protocol', message: `Backend response is missing authoritative field "${field}".`, retryable: false }, errorCode)
        }
      }
      for (const arraySpec of requiredArrayFields) {
        const fieldName = typeof arraySpec === 'string' ? arraySpec : arraySpec.field
        const message = typeof arraySpec === 'string' ? `Backend response is missing authoritative ${fieldName} array.` : arraySpec.message
        if (!Array.isArray(record[fieldName])) {
          throw normalizeTypedError({ code: errorCode, category: 'protocol', message, retryable: false }, errorCode)
        }
      }
      return stampWorkspace ? { ...record, workspaceId: record.workspaceId ?? expectedWorkspaceId } : record
    }),
  ],
)

export const SHELL_ACTION_DISPATCH_CHIP = bindTypedChips(
  'v2.webui.shell.action_dispatch',
  'raw_shell_action',
  'resolved_action_plan',
  [
    chip('normalize_action_envelope', 'raw_shell_action', 'normalized_action_envelope', 'Pure', (_ctx, input = {}) => {
      const action = String(input.action || '')
      const detail = input.detail && typeof input.detail === 'object' ? input.detail : {}
      const workspaceId = detail.workspaceId !== undefined ? detail.workspaceId : (input.activeWorkspaceId ?? null)
      return {
        action,
        detail,
        workspaceId: workspaceId || input.activeWorkspaceId || null,
        explicitWorkspaceId: workspaceId,
        memberId: detail.memberId || input.selectedMemberId || null,
        goalId: detail.goalId || input.selectedGoalId || null,
        ticketId: detail.ticketId || input.selectedTicketId || null,
        ownerMemberId: detail.ownerMemberId || (input.ownerMemberSelected ? input.selectedMemberId : null),
      }
    }),
    chip('classify_action_or_form', 'normalized_action_envelope', 'classified_action_route', 'Pure', (ctx, env) => {
      const shortcutFn = ctx.layoutShortcuts?.[env.action]
      if (typeof shortcutFn === 'function') {
        return { ...env, routeKind: 'layout_shortcut', shortcut: shortcutFn(env.detail), row: null }
      }
      if (env.action === 'save-properties' || env.action === 'submit-form') {
        const formRow = lookupRow(ctx.actionDispatch.formRows, (r) => r.fact === env.detail.formId)
          || decideRow(ctx.actionDispatch.formRows, (r) => r.fact === 'default_property_form')
        return { ...env, routeKind: 'form', shortcut: null, row: formRow }
      }
      const actionRow = lookupRow(ctx.actionDispatch.actionRows, (r) => r.fact === env.action)
      return { ...env, routeKind: actionRow ? 'action' : 'unsupported', shortcut: null, row: actionRow || null }
    }),
    chip('materialize_action_plan', 'classified_action_route', 'resolved_action_plan', 'Pure', (ctx, classified) => {
      if (classified.routeKind === 'layout_shortcut') {
        return {
          handlerKey: 'layout_shortcut',
          isForm: false,
          action: classified.action,
          op: classified.shortcut.op,
          returnResult: classified.shortcut.returnResult,
          detail: classified.detail,
        }
      }
      if (classified.routeKind === 'unsupported') {
        return {
          handlerKey: 'unsupported_action',
          isForm: false,
          action: classified.action,
          errorCode: ctx.actionDispatch.unsupportedActionCode,
          errorMessage: `Unsupported action ${classified.action}`,
          detail: classified.detail,
        }
      }
      const isForm = classified.routeKind === 'form'
      return {
        handlerKey: classified.row.handlerKey,
        isForm,
        action: classified.action,
        targetRoute: classified.row.targetRoute ?? null,
        errorCode: classified.row.errorCode ?? null,
        errorMessage: classified.row.errorCode ? ctx.actionDispatch.unsupportedAgentMessage : null,
        workspaceId: classified.workspaceId,
        explicitWorkspaceId: classified.explicitWorkspaceId,
        memberId: classified.memberId,
        goalId: classified.goalId,
        ticketId: classified.ticketId,
        ownerMemberId: isForm ? classified.detail.ownerMemberId : classified.ownerMemberId,
        detail: classified.detail,
      }
    }),
  ],
)

export function workTrackingOperationId(error) {
  return error?.operation?.operationRef?.operationId || error?.operationRef?.operationId || error?.operationId || null
}

export function preserveDomainTypedError(domain, error, fallbackCode, policy = WEBUI_SHELL_COLD_POLICY) {
  const typed = normalizeTypedError(error, fallbackCode)
  if (!error || typeof error !== 'object') {
    if (domain === 'machine' && (!typed.category || typed.category === 'session')) typed.category = 'machine'
    return typed
  }
  if (domain === 'workTracking') {
    const operationId = workTrackingOperationId(error)
    if (operationId) typed.operationId = operationId
  }
  const skipEmpty = domain === 'machine' || domain === 'accounts'
  for (const field of policy.errorFieldsByDomain[domain] || []) {
    const val = error[field]
    if (val !== undefined && (!skipEmpty || (val !== null && val !== ''))) typed[field] = val
  }
  if (domain === 'machine') {
    if (typeof error.category === 'string' && error.category !== '') typed.category = error.category
    else if (!typed.category || typed.category === 'session') typed.category = 'machine'
  }
  return typed
}

export function isWorkspaceScopeErrorCode(code = '', policy = WEBUI_SHELL_COLD_POLICY) {
  const row = lookupRow(policy.workspaceValidation.scopeErrorRows, (c) => c.fact === code)
    || decideRow(policy.workspaceValidation.scopeErrorRows, (c) => c.fact === 'OTHER_ERROR')
  return row.isScopeError === true
}

export function resolveHeaderConnPill(accountsStatus, connectionsLoadable, policy = WEBUI_SHELL_COLD_POLICY) {
  const connStatus = connectionsLoadable.status
  const connDotClass = connStatus === 'ready' ? 'dot-online' : connStatus === 'loading' ? 'dot-busy' : 'dot-offline'
  const fact = accountsStatus !== 'authenticated'
    ? (accountsStatus === 'checking' ? 'accounts_checking' : 'accounts_unauthenticated')
    : connStatus === 'ready' ? 'machines_ready' : connStatus === 'loading' ? 'machines_loading' : 'machines_unavailable'
  const row = decideRow(policy.headerConnPillRows, (c) => c.fact === fact)
  const connLabel = row.labelMode === 'count' ? `${connectionsLoadable.value?.length ?? 0} ${row.label}` : row.label
  return { connStatus, connDotClass, connLabel }
}

export function resolveWorkTrackingRetention(operationState, policy = WEBUI_SHELL_COLD_POLICY) {
  const fact = (operationState === 'failed' || operationState === 'superseded')
    ? 'terminal_failure_or_superseded'
    : operationState === 'pending' ? 'operation_pending' : 'outcome_unknown'
  return decideRow(policy.workTrackingRetentionRows, (c) => c.fact === fact)
}

export function resolveAccountsSessionFailure(typedError, policy = WEBUI_SHELL_COLD_POLICY) {
  const fact = (typedError.code === 'AUTHENTICATION_REQUIRED' || typedError.code === 'MACHINE_ACCOUNT_SESSION_REQUIRED')
    ? 'auth_required' : 'service_failure'
  return decideRow(policy.accountsSessionErrorRows, (c) => c.fact === fact)
}

export function resolveMachineActionSpec(action, policy = WEBUI_SHELL_COLD_POLICY) {
  return lookupRow(policy.machineProjection.actionRows, (c) => c.fact === action) || null
}

export function projectAccountsSession(payload, policy = WEBUI_SHELL_COLD_POLICY) {
  const account = payload?.account
  const accountId = typeof account?.accountId === 'string' ? account.accountId.trim() : ''
  const loginName = typeof account?.loginName === 'string' ? account.loginName.trim() : ''
  if (accountId === '' || loginName === '') {
    throw preserveDomainTypedError('accounts', {
      code: 'ACCOUNTS_SESSION_RESPONSE_INVALID', category: 'protocol', message: 'Accounts returned a malformed account projection.',
    }, 'ACCOUNTS_SESSION_RESPONSE_INVALID', policy)
  }
  return { accountId, loginName }
}

export function extractFormSubmissionDetail(action, detail, target, root, policy = WEBUI_SHELL_COLD_POLICY) {
  if (action === 'create-workspace-goal') {
    const formEl = target.closest?.('form') || root.querySelector?.('#board-goal-form')
    detail.title = formEl?.querySelector?.('[name="goalTitle"]')?.value || ''
    detail.ownerMemberId = formEl?.querySelector?.('[name="goalOwnerMemberId"]')?.value || ''
    return
  }
  if (action !== 'submit-form' || !detail.formId) return
  const spec = policy.formBindings[detail.formId]
  if (!spec) return
  const formEl = target.closest?.('form') || root.querySelector?.(spec.selector)
  for (const field of spec.fields) {
    const raw = formEl?.querySelector?.(`[name="${field.name}"]`)?.value
    detail[field.key] = field.kind === 'number' ? Number(raw || field.fallback) : (raw || field.fallback)
  }
}
