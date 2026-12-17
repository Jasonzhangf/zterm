import { decideRow, lookupRow } from '../../../../../packages/shared/dist/fsm/table-engine.js'

// @table:objects module=v2_webui
export const V2_WEBUI_OBJECTS = Object.freeze([
  { object: 'WebUIShell', idField: 'activeRoute', authorityStore: 'v2/modules/webui/src/app', derivedViews: 'app-shell', owner: 'webui', stateful: true },
  { object: 'ViewportProfile', idField: 'viewportMode', authorityStore: 'window.viewport', derivedViews: 'header-viewport-badge', owner: 'webui', stateful: false },
  { object: 'TerminalPaneProjection', idField: 'memberId', authorityStore: 'session-controller', derivedViews: 'terminal-viewport', owner: 'webui', stateful: false },
  { object: 'WorkTrackingMutation', idField: 'operationId', authorityStore: 'workspaceEntry.workTrackingOperations', derivedViews: 'tickets/board', owner: 'webui', stateful: true },
  { object: 'LocalGroupMutation', idField: 'scopeKey', authorityStore: 'workspaceEntry.localGroupResults', derivedViews: 'workspaces', owner: 'webui', stateful: true },
  { object: 'MachineConnectionView', idField: 'machineId', authorityStore: 'state.machineConnections', derivedViews: 'connections', owner: 'webui', stateful: true },
  { object: 'AccountsSessionView', idField: 'accountId', authorityStore: 'state.accountsSession', derivedViews: 'header-conn-pill', owner: 'webui', stateful: true },
])

// @table:relations module=v2_webui
export const V2_WEBUI_RELATIONS = Object.freeze([
  { from: 'WebUIShell', relation: 'adapts', to: 'ViewportProfile', cardinality: '1..1', direction: 'forward' },
  { from: 'WebUIShell', relation: 'projects', to: 'TerminalPaneProjection', cardinality: '0..5', direction: 'downward' },
  { from: 'WebUIShell', relation: 'tracks', to: 'WorkTrackingMutation', cardinality: '0..256', direction: 'downward' },
  { from: 'WebUIShell', relation: 'coordinates', to: 'LocalGroupMutation', cardinality: '0..64', direction: 'downward' },
  { from: 'WebUIShell', relation: 'observes', to: 'MachineConnectionView', cardinality: '0..128', direction: 'downward' },
  { from: 'WebUIShell', relation: 'authenticates', to: 'AccountsSessionView', cardinality: '0..1', direction: 'forward' },
])

// @table:decisions object=ViewportProfile module=v2_webui
export const VIEWPORT_MODE_ROWS = Object.freeze([
  { state: 'evaluating_viewport', fact: 'narrow_width', op: 'select_mobile_mode', escalation: 'none', viewportMode: 'mobile', closeMobileNav: false },
  { state: 'evaluating_viewport', fact: 'portrait_compact', op: 'select_mobile_mode', escalation: 'none', viewportMode: 'mobile', closeMobileNav: false },
  { state: 'evaluating_viewport', fact: 'mobile_ua_compact', op: 'select_mobile_mode', escalation: 'none', viewportMode: 'mobile', closeMobileNav: false },
  { state: 'evaluating_viewport', fact: 'desktop_wide', op: 'select_desktop_mode', escalation: 'none', viewportMode: 'desktop', closeMobileNav: true },
])

// @table:decisions object=TerminalPaneProjection module=v2_webui
export const TERMINAL_PANE_PROJECTION_ROWS = Object.freeze([
  {
    state: 'projecting_pane',
    fact: 'attached_with_frames',
    op: 'render_attached_ready',
    escalation: 'none',
    terminalStatus: 'attached',
    isAttached: true,
    showPendingBanner: false,
    pendingMessage: null,
    errorCode: null,
    errorMessage: null,
    retryable: false,
    useHandleError: false,
  },
  {
    state: 'projecting_pane',
    fact: 'attached_awaiting_frame',
    op: 'render_attached_pending',
    escalation: 'await_first_frame',
    terminalStatus: 'attached',
    isAttached: true,
    showPendingBanner: true,
    pendingMessage: 'Waiting for the first terminal frame...',
    errorCode: null,
    errorMessage: null,
    retryable: true,
    useHandleError: false,
  },
  {
    state: 'projecting_pane',
    fact: 'visible_starting_clean',
    op: 'render_starting_pending',
    escalation: 'await_first_frame',
    terminalStatus: 'starting',
    isAttached: false,
    showPendingBanner: true,
    pendingMessage: 'Attaching this terminal and waiting for its first frame...',
    errorCode: 'TERMINAL_FRAME_PENDING',
    errorMessage: 'This terminal is attached and waiting for its first frame.',
    retryable: true,
    useHandleError: false,
  },
  {
    state: 'projecting_pane',
    fact: 'client_missing',
    op: 'render_client_unavailable',
    escalation: 'configure_terminal_port',
    terminalStatus: 'unavailable',
    isAttached: false,
    showPendingBanner: false,
    pendingMessage: null,
    errorCode: 'TERMINAL_CLIENT_UNAVAILABLE',
    errorMessage: 'Terminal client port is not configured.',
    retryable: true,
    useHandleError: false,
  },
  {
    state: 'projecting_pane',
    fact: 'pane_not_visible',
    op: 'render_not_loaded',
    escalation: 'focus_member',
    terminalStatus: 'not-loaded',
    isAttached: false,
    showPendingBanner: false,
    pendingMessage: null,
    errorCode: 'TERMINAL_NOT_LOADED',
    errorMessage: 'Terminal body is not loaded until this member receives focus.',
    retryable: false,
    useHandleError: false,
  },
  {
    state: 'projecting_pane',
    fact: 'handle_failed',
    op: 'render_handle_error',
    escalation: 'recover_session',
    terminalStatus: 'unavailable',
    isAttached: false,
    showPendingBanner: false,
    pendingMessage: null,
    errorCode: null,
    errorMessage: null,
    retryable: true,
    useHandleError: true,
  },
  {
    state: 'projecting_pane',
    fact: 'fallback_starting',
    op: 'render_starting_fallback',
    escalation: 'await_first_frame',
    terminalStatus: 'starting',
    isAttached: false,
    showPendingBanner: false,
    pendingMessage: null,
    errorCode: 'TERMINAL_FRAME_PENDING',
    errorMessage: 'This terminal is attached and waiting for its first frame.',
    retryable: true,
    useHandleError: false,
  },
])

// @table:decisions object=WebUIShell module=v2_webui
export const HEADER_CONN_PILL_ROWS = Object.freeze([
  { state: 'rendering_header', fact: 'accounts_checking', op: 'show_checking_accounts', escalation: 'none', labelMode: 'static', label: '正在检查 accounts 登录...' },
  { state: 'rendering_header', fact: 'accounts_unauthenticated', op: 'show_login_prompt', escalation: 'authenticate_accounts', labelMode: 'static', label: 'Accounts 登录后可用' },
  { state: 'rendering_header', fact: 'machines_ready', op: 'show_synced_machines', escalation: 'none', labelMode: 'count', label: 'Machines 已同步' },
  { state: 'rendering_header', fact: 'machines_loading', op: 'show_syncing_machines', escalation: 'none', labelMode: 'static', label: '正在同步机器目录...' },
  { state: 'rendering_header', fact: 'machines_unavailable', op: 'show_machines_unavailable', escalation: 'recover_daemon', labelMode: 'static', label: '机器目录不可用 (Unavailable)' },
])

// @table:decisions object=WebUIShell module=v2_webui
export const WORKSPACE_SCOPE_ERROR_ROWS = Object.freeze([
  { state: 'loading_workspace', fact: 'WORKSPACE_NOT_FOUND', op: 'flag_workspace_scope_error', escalation: 'select_workspace', isScopeError: true },
  { state: 'loading_workspace', fact: 'AUTH_FORBIDDEN', op: 'flag_workspace_scope_error', escalation: 'reauthorize_workspace', isScopeError: true },
  { state: 'loading_workspace', fact: 'WORKSPACE_FORBIDDEN', op: 'flag_workspace_scope_error', escalation: 'reauthorize_workspace', isScopeError: true },
  { state: 'loading_workspace', fact: 'OTHER_ERROR', op: 'preserve_general_error', escalation: 'retry_or_inspect', isScopeError: false },
])

// @table:decisions object=WorkTrackingMutation module=v2_webui
export const WORK_TRACKING_RETENTION_ROWS = Object.freeze([
  { state: 'handling_mutation_error', fact: 'terminal_failure_or_superseded', op: 'clear_retained_operation', escalation: 'none', retain: false, nextState: null },
  { state: 'handling_mutation_error', fact: 'operation_pending', op: 'retain_pending_operation', escalation: 'poll_pending_writes', retain: true, nextState: 'pending' },
  { state: 'handling_mutation_error', fact: 'outcome_unknown', op: 'retain_unknown_operation', escalation: 'reconcile_operation', retain: true, nextState: 'unknown' },
])

// @table:decisions object=AccountsSessionView module=v2_webui
export const ACCOUNTS_SESSION_ERROR_ROWS = Object.freeze([
  { state: 'checking_accounts_session', fact: 'auth_required', op: 'mark_unauthenticated', escalation: 'prompt_login', nextStatus: 'unauthenticated', exposeError: false },
  { state: 'checking_accounts_session', fact: 'service_failure', op: 'mark_accounts_error', escalation: 'surface_error', nextStatus: 'error', exposeError: true },
])

// @table:decisions object=MachineConnectionView module=v2_webui
export const MACHINE_ACTION_ROWS = Object.freeze([
  { state: 'mutating_machine_link', fact: 'connect-machine', op: 'invoke_connect_machine', escalation: 'recover_link', apiMethod: 'connectMachine', applyPayload: true, fallbackCode: 'MACHINE_CONNECT_FAILED' },
  { state: 'mutating_machine_link', fact: 'recover-machine', op: 'invoke_recover_machine', escalation: 'recover_link', apiMethod: 'recoverMachine', applyPayload: true, fallbackCode: 'MACHINE_RECOVER_FAILED' },
  { state: 'mutating_machine_link', fact: 'disconnect-machine', op: 'invoke_disconnect_machine', escalation: 'none', apiMethod: 'disconnectMachine', applyPayload: false, fallbackCode: 'MACHINE_DISCONNECT_FAILED' },
])

export const WEBUI_SHELL_COLD_POLICY = Object.freeze({
  viewport: Object.freeze({
    defaultWidthPx: 1440,
    defaultHeightPx: 900,
    narrowWidthPx: 960,
    portraitMaxAspect: 0.85,
    portraitMaxWidthPx: 1100,
    mobileUaMaxWidthPx: 1100,
    mobileUaMaxHeightPx: 540,
    mobileUaPattern: /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i,
    rows: VIEWPORT_MODE_ROWS,
  }),
  terminalPanes: Object.freeze({
    visiblePeerSlotCount: 4,
    terminalFollowThresholdPx: 5,
    healthyStatuses: Object.freeze(['attached', 'ready', 'online']),
    rows: TERMINAL_PANE_PROJECTION_ROWS,
  }),
  machineProjection: Object.freeze({
    defaultSource: 'connections',
    defaultStatus: 'unavailable',
    defaultFreshness: 'unavailable',
    actionRows: MACHINE_ACTION_ROWS,
  }),
  workspaceValidation: Object.freeze({
    defaultErrorCode: 'PROTOCOL_RESPONSE_INVALID',
    scopeMismatchCode: 'WORKSPACE_SCOPE_MISMATCH',
    scopeErrorRows: WORKSPACE_SCOPE_ERROR_ROWS,
  }),
  headerConnPillRows: HEADER_CONN_PILL_ROWS,
  workTrackingRetentionRows: WORK_TRACKING_RETENTION_ROWS,
  accountsSessionErrorRows: ACCOUNTS_SESSION_ERROR_ROWS,
  supportedTicketFilters: Object.freeze(['all', 'open', 'closed']),
  routeTitles: Object.freeze({
    sessions: 'Sessions 多终端工作台',
    board: 'Manager Board（当前工作区）',
    tickets: 'Tickets 任务单（当前工作区）',
    workspaces: 'Workspace 连接合并与分层治理',
    connections: '连接与机器恢复',
    setup: '初始化向导与全局配置',
  }),
  globalNavItems: Object.freeze([
    Object.freeze({ route: 'workspaces', label: 'Workspace 连接合并' }),
    Object.freeze({ route: 'connections', label: '连接与机器恢复' }),
    Object.freeze({ route: 'setup', label: '初始化向导' }),
  ]),
  errorFieldsByDomain: Object.freeze({
    workTracking: Object.freeze(['operation', 'operationRef', 'operationId', 'owningModule', 'providerStatus', 'retryDisposition']),
    localGroup: Object.freeze(['status', 'cause', 'details', 'owningModule', 'operationId', 'retryDisposition']),
    machine: Object.freeze(['owningModule', 'operationId', 'status']),
    accounts: Object.freeze(['owningModule', 'operationId', 'status', 'retryDisposition', 'cause', 'details']),
  }),
  formBindings: Object.freeze({
    'ticket-report-form': Object.freeze({
      selector: '#ticket-report-form',
      fields: Object.freeze([
        Object.freeze({ key: 'title', name: 'ticketTitle', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'description', name: 'ticketDescription', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'goalId', name: 'ticketGoalId', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'ownerMemberId', name: 'ticketOwnerMemberId', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'priority', name: 'ticketPriority', kind: 'number', fallback: 0 }),
      ]),
    }),
    'accounts-login-form': Object.freeze({
      selector: '#accounts-login-form',
      fields: Object.freeze([
        Object.freeze({ key: 'loginName', name: 'loginName', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'credential', name: 'credential', kind: 'string', fallback: '' }),
      ]),
    }),
    'ticket-append-report-form': Object.freeze({
      selector: '#ticket-append-report-form',
      fields: Object.freeze([
        Object.freeze({ key: 'body', name: 'ticketReportBody', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'reportKind', name: 'ticketReportKind', kind: 'string', fallback: 'status' }),
      ]),
    }),
    'workspace-group-create-form': Object.freeze({
      selector: '#workspace-group-create-form',
      fields: Object.freeze([
        Object.freeze({ key: 'name', name: 'groupName', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'parentGroupId', name: 'groupParentId', kind: 'nullable', fallback: null }),
      ]),
    }),
    'workspace-member-create-form': Object.freeze({
      selector: '#workspace-member-create-form',
      fields: Object.freeze([
        Object.freeze({ key: 'name', name: 'memberName', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'groupId', name: 'memberGroupId', kind: 'string', fallback: '' }),
      ]),
    }),
    'workspace-runtime-form': Object.freeze({
      selector: '#workspace-runtime-form',
      fields: Object.freeze([
        Object.freeze({ key: 'machineId', name: 'runtimeMachineId', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'hostKind', name: 'runtimeHostKind', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'agentKind', name: 'runtimeAgentKind', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'launchProfileRef', name: 'runtimeLaunchProfileRef', kind: 'string', fallback: '' }),
      ]),
    }),
    'workspace-binding-form': Object.freeze({
      selector: '#workspace-binding-form',
      fields: Object.freeze([
        Object.freeze({ key: 'sessionId', name: 'bindingSessionId', kind: 'string', fallback: '' }),
        Object.freeze({ key: 'anchor', name: 'bindingAnchor', kind: 'string', fallback: '' }),
      ]),
    }),
  }),
  layoutShortcuts: Object.freeze({
    'drag-border': (detail) => ({ op: { kind: 'dragBorder', ...detail }, returnResult: true }),
    'pan-zoom-preview': (detail) => ({ op: { kind: 'panZoomPreview', ...detail }, returnResult: true }),
    'preview-zoom-in': () => ({ op: { kind: 'panZoomPreview', zoomFactor: 1.2 }, returnResult: true }),
    'preview-zoom-out': () => ({ op: { kind: 'panZoomPreview', zoomFactor: 0.8 }, returnResult: true }),
    'preview-pan-up': () => ({ op: { kind: 'panZoomPreview', deltaX: 0, deltaY: -24, zoomFactor: 1 }, returnResult: true }),
    'preview-pan-down': () => ({ op: { kind: 'panZoomPreview', deltaX: 0, deltaY: 24, zoomFactor: 1 }, returnResult: true }),
    'preview-pan-left': () => ({ op: { kind: 'panZoomPreview', deltaX: -24, deltaY: 0, zoomFactor: 1 }, returnResult: true }),
    'preview-pan-right': () => ({ op: { kind: 'panZoomPreview', deltaX: 24, deltaY: 0, zoomFactor: 1 }, returnResult: true }),
    'switch-mobile-mode': (detail) => ({ op: { kind: 'switchMobileMode', mobileMode: detail.mobileMode || detail.mode || 'preview' }, returnResult: false }),
    'focus-prev-member': () => ({ op: { kind: 'stepMobileFocus', direction: 'prev' }, returnResult: false }),
    'focus-next-member': () => ({ op: { kind: 'stepMobileFocus', direction: 'next' }, returnResult: false }),
    'return-to-preview': () => ({ op: { kind: 'switchMobileMode', mobileMode: 'preview' }, returnResult: false }),
    'promote-primary': (detail) => ({ op: { kind: 'promotePrimary', memberId: detail.memberId }, returnResult: true }),
  }),
})

export { decideRow, lookupRow }
