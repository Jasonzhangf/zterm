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
  { state: 'projecting_pane', fact: 'attached_with_frames', op: 'render_attached_ready', escalation: 'none', terminalStatus: 'attached', isAttached: true, showPendingBanner: false, pendingMessage: null, errorCode: null, errorMessage: null, retryable: false, useHandleError: false },
  { state: 'projecting_pane', fact: 'attached_awaiting_frame', op: 'render_attached_pending', escalation: 'await_first_frame', terminalStatus: 'attached', isAttached: true, showPendingBanner: true, pendingMessage: 'Waiting for the first terminal frame...', errorCode: null, errorMessage: null, retryable: true, useHandleError: false },
  { state: 'projecting_pane', fact: 'visible_starting_clean', op: 'render_starting_pending', escalation: 'await_first_frame', terminalStatus: 'starting', isAttached: false, showPendingBanner: true, pendingMessage: 'Attaching this terminal and waiting for its first frame...', errorCode: 'TERMINAL_FRAME_PENDING', errorMessage: 'This terminal is attached and waiting for its first frame.', retryable: true, useHandleError: false },
  { state: 'projecting_pane', fact: 'client_missing', op: 'render_client_unavailable', escalation: 'configure_terminal_port', terminalStatus: 'unavailable', isAttached: false, showPendingBanner: false, pendingMessage: null, errorCode: 'TERMINAL_CLIENT_UNAVAILABLE', errorMessage: 'Terminal client port is not configured.', retryable: true, useHandleError: false },
  { state: 'projecting_pane', fact: 'pane_not_visible', op: 'render_not_loaded', escalation: 'focus_member', terminalStatus: 'not-loaded', isAttached: false, showPendingBanner: false, pendingMessage: null, errorCode: 'TERMINAL_NOT_LOADED', errorMessage: 'Terminal body is not loaded until this member receives focus.', retryable: false, useHandleError: false },
  { state: 'projecting_pane', fact: 'handle_failed', op: 'render_handle_error', escalation: 'recover_session', terminalStatus: 'unavailable', isAttached: false, showPendingBanner: false, pendingMessage: null, errorCode: null, errorMessage: null, retryable: true, useHandleError: true },
  { state: 'projecting_pane', fact: 'fallback_starting', op: 'render_starting_fallback', escalation: 'await_first_frame', terminalStatus: 'starting', isAttached: false, showPendingBanner: false, pendingMessage: null, errorCode: 'TERMINAL_FRAME_PENDING', errorMessage: 'This terminal is attached and waiting for its first frame.', retryable: true, useHandleError: false },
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

// @table:decisions object=WebUIShell module=v2_webui
export const FORM_SUBMISSION_ROWS = Object.freeze([
  { state: 'submitting_form', fact: 'accounts-login-form', op: 'login_accounts', escalation: 'none', handlerKey: 'login_accounts' },
  { state: 'submitting_form', fact: 'workspace-group-create-form', op: 'create_group', escalation: 'none', handlerKey: 'create_group' },
  { state: 'submitting_form', fact: 'workspace-member-create-form', op: 'create_member', escalation: 'none', handlerKey: 'create_member' },
  { state: 'submitting_form', fact: 'workspace-runtime-form', op: 'configure_runtime', escalation: 'none', handlerKey: 'configure_runtime' },
  { state: 'submitting_form', fact: 'workspace-binding-form', op: 'bind_session', escalation: 'none', handlerKey: 'bind_session' },
  { state: 'submitting_form', fact: 'ticket-report-form', op: 'report_ticket_form', escalation: 'none', handlerKey: 'report_ticket_form' },
  { state: 'submitting_form', fact: 'ticket-append-report-form', op: 'append_ticket_report', escalation: 'none', handlerKey: 'append_ticket_report' },
  { state: 'submitting_form', fact: 'default_property_form', op: 'save_member_properties', escalation: 'none', handlerKey: 'save_member_properties' },
])

// @table:decisions object=WebUIShell module=v2_webui
export const SHELL_ACTION_ROUTE_ROWS = Object.freeze([
  { state: 'dispatching_action', fact: 'navigate', op: 'navigate_route', escalation: 'none', handlerKey: 'navigate', targetRoute: null },
  { state: 'dispatching_action', fact: 'open-board', op: 'navigate_board', escalation: 'none', handlerKey: 'navigate_scoped', targetRoute: 'board' },
  { state: 'dispatching_action', fact: 'open-tickets', op: 'navigate_tickets', escalation: 'none', handlerKey: 'navigate_scoped', targetRoute: 'tickets' },
  { state: 'dispatching_action', fact: 'toggle-mobile-nav', op: 'toggle_mobile_nav', escalation: 'none', handlerKey: 'toggle_mobile_nav', targetRoute: null },
  { state: 'dispatching_action', fact: 'quick-switch-workspace', op: 'select_workspace', escalation: 'none', handlerKey: 'select_workspace', targetRoute: null },
  { state: 'dispatching_action', fact: 'select-workspace', op: 'select_workspace', escalation: 'none', handlerKey: 'select_workspace', targetRoute: null },
  { state: 'dispatching_action', fact: 'toggle-workspace-overflow', op: 'toggle_workspace_overflow', escalation: 'none', handlerKey: 'toggle_workspace_overflow', targetRoute: null },
  { state: 'dispatching_action', fact: 'filter-tickets', op: 'filter_tickets', escalation: 'none', handlerKey: 'filter_tickets', targetRoute: null },
  { state: 'dispatching_action', fact: 'open-workspace-ticket', op: 'open_workspace_ticket', escalation: 'none', handlerKey: 'open_workspace_ticket', targetRoute: 'tickets' },
  { state: 'dispatching_action', fact: 'create-group', op: 'create_group', escalation: 'none', handlerKey: 'create_group', targetRoute: null },
  { state: 'dispatching_action', fact: 'create-local-group', op: 'create_group', escalation: 'none', handlerKey: 'create_group', targetRoute: null },
  { state: 'dispatching_action', fact: 'create-member', op: 'create_member', escalation: 'none', handlerKey: 'create_member', targetRoute: null },
  { state: 'dispatching_action', fact: 'create-local-member', op: 'create_member', escalation: 'none', handlerKey: 'create_member', targetRoute: null },
  { state: 'dispatching_action', fact: 'configure-member-runtime', op: 'configure_runtime', escalation: 'none', handlerKey: 'configure_runtime', targetRoute: null },
  { state: 'dispatching_action', fact: 'configure-runtime', op: 'configure_runtime', escalation: 'none', handlerKey: 'configure_runtime', targetRoute: null },
  { state: 'dispatching_action', fact: 'bind-member-session', op: 'bind_session', escalation: 'none', handlerKey: 'bind_session', targetRoute: null },
  { state: 'dispatching_action', fact: 'bind-session', op: 'bind_session', escalation: 'none', handlerKey: 'bind_session', targetRoute: null },
  { state: 'dispatching_action', fact: 'restore-member-binding', op: 'restore_binding', escalation: 'none', handlerKey: 'restore_binding', targetRoute: null },
  { state: 'dispatching_action', fact: 'verify-member-binding', op: 'restore_binding', escalation: 'none', handlerKey: 'restore_binding', targetRoute: null },
  { state: 'dispatching_action', fact: 'filter-members-by-machine', op: 'filter_members_by_machine', escalation: 'none', handlerKey: 'filter_members_by_machine', targetRoute: null },
  { state: 'dispatching_action', fact: 'start-agent', op: 'reject_start_agent', escalation: 'unsupported', handlerKey: 'unsupported_agent', errorCode: 'AGENT_START_UNSUPPORTED' },
  { state: 'dispatching_action', fact: 'resume-agent', op: 'reject_resume_agent', escalation: 'unsupported', handlerKey: 'unsupported_agent', errorCode: 'AGENT_RESUME_UNSUPPORTED' },
  { state: 'dispatching_action', fact: 'create-goal', op: 'create_goal', escalation: 'none', handlerKey: 'create_goal', targetRoute: null },
  { state: 'dispatching_action', fact: 'create-workspace-goal', op: 'create_goal', escalation: 'none', handlerKey: 'create_goal', targetRoute: null },
  { state: 'dispatching_action', fact: 'report-ticket', op: 'create_ticket', escalation: 'none', handlerKey: 'create_ticket', targetRoute: null },
  { state: 'dispatching_action', fact: 'create-ticket', op: 'create_ticket', escalation: 'none', handlerKey: 'create_ticket', targetRoute: null },
  { state: 'dispatching_action', fact: 'append-ticket-report', op: 'append_ticket_report', escalation: 'none', handlerKey: 'append_ticket_report', targetRoute: null },
  { state: 'dispatching_action', fact: 'transition-ticket', op: 'transition_ticket', escalation: 'none', handlerKey: 'transition_ticket', targetRoute: null },
  { state: 'dispatching_action', fact: 'toggle-property', op: 'toggle_property', escalation: 'none', handlerKey: 'toggle_property', targetRoute: null },
  { state: 'dispatching_action', fact: 'cancel-form', op: 'cancel_form', escalation: 'none', handlerKey: 'cancel_form', targetRoute: null },
  { state: 'dispatching_action', fact: 'update-property-draft', op: 'update_property_draft', escalation: 'none', handlerKey: 'update_property_draft', targetRoute: null },
  { state: 'dispatching_action', fact: 'toggle-window-overflow', op: 'toggle_window_overflow', escalation: 'none', handlerKey: 'toggle_window_overflow', targetRoute: null },
  { state: 'dispatching_action', fact: 'open-overflow', op: 'toggle_window_overflow', escalation: 'none', handlerKey: 'toggle_window_overflow', targetRoute: null },
  { state: 'dispatching_action', fact: 'apply-layout-operation', op: 'apply_layout_operation', escalation: 'none', handlerKey: 'apply_layout_operation', targetRoute: null },
  { state: 'dispatching_action', fact: 'preview-zoom-reset', op: 'preview_zoom_reset', escalation: 'none', handlerKey: 'preview_zoom_reset', targetRoute: null },
  { state: 'dispatching_action', fact: 'enter-member-focus', op: 'enter_member_focus', escalation: 'none', handlerKey: 'enter_member_focus', targetRoute: null },
  { state: 'dispatching_action', fact: 'remove-stale-member', op: 'remove_stale_member', escalation: 'none', handlerKey: 'remove_stale_member', targetRoute: null },
  { state: 'dispatching_action', fact: 'send-terminal-input', op: 'send_terminal_input', escalation: 'none', handlerKey: 'send_terminal_input', targetRoute: null },
  { state: 'dispatching_action', fact: 'send-member-message', op: 'send_member_message', escalation: 'none', handlerKey: 'send_member_message', targetRoute: null },
  { state: 'dispatching_action', fact: 'select-member', op: 'select_member', escalation: 'none', handlerKey: 'select_member', targetRoute: null },
  { state: 'dispatching_action', fact: 'toggle-member', op: 'select_member', escalation: 'none', handlerKey: 'select_member', targetRoute: null },
  { state: 'dispatching_action', fact: 'select-goal', op: 'select_goal', escalation: 'none', handlerKey: 'select_goal', targetRoute: null },
  { state: 'dispatching_action', fact: 'select-ticket', op: 'select_ticket', escalation: 'none', handlerKey: 'select_ticket', targetRoute: null },
  { state: 'dispatching_action', fact: 'connect-machine', op: 'machine_action', escalation: 'recover_link', handlerKey: 'machine_action', targetRoute: null },
  { state: 'dispatching_action', fact: 'recover-machine', op: 'machine_action', escalation: 'recover_link', handlerKey: 'machine_action', targetRoute: null },
  { state: 'dispatching_action', fact: 'disconnect-machine', op: 'machine_action', escalation: 'none', handlerKey: 'machine_action', targetRoute: null },
  { state: 'dispatching_action', fact: 'list-machine-sessions', op: 'list_machine_sessions', escalation: 'none', handlerKey: 'list_machine_sessions', targetRoute: null },
  { state: 'dispatching_action', fact: 'logout-accounts', op: 'logout_accounts', escalation: 'none', handlerKey: 'logout_accounts', targetRoute: null },
  { state: 'dispatching_action', fact: 'retry-error', op: 'retry_surface', escalation: 'none', handlerKey: 'retry_surface', targetRoute: null },
  { state: 'dispatching_action', fact: 'retry-form', op: 'retry_surface', escalation: 'none', handlerKey: 'retry_surface', targetRoute: null },
])

const f = (key, name, kind = 'string', fallback = '') => Object.freeze({ key, name, kind, fallback })
const form = (selector, fields) => Object.freeze({ selector, fields: Object.freeze(fields) })

export const WEBUI_SHELL_COLD_POLICY = Object.freeze({
  viewport: Object.freeze({
    defaultWidthPx: 1440, defaultHeightPx: 900, narrowWidthPx: 960,
    portraitMaxAspect: 0.85, portraitMaxWidthPx: 1100, mobileUaMaxWidthPx: 1100, mobileUaMaxHeightPx: 540,
    mobileUaPattern: /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i,
    rows: VIEWPORT_MODE_ROWS,
  }),
  terminalPanes: Object.freeze({
    visiblePeerSlotCount: 4, terminalFollowThresholdPx: 5,
    healthyStatuses: Object.freeze(['attached', 'ready', 'online']),
    rows: TERMINAL_PANE_PROJECTION_ROWS,
  }),
  machineProjection: Object.freeze({
    defaultSource: 'connections', defaultStatus: 'unavailable', defaultFreshness: 'unavailable',
    actionRows: MACHINE_ACTION_ROWS,
  }),
  workspaceValidation: Object.freeze({
    defaultErrorCode: 'PROTOCOL_RESPONSE_INVALID', scopeMismatchCode: 'WORKSPACE_SCOPE_MISMATCH',
    scopeErrorRows: WORKSPACE_SCOPE_ERROR_ROWS,
  }),
  actionDispatch: Object.freeze({
    actionRows: SHELL_ACTION_ROUTE_ROWS,
    formRows: FORM_SUBMISSION_ROWS,
    unsupportedActionCode: 'UI_ACTION_UNSUPPORTED',
    unsupportedAgentMessage: 'Agent start and resume are not supported by this daemon composition.',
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
    'ticket-report-form': form('#ticket-report-form', [f('title', 'ticketTitle'), f('description', 'ticketDescription'), f('goalId', 'ticketGoalId'), f('ownerMemberId', 'ticketOwnerMemberId'), f('priority', 'ticketPriority', 'number', 0)]),
    'accounts-login-form': form('#accounts-login-form', [f('loginName', 'loginName'), f('credential', 'credential')]),
    'ticket-append-report-form': form('#ticket-append-report-form', [f('body', 'ticketReportBody'), f('reportKind', 'ticketReportKind', 'string', 'status')]),
    'workspace-group-create-form': form('#workspace-group-create-form', [f('name', 'groupName'), f('parentGroupId', 'groupParentId', 'nullable', null)]),
    'workspace-member-create-form': form('#workspace-member-create-form', [f('name', 'memberName'), f('groupId', 'memberGroupId')]),
    'workspace-runtime-form': form('#workspace-runtime-form', [f('machineId', 'runtimeMachineId'), f('hostKind', 'runtimeHostKind'), f('agentKind', 'runtimeAgentKind'), f('launchProfileRef', 'runtimeLaunchProfileRef')]),
    'workspace-binding-form': form('#workspace-binding-form', [f('sessionId', 'bindingSessionId'), f('anchor', 'bindingAnchor')]),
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
