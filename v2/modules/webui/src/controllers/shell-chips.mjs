import { bindTypedChips, chip } from '../../../../../packages/runtime-contracts/dist/operators/chips.js'
import { decideRow, lookupRow, WEBUI_SHELL_COLD_POLICY } from '../state/ontology.mjs'
import { normalizeTypedError } from './session-controller.mjs'

export const VIEWPORT_ADAPTATION_CHIP = bindTypedChips(
  'v2.webui.shell.viewport_adaptation',
  'raw_viewport_input',
  'viewport_decision',
  [
    chip('sanitize_viewport_geometry', 'raw_viewport_input', 'sanitized_viewport', 'Pure', (ctx, input = {}) => {
      const width = Number.isFinite(Number(input.width)) && Number(input.width) > 0
        ? Number(input.width)
        : ctx.defaultWidthPx
      const height = Number.isFinite(Number(input.height)) && Number(input.height) > 0
        ? Number(input.height)
        : ctx.defaultHeightPx
      const userAgent = String(input.userAgent || '')
      return {
        width,
        height,
        aspectRatio: width / height,
        mobileUa: ctx.mobileUaPattern.test(userAgent),
      }
    }),
    chip('classify_viewport_fact', 'sanitized_viewport', 'classified_viewport_fact', 'Pure', (ctx, geom) => {
      let fact = 'desktop_wide'
      if (geom.width < ctx.narrowWidthPx) {
        fact = 'narrow_width'
      } else if (geom.aspectRatio < ctx.portraitMaxAspect && geom.width < ctx.portraitMaxWidthPx) {
        fact = 'portrait_compact'
      } else if (
        geom.mobileUa &&
        (geom.width < ctx.mobileUaMaxWidthPx || geom.height < ctx.mobileUaMaxHeightPx)
      ) {
        fact = 'mobile_ua_compact'
      }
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
        badgeLabel: viewportMode === 'mobile'
          ? `自适应窄屏 (${classified.width}×${classified.height})`
          : `自适应桌面 (${classified.width}×${classified.height})`,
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
        handle &&
        ctx.healthyStatuses.includes(handle.status) &&
        (typeof handle.isBodyActive !== 'function' || handle.isBodyActive()),
      )
      const isAttached = Boolean(isVisible && isHealthyHandle)
      const snapshot = isAttached && typeof handle.getSnapshot === 'function' ? handle.getSnapshot() : null
      const frameCount = Number.isFinite(snapshot?.deliveredFrameCount) ? snapshot.deliveredFrameCount : 0
      const handleError = memberRuntimeState?.lastError
        || (handle && handle.status === 'unavailable' && handle.lastError ? handle.lastError : null)
      return {
        member,
        handle,
        isVisible,
        hasTerminalClient,
        isAttached,
        frameCount,
        handleError,
      }
    }),
    chip('classify_pane_fact', 'inspected_pane_runtime', 'classified_pane_fact', 'Pure', (_ctx, state) => {
      let fact = 'fallback_starting'
      if (state.isAttached) {
        fact = state.frameCount > 0 ? 'attached_with_frames' : 'attached_awaiting_frame'
      } else if (state.isVisible && state.hasTerminalClient && !state.handleError) {
        fact = 'visible_starting_clean'
      } else if (!state.hasTerminalClient) {
        fact = 'client_missing'
      } else if (!state.isVisible) {
        fact = 'pane_not_visible'
      } else if (state.handleError) {
        fact = 'handle_failed'
      }
      return { ...state, fact }
    }),
    chip('materialize_pane_descriptor', 'classified_pane_fact', 'projected_terminal_pane', 'Pure', (ctx, state) => {
      const row = decideRow(ctx.rows, (candidate) => candidate.fact === state.fact)
      const error = row.isAttached
        ? null
        : row.useHandleError
          ? state.handleError
          : normalizeTypedError({
              code: row.errorCode,
              category: 'terminal',
              message: row.errorMessage,
              retryable: row.retryable,
            }, row.errorCode)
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
        peerIdentity: raw.peerIdentityVerified === true && typeof raw.peerIdentity === 'string'
          ? raw.peerIdentity
          : null,
        capabilities: {
          channelKinds: Array.isArray(capabilities.channelKinds)
            ? capabilities.channelKinds.filter((item) => typeof item === 'string')
            : [],
          transportKind: typeof capabilities.transportKind === 'string' ? capabilities.transportKind : null,
        },
        backpressure: {
          queuedBytes: Number(backpressure.queuedBytes) || 0,
          bufferedBytes: Number(backpressure.bufferedBytes) || 0,
          backpressured: backpressure.backpressured === true,
        },
      }
      if (raw.generation !== undefined && raw.generation !== null) {
        connection.generation = raw.generation
      }
      return { rawObservation: input.observation, nowIso: input.nowIso, connection }
    }),
    chip('normalize_observation_record', 'normalized_connection_stage', 'normalized_observation_stage', 'Pure', (ctx, stage) => {
      const obs = stage.rawObservation
      if (!obs || typeof obs !== 'object' || Array.isArray(obs)) {
        return { ...stage, observation: null }
      }
      const value = obs.value && typeof obs.value === 'object' ? obs.value : {}
      const observation = {
        source: typeof obs.source === 'string' ? obs.source : ctx.defaultSource,
        observedAt: typeof obs.observedAt === 'string' ? obs.observedAt : null,
        value: {
          machineId: typeof value.machineId === 'string' ? value.machineId : '',
          generation: value.generation ?? null,
          status: typeof value.status === 'string' ? value.status : ctx.defaultStatus,
          freshness: typeof value.freshness === 'string' ? value.freshness : ctx.defaultFreshness,
          sessions: Number.isInteger(value.sessions) ? value.sessions : null,
        },
      }
      return { ...stage, observation }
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
        throw normalizeTypedError({
          code: errorCode,
          category: 'protocol',
          message: 'Backend returned a malformed record.',
          retryable: false,
        }, errorCode)
      }
      return { ...input, errorCode, record }
    }),
    chip('verify_workspace_scope', 'verified_record_envelope', 'scope_checked_record', 'Pure', (ctx, state) => {
      const { record, expectedWorkspaceId } = state
      if (
        record.workspaceId !== undefined &&
        record.workspaceId !== null &&
        String(record.workspaceId) !== String(expectedWorkspaceId)
      ) {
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
          throw normalizeTypedError({
            code: errorCode,
            category: 'protocol',
            message: `Backend response is missing authoritative field "${field}".`,
            retryable: false,
          }, errorCode)
        }
      }
      for (const arraySpec of requiredArrayFields) {
        const fieldName = typeof arraySpec === 'string' ? arraySpec : arraySpec.field
        const message = typeof arraySpec === 'string'
          ? `Backend response is missing authoritative ${fieldName} array.`
          : arraySpec.message
        if (!Array.isArray(record[fieldName])) {
          throw normalizeTypedError({
            code: errorCode,
            category: 'protocol',
            message,
            retryable: false,
          }, errorCode)
        }
      }
      return stampWorkspace
        ? { ...record, workspaceId: record.workspaceId ?? expectedWorkspaceId }
        : record
    }),
  ],
)

export function workTrackingOperationId(error) {
  return error?.operation?.operationRef?.operationId
    || error?.operationRef?.operationId
    || error?.operationId
    || null
}

export function preserveDomainTypedError(
  domain,
  error,
  fallbackCode,
  policy = WEBUI_SHELL_COLD_POLICY,
) {
  const typed = normalizeTypedError(error, fallbackCode)
  if (!error || typeof error !== 'object') {
    if (domain === 'machine' && (!typed.category || typed.category === 'session')) {
      typed.category = 'machine'
    }
    return typed
  }
  if (domain === 'workTracking') {
    const operationId = workTrackingOperationId(error)
    if (operationId) typed.operationId = operationId
  }
  const fields = policy.errorFieldsByDomain[domain] || []
  const skipEmpty = domain === 'machine' || domain === 'accounts'
  for (const field of fields) {
    const val = error[field]
    if (val !== undefined && (!skipEmpty || (val !== null && val !== ''))) {
      typed[field] = val
    }
  }
  if (domain === 'machine') {
    if (typeof error.category === 'string' && error.category !== '') {
      typed.category = error.category
    } else if (!typed.category || typed.category === 'session') {
      typed.category = 'machine'
    }
  }
  return typed
}

export function isWorkspaceScopeErrorCode(code = '', policy = WEBUI_SHELL_COLD_POLICY) {
  const row = lookupRow(policy.workspaceValidation.scopeErrorRows, (candidate) => candidate.fact === code)
    || decideRow(policy.workspaceValidation.scopeErrorRows, (candidate) => candidate.fact === 'OTHER_ERROR')
  return row.isScopeError === true
}

export function resolveHeaderConnPill(accountsStatus, connectionsLoadable, policy = WEBUI_SHELL_COLD_POLICY) {
  const connStatus = connectionsLoadable.status
  const connDotClass = connStatus === 'ready'
    ? 'dot-online'
    : connStatus === 'loading'
      ? 'dot-busy'
      : 'dot-offline'
  const fact = accountsStatus !== 'authenticated'
    ? (accountsStatus === 'checking' ? 'accounts_checking' : 'accounts_unauthenticated')
    : connStatus === 'ready'
      ? 'machines_ready'
      : connStatus === 'loading'
        ? 'machines_loading'
        : 'machines_unavailable'
  const row = decideRow(policy.headerConnPillRows, (candidate) => candidate.fact === fact)
  const connLabel = row.labelMode === 'count'
    ? `${connectionsLoadable.value?.length ?? 0} ${row.label}`
    : row.label
  return { connStatus, connDotClass, connLabel }
}

export function resolveWorkTrackingRetention(operationState, policy = WEBUI_SHELL_COLD_POLICY) {
  const fact = (operationState === 'failed' || operationState === 'superseded')
    ? 'terminal_failure_or_superseded'
    : operationState === 'pending'
      ? 'operation_pending'
      : 'outcome_unknown'
  return decideRow(policy.workTrackingRetentionRows, (candidate) => candidate.fact === fact)
}

export function resolveAccountsSessionFailure(typedError, policy = WEBUI_SHELL_COLD_POLICY) {
  const fact = (typedError.code === 'AUTHENTICATION_REQUIRED' || typedError.code === 'MACHINE_ACCOUNT_SESSION_REQUIRED')
    ? 'auth_required'
    : 'service_failure'
  return decideRow(policy.accountsSessionErrorRows, (candidate) => candidate.fact === fact)
}

export function resolveMachineActionSpec(action, policy = WEBUI_SHELL_COLD_POLICY) {
  return lookupRow(policy.machineProjection.actionRows, (candidate) => candidate.fact === action) || null
}

export function projectAccountsSession(payload, policy = WEBUI_SHELL_COLD_POLICY) {
  const account = payload?.account
  const accountId = typeof account?.accountId === 'string' ? account.accountId.trim() : ''
  const loginName = typeof account?.loginName === 'string' ? account.loginName.trim() : ''
  if (accountId === '' || loginName === '') {
    throw preserveDomainTypedError('accounts', {
      code: 'ACCOUNTS_SESSION_RESPONSE_INVALID',
      category: 'protocol',
      message: 'Accounts returned a malformed account projection.',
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
    if (field.kind === 'number') {
      detail[field.key] = Number(raw || field.fallback)
    } else if (field.kind === 'nullable') {
      detail[field.key] = raw || field.fallback
    } else {
      detail[field.key] = raw || field.fallback
    }
  }
}
