import { createPropertyController } from '../controllers/property-controller.mjs'
import { createSessionController, normalizeTypedError } from '../controllers/session-controller.mjs'
import {
  extractFormSubmissionDetail,
  isWorkspaceScopeErrorCode,
  MACHINE_CONNECTION_PROJECTION_CHIP,
  preserveDomainTypedError,
  projectAccountsSession,
  resolveAccountsSessionFailure,
  resolveHeaderConnPill,
  resolveMachineActionSpec,
  resolveWorkTrackingRetention,
  TERMINAL_PANE_PROJECTION_CHIP,
  VIEWPORT_ADAPTATION_CHIP,
  WORKSPACE_RECORD_VALIDATION_CHIP,
  workTrackingOperationId,
} from '../controllers/shell-chips.mjs'
import { WEBUI_SHELL_COLD_POLICY } from '../state/ontology.mjs'
import { createDeliveryClient } from '../clients/delivery-client.mjs'
import {
  renderStatusBadge,
  renderErrorNotice,
  renderFormActions,
  renderWorkspaceTree,
  renderMemberPicker,
  renderMemberStatusList,
  renderWindowHeader,
  renderWindowFrame,
  renderPropertyPanel,
  renderGoalTicketList,
  renderTicketList,
  renderTicketDetail,
  renderDeliveryStatus,
} from '../components/index.mjs'
import {
  createLayoutStore,
  renderSplitLayout,
  renderSessionWorkbench,
  renderSessionPreviewCanvas,
  renderSessionFocusView,
  renderWorkspaceQuickSwitch,
} from '../features/sessions/index.mjs'
import {
  GLOBAL_ROUTES,
  WORKSPACE_ROUTES,
  isWorkspaceScopedRoute,
  parseNavigationTarget,
  resolveRoute,
  routeUrl,
} from './routes.mjs'
import { renderSetupPage } from '../pages/setup/index.mjs'
import { renderConnectionsPage } from '../pages/connections/index.mjs'
import { renderWorkspacesPage } from '../pages/workspaces/index.mjs'
import { renderSessionsPage } from '../pages/sessions/index.mjs'
import { renderBoardPage } from '../pages/board/index.mjs'
import { renderTicketsPage } from '../pages/tickets/index.mjs'

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function nowIso() {
  return new Date().toISOString()
}

function newOperationId(prefix) {
  return typeof globalThis.crypto?.randomUUID === 'function'
    ? `${prefix}-${globalThis.crypto.randomUUID()}`
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function retainWorkTrackingOperation(entry, {
  operation = null,
  operationId,
  kind,
  ticketId = null,
  state = 'pending',
} = {}) {
  const resolvedOperationId = operation?.operationRef?.operationId || operationId
  if (!resolvedOperationId) return
  const record = {
    operationId: resolvedOperationId,
    operationRef: operation?.operationRef ?? entry.workTrackingOperations.find((item) => item.operationId === resolvedOperationId)?.operationRef ?? null,
    kind: operation?.kind ?? kind,
    ticketId: operation?.bindingId ?? ticketId,
    state: operation?.state ?? state,
    observedAt: operation?.observedAt ?? Date.now(),
    operation,
  }
  const index = entry.workTrackingOperations.findIndex((item) => item.operationId === resolvedOperationId)
  if (index === -1) entry.workTrackingOperations.push(record)
  else entry.workTrackingOperations[index] = record
}

function clearWorkTrackingOperation(entry, operationId) {
  if (!operationId) return
  entry.workTrackingOperations = entry.workTrackingOperations.filter((item) => item.operationId !== operationId)
}

function memoryStorage() {
  const values = new Map()
  return {
    getItem: (key) => (values.has(key) ? values.get(key) : null),
    setItem: (key, value) => { values.set(key, String(value)) },
    removeItem: (key) => { values.delete(key) },
  }
}

export function isMobileUserAgent(userAgent = '', policy = WEBUI_SHELL_COLD_POLICY) {
  return policy.viewport.mobileUaPattern.test(String(userAgent || ''))
}

export function computeViewportMode(
  { width, height, userAgent = '' } = {},
  policy = WEBUI_SHELL_COLD_POLICY,
) {
  return VIEWPORT_ADAPTATION_CHIP.run(policy.viewport, { width, height, userAgent }).viewportMode
}

function typedShellError(code, category, message, retryable = false) {
  return normalizeTypedError({ code, category, message, retryable }, code)
}

function daemonUnavailableError(message = 'Daemon API port is not configured.') {
  return typedShellError('DAEMON_API_UNAVAILABLE', 'connection', message, true)
}

function workspaceSelectionRequiredError(message = 'Please select or create a workspace first.') {
  return typedShellError('WORKSPACE_SELECTION_REQUIRED', 'validation', message, false)
}

function managerSelectionRequiredError(message = 'Select a manager before loading the board.') {
  return typedShellError('BOARD_MANAGER_REQUIRED', 'validation', message, false)
}

function accountsLoginRequiredError() {
  return typedShellError('ACCOUNTS_LOGIN_REQUIRED', 'auth', 'Sign in with an accounts session before loading machines.', false)
}

function loadingLoadable() {
  return { status: 'loading', value: null, observedAt: null, freshness: 'loading', error: null }
}

function readyLoadable(value, observedAt = nowIso()) {
  return { status: 'ready', value, observedAt, freshness: 'fresh', error: null }
}

function unavailableLoadable(error) {
  return {
    status: 'unavailable',
    value: null,
    observedAt: nowIso(),
    freshness: 'unavailable',
    error: normalizeTypedError(error, 'DAEMON_API_UNAVAILABLE'),
  }
}

function projectMachineSessionCatalog(sessions) {
  return sessions.map((session) => ({
    name: String(session?.name ?? ''),
    backend: String(session?.backend ?? ''),
    stableId: String(session?.stableId ?? ''),
  }))
}

function buildHelpers() {
  return {
    renderStatusBadge,
    renderErrorNotice,
    renderFormActions,
    renderWorkspaceTree,
    renderMemberPicker,
    renderMemberStatusList,
    renderWindowHeader,
    renderWindowFrame,
    renderPropertyPanel,
    renderGoalTicketList,
    renderTicketList,
    renderTicketDetail,
    renderDeliveryStatus,
    renderWorkspaceQuickSwitch,
    renderSplitLayout,
    renderSessionWorkbench,
    renderSessionPreviewCanvas,
    renderSessionFocusView,
  }
}

function resolveDeliveryPort(injectedDeliveryClient, daemonApi) {
  if (injectedDeliveryClient) return injectedDeliveryClient
  if (
    daemonApi &&
    (typeof daemonApi.submitDelivery === 'function' ||
      typeof daemonApi.sendMessage === 'function' ||
      typeof daemonApi.offerFileTransfer === 'function')
  ) {
    return createDeliveryClient({
      transport: {
        async sendMessage(payload) {
          return typeof daemonApi.submitDelivery === 'function'
            ? daemonApi.submitDelivery(payload)
            : daemonApi.sendMessage(payload)
        },
        async offerFileTransfer(payload) {
          if (typeof daemonApi.offerFileTransfer === 'function') return daemonApi.offerFileTransfer(payload)
          if (typeof daemonApi.submitDelivery === 'function') return daemonApi.submitDelivery(payload)
          throw typedShellError('DELIVERY_CLIENT_UNAVAILABLE', 'delivery', 'File transfer transport is not configured.')
        },
      },
    })
  }
  return null
}

const WORKSPACE_PROJECTION_FIELDS = Object.freeze([
  'workspaceScopeError',
  'lastError',
  'transitionError',
  'transitionPending',
  'members',
  'groups',
  'membersLoadable',
  'goalsLoadable',
  'ticketsLoadable',
  'layout',
  'selectedMemberId',
  'ownerMemberSelected',
  'selectedGoalId',
  'selectedTicketId',
  'boardLoadable',
  'workTrackingOperations',
  'openPropertyByWindow',
  'overflowOpenByWindow',
  'machineFilter',
  'localGroupResults',
  'localGroupMemberResults',
  'localGroupPending',
  'localGroupPendingByMemberId',
  'receipts',
  'transfers',
])

export function createWebUIApp({
  daemonApi: injectedDaemonApi = null,
  terminalClient: injectedTerminalClient = null,
  deliveryClient: injectedDeliveryClient = null,
  terminalViewportFactory = null,
  storage = null,
  initialRoute = 'sessions',
  initialHash = null,
  initialWorkspaceId = null,
  viewportWidth = null,
  viewportHeight = null,
  userAgent = null,
  policy = WEBUI_SHELL_COLD_POLICY,
} = {}) {
  const resolvedWidth = typeof viewportWidth === 'number'
    ? viewportWidth
    : (typeof globalThis.innerWidth === 'number' && globalThis.innerWidth > 0 ? globalThis.innerWidth : policy.viewport.defaultWidthPx)
  const resolvedHeight = typeof viewportHeight === 'number'
    ? viewportHeight
    : (typeof globalThis.innerHeight === 'number' && globalThis.innerHeight > 0 ? globalThis.innerHeight : policy.viewport.defaultHeightPx)
  const resolvedUserAgent = typeof userAgent === 'string'
    ? userAgent
    : (typeof globalThis.navigator?.userAgent === 'string' ? globalThis.navigator.userAgent : '')

  const rawLocationHash = typeof initialHash === 'string'
    ? initialHash
    : (typeof globalThis.location?.hash === 'string' && globalThis.location.hash ? globalThis.location.hash : '')
  const parsedInitial = parseNavigationTarget(rawLocationHash || initialRoute, {
    fallbackRoute: resolveRoute(initialRoute, 'sessions'),
    fallbackWorkspaceId: initialWorkspaceId,
  })

  const daemonApi = injectedDaemonApi
  const terminalClient = injectedTerminalClient
  const deliveryClient = resolveDeliveryPort(injectedDeliveryClient, daemonApi)

  const browserStorage = (typeof window !== 'undefined' && typeof document !== 'undefined' && window.localStorage && typeof window.localStorage.getItem === 'function')
    ? window.localStorage
    : null
  const backingStorage = storage ?? browserStorage ?? memoryStorage()
  const layoutStore = createLayoutStore({ storage: backingStorage })
  const propertyController = createPropertyController({ daemonApi })
  const sessionController = createSessionController({
    daemonApi,
    terminalClient,
    deliveryClient,
    terminalViewportFactory,
    layoutStore,
    accountId: 'acc-default',
  })
  const helpers = buildHelpers()
  const workspaceDataById = new Map()

  const machineError = (error, fallback = 'MACHINE_ACTION_FAILED') =>
    preserveDomainTypedError('machine', error, fallback, policy)
  const accountsError = (error, fallback = 'ACCOUNTS_ACTION_FAILED') =>
    preserveDomainTypedError('accounts', error, fallback, policy)
  const localGroupError = (error, fallback) =>
    preserveDomainTypedError('localGroup', error, fallback, policy)

  function validateScopedRecord(record, expectedWorkspaceId, requiredStringFields = [], errorCode, extra = {}) {
    return WORKSPACE_RECORD_VALIDATION_CHIP.run(policy.workspaceValidation, {
      record,
      expectedWorkspaceId,
      requiredStringFields,
      errorCode,
      ...extra,
    })
  }

  function ensureWorkspaceEntry(workspaceId) {
    const key = String(workspaceId || '')
    if (!workspaceDataById.has(key)) {
      workspaceDataById.set(key, {
        workspaceId: key,
        workspace: null,
        workspaceScopeError: null,
        lastError: null,
        transitionError: null,
        transitionPending: false,
        members: [],
        groups: [],
        membersLoadable: loadingLoadable(),
        goalsLoadable: loadingLoadable(),
        ticketsLoadable: loadingLoadable(),
        layout: null,
        selectedMemberId: null,
        ownerMemberSelected: false,
        selectedGoalId: null,
        selectedTicketId: null,
        boardLoadable: loadingLoadable(),
        workTrackingOperations: [],
        activeTicketFilter: 'all',
        openPropertyByWindow: {},
        overflowOpenByWindow: {},
        machineFilter: '',
        localGroupResults: {},
        localGroupMemberResults: {},
        localGroupPending: { group: false, member: false },
        localGroupPendingByMemberId: {},
        localGroupScopeEpoch: 0,
        receipts: [],
        transfers: [],
        requestSeq: 0,
      })
    }
    return workspaceDataById.get(key)
  }

  const initialViewport = VIEWPORT_ADAPTATION_CHIP.run(policy.viewport, {
    width: resolvedWidth,
    height: resolvedHeight,
    userAgent: resolvedUserAgent,
  })

  const state = {
    activeRoute: parsedInitial.route,
    route: parsedInitial.route,
    routeScope: isWorkspaceScopedRoute(parsedInitial.route) ? 'workspace' : 'global',
    viewportWidth: initialViewport.width,
    viewportHeight: initialViewport.height,
    userAgent: resolvedUserAgent,
    viewportMode: initialViewport.viewportMode,
    mobileNavOpen: false,
    workspaces: [],
    workspacesLoadable: loadingLoadable(),
    accountsSession: { status: 'checking', account: null, error: null, pending: false },
    activeWorkspaceId: parsedInitial.workspaceId ?? initialWorkspaceId ?? null,
    explicitRequestedWorkspaceId: parsedInitial.explicitWorkspace ? parsedInitial.workspaceId : (initialWorkspaceId ?? null),
    workspaceScopeError: null,
    members: [],
    groups: [],
    membersLoadable: loadingLoadable(),
    connectionsLoadable: loadingLoadable(),
    machineConnections: {},
    machineSessions: {},
    machineDirectoryObservation: null,
    layout: null,
    selectedMemberId: null,
    ownerMemberSelected: false,
    selectedGoalId: null,
    selectedTicketId: null,
    boardLoadable: loadingLoadable(),
    workTrackingOperations: [],
    activeTicketFilter: 'all',
    transitionPending: false,
    transitionError: null,
    ticketsLoadable: loadingLoadable(),
    goalsLoadable: loadingLoadable(),
    bootstrap: { status: 'loading', value: null, error: null },
    formPending: false,
    lastError: null,
    receipts: [],
    transfers: [],
    openPropertyByWindow: {},
    overflowOpenByWindow: {},
    workspaceOverflowOpen: false,
    propertyLoading: false,
    machineFilter: '',
    localGroupResults: {},
    localGroupMemberResults: {},
    localGroupPending: { group: false, member: false },
    localGroupPendingByMemberId: {},
    workspaceDataById,
    mountedRoot: null,
    document: null,
  }

  let initialized = false
  let accountsSessionChecked = false
  let suppressHashListener = false
  const listeners = new Set()

  function notify() {
    for (const listener of listeners) listener(state)
  }

  function commitRender() {
    notify()
    render()
  }

  function syncAndRenderActive(workspaceId) {
    if (state.activeWorkspaceId === workspaceId) {
      syncActiveWorkspaceProjection()
      notify()
      render()
    }
  }

  const unsubscribeTerminalStatus = typeof terminalClient?.subscribeStatus === 'function'
    ? terminalClient.subscribeStatus(() => {
        if (!state.mountedRoot) return
        syncActiveWorkspaceProjection()
        render()
        notify()
      })
    : null

  function updateLocationHash(route, workspaceId) {
    if (typeof globalThis.location !== 'undefined' && globalThis.location) {
      try {
        const nextHash = routeUrl(route, isWorkspaceScopedRoute(route) ? workspaceId : null)
        if (globalThis.location.hash !== nextHash) {
          suppressHashListener = true
          globalThis.location.hash = nextHash
          suppressHashListener = false
        }
      } catch {
        suppressHashListener = false
      }
    }
  }

  function setRoute(route, workspaceId = state.activeWorkspaceId) {
    state.activeRoute = route
    state.route = route
    state.routeScope = isWorkspaceScopedRoute(route) ? 'workspace' : 'global'
    updateLocationHash(route, workspaceId)
  }

  function syncActiveWorkspaceProjection() {
    const wsId = state.activeWorkspaceId
    if (!wsId) {
      Object.assign(state, {
        workspaceScopeError: null,
        members: [],
        groups: [],
        layout: null,
        selectedMemberId: null,
        ownerMemberSelected: false,
        selectedGoalId: null,
        selectedTicketId: null,
        activeTicketFilter: 'all',
        transitionPending: false,
        transitionError: null,
        boardLoadable: loadingLoadable(),
        workTrackingOperations: [],
        openPropertyByWindow: {},
        overflowOpenByWindow: {},
        machineFilter: '',
        localGroupResults: {},
        localGroupMemberResults: {},
        localGroupPending: { group: false, member: false },
        localGroupPendingByMemberId: {},
        receipts: [],
        transfers: [],
      })
      if (state.workspacesLoadable.status === 'unavailable') {
        const err = state.workspacesLoadable.error || daemonUnavailableError()
        state.membersLoadable = unavailableLoadable(err)
        state.goalsLoadable = unavailableLoadable(err)
        state.ticketsLoadable = unavailableLoadable(err)
        state.lastError = err
      } else {
        state.membersLoadable = readyLoadable([])
        state.goalsLoadable = readyLoadable([])
        state.ticketsLoadable = readyLoadable([])
        state.lastError = null
      }
      return
    }

    const entry = ensureWorkspaceEntry(wsId)
    for (const field of WORKSPACE_PROJECTION_FIELDS) {
      state[field] = entry[field]
    }
    state.activeTicketFilter = entry.activeTicketFilter || 'all'
  }

  function visibleMemberIdsForProjection() {
    const members = state.members || []
    const layout = state.layout
    if (members.length === 0 && !layout) return []
    const available = new Set(members.map((member) => String(member.memberId)))
    const primary = layout?.primaryMemberId || members[0]?.memberId || null
    const peers = layout?.peerMemberIds || members.slice(1).map((member) => member.memberId)
    return [...new Set([primary, ...(peers || []).slice(0, policy.terminalPanes.visiblePeerSlotCount)].map(String))]
      .filter((memberId) => available.has(memberId))
  }

  function renderViewportInnerHtml(member, handle) {
    if (typeof terminalViewportFactory === 'function') {
      const rendered = terminalViewportFactory({ member, handle })
      return typeof rendered === 'string' ? rendered : (rendered?.html || '')
    }
    if (terminalViewportFactory && typeof terminalViewportFactory.renderViewport === 'function') {
      const rendered = terminalViewportFactory.renderViewport({ member, handle })
      return typeof rendered === 'string' ? rendered : (rendered?.html || '')
    }
    if (typeof handle.renderViewportHtml === 'function') {
      return handle.renderViewportHtml(member)
    }
    if (typeof handle.viewportHtml === 'string') {
      return handle.viewportHtml
    }
    return `<div class="terminal-mount-slot" data-terminal-mount="true" data-member-id="${esc(member.memberId)}" data-handle-id="${esc(handle.handleId || '')}" data-session-id="${esc(handle.sessionId || member.sessionId || '')}"></div>`
  }

  function terminalBodiesForMembers(members) {
    const out = {}
    const visibleMemberIds = new Set(visibleMemberIdsForProjection())
    for (const member of members) {
      const memberId = String(member.memberId)
      const handle = sessionController.getTerminalHandle(member.memberId)
      const pane = TERMINAL_PANE_PROJECTION_CHIP.run(policy.terminalPanes, {
        member,
        handle,
        memberRuntimeState: sessionController.getMemberState(member.memberId),
        isVisible: visibleMemberIds.has(memberId),
        hasTerminalClient: Boolean(terminalClient),
      })
      const pendingHtml = pane.showPendingBanner
        ? `<div class="v2-terminal-pending" data-terminal-pending="true" role="status" aria-live="polite"><span>${esc(pane.pendingMessage)}</span><code>TERMINAL_FRAME_PENDING</code></div>`
        : ''
      if (pane.isAttached) {
        const inner = renderViewportInnerHtml(member, handle)
        out[member.memberId] = `<div class="terminal-viewport" data-terminal-body="true" data-terminal-status="attached" data-member-id="${esc(member.memberId)}" data-handle-id="${esc(handle.handleId || '')}" data-session-id="${esc(handle.sessionId || member.sessionId || '')}">${pendingHtml}${inner}<div class="terminal-scroll-owner">Scroll stays inside this terminal.</div></div>`
      } else {
        const noticeHtml = renderErrorNotice({ error: pane.error }).html
        out[member.memberId] = `<div class="terminal-viewport" data-terminal-body="true" data-terminal-status="${pane.terminalStatus}" data-member-id="${esc(member.memberId)}">${pendingHtml}${noticeHtml}<div class="terminal-scroll-owner">Scroll stays inside this terminal.</div></div>`
      }
    }
    return out
  }

  function resolveWindowMemberId(windowId, explicitMemberId = null) {
    if (explicitMemberId) return explicitMemberId
    return propertyController.openWindowMemberMap?.get?.(windowId)
      || (windowId === 'window-primary'
        ? (state.layout?.primaryMemberId || state.members[0]?.memberId)
        : String(windowId || '').replace(/^window-(?:peer-)?/, ''))
  }

  function propertyPanelsByWindow() {
    const out = {}
    for (const [windowId, isOpen] of Object.entries(state.openPropertyByWindow)) {
      if (!isOpen) continue
      const boundMemberId = resolveWindowMemberId(windowId)
      if (!boundMemberId) continue
      const memberState = propertyController.getMemberState(boundMemberId)
      const memberDelivery = sessionController.getMemberState(boundMemberId)
      const memberReceipts = (memberDelivery?.receipts || [])
        .filter((r) => r.receiptId || r.deliveryRef)
        .map((r) => ({ ...r, deliveryRef: r.deliveryRef ?? r.receiptId ?? '' }))
      const memberTransfers = (state.transfers || []).filter((t) => t?.target?.memberId === boundMemberId)
      const deliveryHtml = renderDeliveryStatus({
        receipts: memberReceipts,
        transfers: memberTransfers,
        error: memberDelivery?.lastError || null,
      }).html
      const panelHtml =
        renderPropertyPanel({
          windowId,
          memberId: boundMemberId,
          propertiesLoadable: memberState.propertiesLoadable,
          draft: memberState.draft,
          saving: memberState.saving,
          saveError: memberState.saveError,
        }).html +
        `<div class="v2-member-delivery-drawer" data-role="member-delivery-status" data-member-id="${esc(boundMemberId)}">${deliveryHtml}</div>`
      out[windowId] = panelHtml
      out[`window-${boundMemberId}`] = panelHtml
      out[`window-peer-${boundMemberId}`] = panelHtml
    }
    return out
  }

  function activeWorkspaceRecord() {
    if (!state.activeWorkspaceId) return null
    const entry = workspaceDataById.get(String(state.activeWorkspaceId))
    return entry?.workspace || state.workspaces.find((ws) => ws.workspaceId === state.activeWorkspaceId) || null
  }

  function sessionsState() {
    return {
      ...state,
      activeWorkspace: activeWorkspaceRecord(),
      layout: state.layout || {
        primaryMemberId: state.members[0]?.memberId ?? null,
        peerMemberIds: state.members.slice(1).map((member) => member.memberId),
        mobileMode: 'preview',
        focusedMemberId: state.members[0]?.memberId ?? null,
        previewViewport: { zoom: 1, panX: 0, panY: 0 },
        openPropertyByWindow: state.openPropertyByWindow,
      },
      terminalBodiesByMember: terminalBodiesForMembers(state.members),
      propertyPanelsByWindow: propertyPanelsByWindow(),
    }
  }

  function renderPage() {
    const activeWorkspace = activeWorkspaceRecord()
    switch (state.activeRoute) {
      case 'setup':
        return renderSetupPage({ ...state, bootstrap: state.bootstrap }, helpers)
      case 'connections':
        return renderConnectionsPage({
          ...state,
          machinesLoadable: state.connectionsLoadable,
          machines: state.connectionsLoadable.value || [],
        }, helpers)
      case 'workspaces':
        return renderWorkspacesPage({ ...state }, helpers)
      case 'board':
        return renderBoardPage({ ...state, activeWorkspace }, helpers)
      case 'tickets':
        return renderTicketsPage({
          ...state,
          activeWorkspace,
          activeFilter: state.activeTicketFilter || 'all',
        }, helpers)
      default:
        return renderSessionsPage(sessionsState(), helpers)
    }
  }

  function buildBreadcrumbHtml() {
    const pageTitle = policy.routeTitles[state.activeRoute] || state.activeRoute
    if (isWorkspaceScopedRoute(state.activeRoute)) {
      const activeWs = activeWorkspaceRecord()
      const wsPath = activeWs?.path || activeWs?.name || state.activeWorkspaceId || '未选择 Workspace'
      return `<span>分层 Workspace</span><span class="sep">/</span><span data-role="breadcrumb-workspace">${esc(wsPath)}</span><span class="sep">/</span><span class="current" data-role="breadcrumb-page">${esc(pageTitle)}</span>`
    }
    return `<span>全局连接与配置</span><span class="sep">/</span><span class="current" data-role="breadcrumb-page">${esc(pageTitle)}</span>`
  }

  function renderShell() {
    const page = renderPage()
    const sidebarTreeHtml = renderWorkspaceTree({
      workspacesLoadable: state.workspacesLoadable,
      activeWorkspaceId: state.activeWorkspaceId,
      variant: 'sidebar',
    }).html

    const globalNavHtml = policy.globalNavItems.map((item) => {
      const isCurrent = state.activeRoute === item.route
      return `<button type="button" class="nav-item v2-nav-item${isCurrent ? ' active' : ''}" data-action="navigate" data-route="${item.route}" data-route-scope="global" aria-current="${isCurrent}"><span class="label">${esc(item.label)}</span></button>`
    }).join('')

    const { connStatus, connDotClass, connLabel } = resolveHeaderConnPill(
      state.accountsSession.status,
      state.connectionsLoadable,
      policy,
    )
    const viewportBadge = state.viewportMode === 'mobile'
      ? `自适应窄屏 (${state.viewportWidth}×${state.viewportHeight})`
      : `自适应桌面 (${state.viewportWidth}×${state.viewportHeight})`
    const errors = state.lastError && !state.workspaceScopeError
      ? renderErrorNotice({ error: state.lastError }).html
      : ''

    return {
      page,
      html: `
        <div class="app-shell v2-app-shell" data-component="app-shell" data-route="${esc(state.activeRoute)}" data-route-scope="${esc(state.routeScope)}" data-workspace-id="${esc(state.activeWorkspaceId || '')}" data-viewport-mode="${esc(state.viewportMode)}" data-mobile-nav-open="${state.mobileNavOpen}">
          <aside class="sidebar v2-sidebar${state.mobileNavOpen ? ' mobile-open' : ''}" id="app-sidebar" data-role="app-sidebar" data-mobile-open="${state.mobileNavOpen}">
            <div class="brand-row">
              <div class="brand-logo v2-brand"><span class="brand-mark">Z</span> Zterm <span>V2</span></div>
              <button type="button" class="btn btn-sm sidebar-sub-btn" data-action="navigate" data-route="workspaces" title="新建或挂载子工作区">+ 子层</button>
            </div>
            <div class="nav-zone" data-nav-zone="workspace-tree">
              <div class="nav-section-title">分层 Workspace</div>
              <div id="workspace-tree" data-role="sidebar-workspace-tree">${sidebarTreeHtml}</div>
            </div>
            <div class="nav-zone" data-nav-zone="global-config">
              <div class="nav-section-title">全局连接与配置</div>
              <nav class="nav-tree v2-nav" data-role="global-navigation" data-nav-scope="global">
                ${globalNavHtml}
              </nav>
            </div>
          </aside>
          <div class="main-area v2-main-area">
            <header class="top-header v2-app-header" data-role="top-header">
              <div class="header-left">
                <button type="button" class="btn btn-sm mobile-nav-toggle" id="mobile-nav-toggle-btn" data-action="toggle-mobile-nav" aria-expanded="${state.mobileNavOpen}">☰ 导航</button>
                <div class="breadcrumb" id="header-breadcrumb" data-role="header-breadcrumb">${buildBreadcrumbHtml()}</div>
              </div>
              <div class="header-right">
                <span class="conn-pill" id="header-conn-pill" data-role="header-conn-pill" data-status="${connStatus}">
                  <span class="dot ${connDotClass}"></span>
                  <span id="header-conn-label">${esc(connLabel)}</span>
                </span>
                <a class="badge badge-neutral" data-role="terminal-open-link" href="/features/terminal/index.html">终端 TUI</a>
                <span class="badge badge-neutral" data-role="header-viewport-badge" data-viewport-mode="${esc(state.viewportMode)}">${esc(viewportBadge)}</span>
              </div>
            </header>
            <main class="page-body v2-app-content" id="page-body">
              ${errors}
              ${page.html}
            </main>
          </div>
        </div>
      `,
    }
  }

  const pendingFrameWatches = new Set()
  const terminalStashByMemberId = new Map()

  function clearPendingFrameWatches() {
    for (const stop of pendingFrameWatches) stop()
    pendingFrameWatches.clear()
  }

  function watchPendingFrame(viewport, memberId) {
    if (!viewport || typeof viewport.querySelector !== 'function') return
    const notice = viewport.querySelector('[data-terminal-pending="true"]')
    if (!notice) return
    const handle = sessionController.getTerminalHandle(memberId)
    if (!handle || typeof handle.getSnapshot !== 'function') {
      notice.remove()
      return
    }
    const frameCount = () => {
      const snapshot = handle.getSnapshot()
      return Number.isFinite(snapshot?.deliveredFrameCount) ? snapshot.deliveredFrameCount : 0
    }
    if (frameCount() > 0) {
      notice.remove()
      return
    }
    const canSubscribe = typeof handle.subscribe === 'function'
    if (!canSubscribe && typeof setInterval !== 'function') return
    let unsubscribeFrame = null
    let timer = null
    let stopped = false
    function stop() {
      if (stopped) return
      stopped = true
      unsubscribeFrame?.()
      if (timer !== null) clearInterval(timer)
      pendingFrameWatches.delete(stop)
    }
    const removeWhenFrameReady = () => {
      if (!viewport.isConnected) {
        stop()
        return
      }
      if (frameCount() > 0) {
        notice.remove()
        stop()
      }
    }
    pendingFrameWatches.add(stop)
    if (canSubscribe) unsubscribeFrame = handle.subscribe(removeWhenFrameReady)
    else timer = setInterval(removeWhenFrameReady, 400)
  }

  function mountTerminalViewportsIfNeeded() {
    if (!state.mountedRoot || typeof state.mountedRoot.querySelectorAll !== 'function') return
    for (const slot of state.mountedRoot.querySelectorAll('[data-terminal-mount="true"]')) {
      const memberId = slot.getAttribute('data-member-id')
      const handle = memberId ? sessionController.getTerminalHandle(memberId) : null
      if (!handle) continue
      if (terminalViewportFactory && typeof terminalViewportFactory.mount === 'function') {
        terminalViewportFactory.mount(slot, { memberId, handle })
      } else if (typeof handle.mount === 'function') {
        handle.mount(slot)
      }
      watchPendingFrame(slot.closest?.('.terminal-viewport'), memberId)
    }
  }

  function stashTerminalViewports() {
    if (!state.mountedRoot || typeof state.mountedRoot.querySelectorAll !== 'function') return
    if (typeof document === 'undefined' || !document.createElement || !document.body) return
    for (const slot of state.mountedRoot.querySelectorAll('[data-terminal-mount="true"]')) {
      const memberId = slot.getAttribute('data-member-id')
      const rendererElement = slot.firstElementChild
      if (!memberId || !rendererElement) continue
      let stash = terminalStashByMemberId.get(memberId)
      if (!stash) {
        stash = document.createElement('div')
        stash.setAttribute('data-role', 'terminal-renderer-stash')
        stash.setAttribute('data-member-id', memberId)
        Object.assign(stash.style, {
          position: 'fixed',
          left: '-20000px',
          top: '0',
          visibility: 'hidden',
          pointerEvents: 'none',
        })
        document.body.appendChild(stash)
        terminalStashByMemberId.set(memberId, stash)
      }
      stash.style.width = `${Math.max(1, slot.clientWidth || rendererElement.clientWidth || 320)}px`
      stash.style.height = `${Math.max(1, slot.clientHeight || rendererElement.clientHeight || 200)}px`
      stash.appendChild(rendererElement)
    }
  }

  function captureTerminalScrollState() {
    const snapshots = new Map()
    if (!state.mountedRoot || typeof state.mountedRoot.querySelectorAll !== 'function') return snapshots
    for (const viewport of state.mountedRoot.querySelectorAll('.terminal-viewport[data-member-id]')) {
      const memberId = viewport.getAttribute('data-member-id')
      if (!memberId) continue
      const scrollTop = Number(viewport.scrollTop) || 0
      const scrollHeight = Number(viewport.scrollHeight) || 0
      const clientHeight = Number(viewport.clientHeight) || 0
      snapshots.set(memberId, {
        scrollTop,
        atBottom: scrollHeight - scrollTop - clientHeight <= policy.terminalPanes.terminalFollowThresholdPx,
      })
    }
    return snapshots
  }

  function restoreTerminalScrollState(snapshots) {
    if (!snapshots || snapshots.size === 0 || !state.mountedRoot || typeof state.mountedRoot.querySelectorAll !== 'function') return
    for (const viewport of state.mountedRoot.querySelectorAll('.terminal-viewport[data-member-id]')) {
      const snapshot = snapshots.get(viewport.getAttribute('data-member-id'))
      if (!snapshot) continue
      viewport.scrollTop = snapshot.atBottom
        ? viewport.scrollHeight
        : Math.min(snapshot.scrollTop, viewport.scrollHeight)
    }
  }

  function render() {
    const shell = renderShell()
    if (state.mountedRoot && typeof state.mountedRoot === 'object') {
      clearPendingFrameWatches()
      stashTerminalViewports()
      const scrollSnapshots = captureTerminalScrollState()
      state.mountedRoot.innerHTML = shell.html
      mountTerminalViewportsIfNeeded()
      restoreTerminalScrollState(scrollSnapshots)
    }
    return shell
  }

  async function loadScopedCollection(entry, seq, {
    portMethod,
    portMissingMsg,
    loadableField,
    selectedIdField,
    idKey,
    requiredFields,
    invalidCode,
    invalidArrayMsg,
    unavailableCode,
    fetchItems,
  }) {
    if (!daemonApi || typeof daemonApi[portMethod] !== 'function') {
      if (entry.requestSeq === seq) {
        entry[loadableField] = unavailableLoadable(daemonUnavailableError(portMissingMsg))
      }
      return
    }
    try {
      const items = await fetchItems()
      if (entry.requestSeq !== seq) return
      if (!Array.isArray(items)) {
        throw typedShellError(invalidCode, 'protocol', invalidArrayMsg, false)
      }
      const validated = items.map((item) => validateScopedRecord(
        item,
        entry.workspaceId,
        requiredFields,
        invalidCode,
        { stampWorkspace: true },
      ))
      entry[loadableField] = readyLoadable(validated)
      if (!entry[selectedIdField] || !validated.some((x) => x[idKey] === entry[selectedIdField])) {
        entry[selectedIdField] = validated[0]?.[idKey] || null
      }
    } catch (error) {
      if (entry.requestSeq === seq) {
        const typed = normalizeTypedError(error, unavailableCode)
        entry[loadableField] = unavailableLoadable(typed)
        entry.lastError = typed
      }
    }
  }

  async function loadWorkspaceScopedResources(workspaceId, seq) {
    const entry = ensureWorkspaceEntry(workspaceId)

    await loadScopedCollection(entry, seq, {
      portMethod: 'listTickets',
      portMissingMsg: 'Ticket service port is not configured.',
      loadableField: 'ticketsLoadable',
      selectedIdField: 'selectedTicketId',
      idKey: 'ticketId',
      requiredFields: ['ticketId', 'title', 'status'],
      invalidCode: 'TICKET_RESPONSE_INVALID',
      invalidArrayMsg: 'listTickets did not return an array.',
      unavailableCode: 'TICKETS_UNAVAILABLE',
      fetchItems: () => daemonApi.listTickets({
        workspaceId,
        status: entry.activeTicketFilter && entry.activeTicketFilter !== 'all' ? entry.activeTicketFilter : undefined,
      }),
    })

    await loadScopedCollection(entry, seq, {
      portMethod: 'listGoals',
      portMissingMsg: 'Goal board port is not configured.',
      loadableField: 'goalsLoadable',
      selectedIdField: 'selectedGoalId',
      idKey: 'goalId',
      requiredFields: ['goalId', 'title', 'status'],
      invalidCode: 'GOAL_RESPONSE_INVALID',
      invalidArrayMsg: 'listGoals did not return an array.',
      unavailableCode: 'GOALS_UNAVAILABLE',
      fetchItems: () => daemonApi.listGoals({ workspaceId }),
    })

    if (!daemonApi || typeof daemonApi.queryManagerBoard !== 'function') {
      if (entry.requestSeq === seq) {
        entry.boardLoadable = unavailableLoadable(daemonUnavailableError('Manager board port is not configured.'))
      }
    } else if (!entry.ownerMemberSelected || !entry.selectedMemberId) {
      if (entry.requestSeq === seq) {
        entry.boardLoadable = unavailableLoadable(managerSelectionRequiredError())
      }
    } else {
      try {
        const board = await daemonApi.queryManagerBoard({ workspaceId, managerId: entry.selectedMemberId })
        if (entry.requestSeq === seq) {
          validateScopedRecord(board, workspaceId, [], 'BOARD_RESPONSE_INVALID', {
            requiredArrayFields: [
              { field: 'goals', message: 'queryManagerBoard did not return goal and member status arrays.' },
              { field: 'memberStatuses', message: 'queryManagerBoard did not return goal and member status arrays.' },
            ],
          })
          entry.boardLoadable = readyLoadable(board, new Date(board.observedAt).toISOString())
        }
      } catch (error) {
        if (entry.requestSeq === seq) {
          const typed = normalizeTypedError(error, 'BOARD_UNAVAILABLE')
          entry.boardLoadable = unavailableLoadable(typed)
          entry.lastError = typed
        }
      }
    }

    if (entry.requestSeq === seq) {
      syncAndRenderActive(workspaceId)
    }
  }

  function makeLocalGroupScope(entry, memberId = null) {
    return {
      workspaceId: String(entry.workspaceId),
      epoch: Number(entry.localGroupScopeEpoch),
      memberId: memberId === null ? null : String(memberId ?? entry.selectedMemberId ?? ''),
    }
  }

  function localGroupScopeChanged(entry, scope) {
    return (
      state.activeWorkspaceId !== scope.workspaceId ||
      Number(entry.localGroupScopeEpoch) !== scope.epoch ||
      (scope.memberId !== null && String(entry.selectedMemberId ?? '') !== scope.memberId)
    )
  }

  function setMemberLocalGroupPending(entry, memberId, operation, pending) {
    if (!memberId) return
    entry.localGroupPendingByMemberId = {
      ...entry.localGroupPendingByMemberId,
      [memberId]: {
        ...entry.localGroupPendingByMemberId[memberId],
        [operation]: pending === true,
      },
    }
  }

  async function loadMemberRuntimeProjection(workspaceId, memberId) {
    if (!daemonApi || typeof daemonApi.getMemberRuntime !== 'function') return null
    const entry = ensureWorkspaceEntry(workspaceId)
    const requestSeq = entry.requestSeq
    const scope = makeLocalGroupScope(entry, memberId)
    let runtimeProjection
    try {
      runtimeProjection = await daemonApi.getMemberRuntime({ workspaceId, memberId })
    } catch {
      return null
    }
    if (
      entry.requestSeq !== requestSeq ||
      String(entry.workspaceId) !== scope.workspaceId ||
      Number(entry.localGroupScopeEpoch) !== scope.epoch ||
      String(entry.selectedMemberId ?? '') !== scope.memberId ||
      state.activeWorkspaceId !== workspaceId
    ) {
      return null
    }

    const memberIndex = entry.members.findIndex((item) => item.memberId === memberId)
    if (memberIndex === -1) return null
    const current = entry.members[memberIndex]
    const projectedMember = runtimeProjection.member || current
    const updatedMember = {
      ...current,
      ...projectedMember,
      groupId: projectedMember.groupId ?? current.groupId,
      runtime: runtimeProjection.runtime ?? null,
      binding: runtimeProjection.binding ?? null,
      availability: runtimeProjection.availability ?? current.availability ?? null,
      bindingGeneration: runtimeProjection.bindingGeneration,
      agentCapabilities: runtimeProjection.agentCapabilities ?? current.agentCapabilities,
    }
    const members = entry.members.map((item) => (item.memberId === memberId ? updatedMember : item))
    entry.members = members
    if (entry.membersLoadable.status === 'ready') {
      entry.membersLoadable = { ...entry.membersLoadable, value: members }
    }
    syncActiveWorkspaceProjection()
    commitRender()
    return updatedMember
  }

  function ensureMachineState(machineId) {
    const id = String(machineId || '').trim()
    if (!id) return null
    if (!state.machineConnections[id]) {
      state.machineConnections[id] = {
        machineId: id,
        connection: null,
        observation: null,
        status: 'unavailable',
        freshness: 'unavailable',
        observedAt: null,
        pending: false,
        pendingAction: null,
        error: null,
      }
    }
    if (!state.machineSessions[id]) {
      state.machineSessions[id] = {
        machineId: id,
        sessions: [],
        observation: null,
        loaded: false,
        pending: false,
        error: null,
      }
    }
    return {
      connection: state.machineConnections[id],
      sessions: state.machineSessions[id],
    }
  }

  function clearMachineState() {
    state.machineConnections = {}
    state.machineSessions = {}
    state.machineDirectoryObservation = null
    state.connectionsLoadable = unavailableLoadable(accountsLoginRequiredError())
  }

  async function loadAccountsSession() {
    if (!daemonApi || typeof daemonApi.accountsSessionState !== 'function') {
      state.accountsSession = {
        status: 'error',
        account: null,
        error: daemonUnavailableError('Accounts session API port is not configured.'),
        pending: false,
      }
      clearMachineState()
      commitRender()
      return state.accountsSession
    }

    state.accountsSession = { status: 'checking', account: null, error: null, pending: true }
    clearMachineState()
    commitRender()

    try {
      const payload = await daemonApi.accountsSessionState()
      state.accountsSession = {
        status: 'authenticated',
        account: projectAccountsSession(payload, policy),
        error: null,
        pending: false,
      }
    } catch (error) {
      const typed = accountsError(error, 'ACCOUNTS_SESSION_UNAVAILABLE')
      const outcome = resolveAccountsSessionFailure(typed, policy)
      state.accountsSession = {
        status: outcome.nextStatus,
        account: null,
        error: outcome.exposeError ? typed : null,
        pending: false,
      }
    }
    commitRender()
    return state.accountsSession
  }

  async function ensureAccountsSession() {
    if (!accountsSessionChecked) {
      accountsSessionChecked = true
      await loadAccountsSession()
    }
    return state.accountsSession
  }

  async function loginAccounts({ loginName, credential } = {}) {
    if (!daemonApi || typeof daemonApi.accountsLogin !== 'function') {
      const error = daemonUnavailableError('Accounts login API port is not configured.')
      state.accountsSession = { status: 'error', account: null, error, pending: false }
      commitRender()
      return { ok: false, error }
    }
    if (state.accountsSession.pending) {
      return {
        ok: false,
        error: accountsError({
          code: 'ACCOUNTS_LOGIN_PENDING',
          category: 'conflict',
          message: 'An accounts login request is already pending.',
        }, 'ACCOUNTS_LOGIN_PENDING'),
      }
    }

    state.accountsSession = { status: 'checking', account: null, error: null, pending: true }
    commitRender()

    let account
    try {
      const payload = await daemonApi.accountsLogin({ loginName, credential })
      account = projectAccountsSession(payload, policy)
    } catch (error) {
      const typed = accountsError(error, 'ACCOUNTS_LOGIN_FAILED')
      state.accountsSession = { status: 'error', account: null, error: typed, pending: false }
      clearMachineState()
      return { ok: false, error: typed }
    }

    state.accountsSession = { status: 'authenticated', account, error: null, pending: false }
    accountsSessionChecked = true
    try {
      await loadMachines()
    } finally {
      state.accountsSession.pending = false
      commitRender()
    }
    return { ok: true, account }
  }

  async function logoutAccounts() {
    if (state.accountsSession.pending) {
      return {
        ok: false,
        error: accountsError({
          code: 'ACCOUNTS_ACTION_PENDING',
          category: 'conflict',
          message: 'An accounts session action is already pending.',
        }, 'ACCOUNTS_ACTION_PENDING'),
      }
    }
    if (!daemonApi || typeof daemonApi.accountsLogout !== 'function') {
      const error = daemonUnavailableError('Accounts logout API port is not configured.')
      state.accountsSession = { status: 'error', account: null, error, pending: false }
      clearMachineState()
      commitRender()
      return { ok: false, error }
    }

    state.accountsSession.pending = true
    commitRender()

    let error = null
    try {
      await daemonApi.accountsLogout()
    } catch (logoutError) {
      error = accountsError(logoutError, 'ACCOUNTS_LOGOUT_FAILED')
    } finally {
      accountsSessionChecked = true
      clearMachineState()
      state.accountsSession = {
        status: error ? 'error' : 'unauthenticated',
        account: null,
        error,
        pending: false,
      }
      commitRender()
    }
    return error ? { ok: false, error } : { ok: true }
  }

  function applyMachineConnectionPayload(machineId, payload) {
    const entry = ensureMachineState(machineId)
    if (!entry) return
    const projected = MACHINE_CONNECTION_PROJECTION_CHIP.run(policy.machineProjection, {
      connection: payload?.connection,
      observation: payload?.observation,
      nowIso: nowIso(),
    })
    Object.assign(entry.connection, {
      connection: projected.connection,
      observation: projected.observation,
      status: projected.status,
      freshness: projected.freshness,
      observedAt: projected.observedAt,
      error: null,
    })
    Object.assign(entry.sessions, {
      sessions: [],
      observation: null,
      loaded: false,
      error: null,
    })
  }

  async function loadMachines() {
    if (state.accountsSession.status !== 'authenticated') {
      state.connectionsLoadable = unavailableLoadable(accountsLoginRequiredError())
      commitRender()
      return state.connectionsLoadable
    }
    if (!daemonApi || typeof daemonApi.listMachines !== 'function') {
      state.connectionsLoadable = unavailableLoadable(daemonUnavailableError('Machine directory API port is not configured.'))
      commitRender()
      return state.connectionsLoadable
    }

    state.connectionsLoadable = loadingLoadable()
    commitRender()

    try {
      const payload = await daemonApi.listMachines()
      if (!payload || !Array.isArray(payload.machines)) {
        throw machineError({
          code: 'MACHINES_RESPONSE_INVALID',
          category: 'protocol',
          message: 'Daemon returned a malformed machine directory.',
        })
      }
      const { observation } = MACHINE_CONNECTION_PROJECTION_CHIP.run(policy.machineProjection, {
        connection: null,
        observation: payload.observation,
        nowIso: nowIso(),
      })
      for (const machine of payload.machines) {
        ensureMachineState(machine?.machineId)
      }
      state.machineDirectoryObservation = observation
      state.connectionsLoadable = readyLoadable(payload.machines, observation?.observedAt || nowIso())
    } catch (error) {
      state.connectionsLoadable = unavailableLoadable(machineError(error, 'MACHINES_UNAVAILABLE'))
    }
    commitRender()
    return state.connectionsLoadable
  }

  function acquireMachineEntryForAction(machineId) {
    const id = String(machineId || '').trim()
    if (!id) {
      return {
        error: machineError({ code: 'MACHINE_ID_REQUIRED', category: 'validation', message: 'A machineId is required.' }, 'MACHINE_ID_REQUIRED'),
      }
    }
    const entry = ensureMachineState(id)
    if (entry.connection.pending || entry.sessions.pending) {
      return {
        error: machineError({ code: 'MACHINE_ACTION_PENDING', category: 'conflict', message: 'A machine action is already pending.' }, 'MACHINE_ACTION_PENDING'),
      }
    }
    return { id, entry }
  }

  async function runMachineConnectionAction(machineId, action) {
    const acquired = acquireMachineEntryForAction(machineId)
    if (acquired.error) return { ok: false, error: acquired.error }
    const { id, entry } = acquired

    entry.connection.pending = true
    entry.connection.pendingAction = action
    entry.connection.error = null
    commitRender()

    const actionSpec = resolveMachineActionSpec(action, policy)
    try {
      if (!actionSpec) {
        throw machineError({
          code: 'MACHINE_ACTION_UNSUPPORTED',
          category: 'validation',
          message: `Unsupported machine action ${action}.`,
        }, 'MACHINE_ACTION_UNSUPPORTED')
      }
      const payload = await daemonApi[actionSpec.apiMethod]({ machineId: id })
      if (actionSpec.applyPayload) {
        applyMachineConnectionPayload(id, payload)
      } else {
        applyMachineConnectionPayload(id, {
          connection: null,
          observation: {
            source: 'connections',
            observedAt: nowIso(),
            value: { machineId: id, status: 'unavailable', freshness: 'unavailable' },
          },
        })
      }
      return {
        ok: true,
        machineId: id,
        status: entry.connection.status,
        freshness: entry.connection.freshness,
        connection: entry.connection.connection,
      }
    } catch (error) {
      const typed = machineError(error, actionSpec ? actionSpec.fallbackCode : 'MACHINE_DISCONNECT_FAILED')
      entry.connection.error = typed
      return { ok: false, machineId: id, error: typed }
    } finally {
      entry.connection.pending = false
      entry.connection.pendingAction = null
      commitRender()
    }
  }

  async function loadMachineSessions(machineId) {
    const acquired = acquireMachineEntryForAction(machineId)
    if (acquired.error) return { ok: false, error: acquired.error }
    const { id, entry } = acquired

    entry.sessions.pending = true
    entry.sessions.error = null
    commitRender()

    try {
      const payload = await daemonApi.listMachineSessions({ machineId: id })
      const { observation } = MACHINE_CONNECTION_PROJECTION_CHIP.run(policy.machineProjection, {
        connection: null,
        observation: payload.observation,
        nowIso: nowIso(),
      })
      entry.sessions.sessions = projectMachineSessionCatalog(payload.sessions)
      entry.sessions.observation = observation
      entry.sessions.loaded = true
      return { ok: true, machineId: id, sessions: entry.sessions.sessions }
    } catch (error) {
      const typed = machineError(error, 'MACHINE_SESSIONS_FAILED')
      entry.sessions.error = typed
      return { ok: false, machineId: id, error: typed }
    } finally {
      entry.sessions.pending = false
      commitRender()
    }
  }

  async function loadWorkspace(workspaceId) {
    const previousWorkspaceId = state.activeWorkspaceId
    const scopeChanged = String(workspaceId || '') !== String(previousWorkspaceId || '')
    state.activeWorkspaceId = workspaceId || null
    state.workspaceOverflowOpen = false
    state.mobileNavOpen = false

    if (isWorkspaceScopedRoute(state.activeRoute)) {
      updateLocationHash(state.activeRoute, state.activeWorkspaceId)
    }

    if (!workspaceId) {
      syncActiveWorkspaceProjection()
      commitRender()
      return sessionController.getState()
    }

    const entry = ensureWorkspaceEntry(workspaceId)
    if (scopeChanged) {
      entry.localGroupScopeEpoch = Number(entry.localGroupScopeEpoch || 0) + 1
    }
    const seq = ++entry.requestSeq
    entry.workspaceScopeError = null
    entry.lastError = entry.transitionError || null
    for (const key of ['membersLoadable', 'goalsLoadable', 'ticketsLoadable', 'boardLoadable']) {
      if (entry[key].status !== 'ready') entry[key] = loadingLoadable()
    }

    syncActiveWorkspaceProjection()
    commitRender()

    const result = await sessionController.loadWorkspaceSessions(workspaceId)
    const loadable = sessionController.getWorkspaceLoadable()
    if (entry.requestSeq !== seq) return result

    if (loadable.status === 'unavailable') {
      const err = loadable.error || daemonUnavailableError()
      entry.members = []
      entry.membersLoadable = { status: 'unavailable', value: null, observedAt: loadable.observedAt, freshness: 'unavailable', error: err }
      entry.goalsLoadable = unavailableLoadable(err)
      entry.ticketsLoadable = unavailableLoadable(err)
      entry.boardLoadable = unavailableLoadable(err)
      entry.lastError = err
      if (isWorkspaceScopeErrorCode(err.code, policy)) {
        entry.workspaceScopeError = err
      }
      syncAndRenderActive(workspaceId)
      return result
    }

    const value = loadable.value || {}
    entry.workspace = value.workspace || state.workspaces.find((ws) => ws.workspaceId === workspaceId) || null
    if (entry.workspace) {
      state.workspaces = state.workspaces.map((workspace) => (
        String(workspace.workspaceId) === String(workspaceId)
          ? { ...workspace, ...entry.workspace }
          : workspace
      ))
      state.workspacesLoadable = {
        ...state.workspacesLoadable,
        value: state.workspaces,
        observedAt: nowIso(),
        freshness: 'fresh',
        error: null,
      }
    }
    entry.members = value.members || []
    entry.groups = Array.isArray(value.groups) ? value.groups : entry.groups
    entry.layout = value.layout || entry.layout
    entry.membersLoadable = readyLoadable(entry.members)
    entry.selectedMemberId = entry.selectedMemberId || entry.members[0]?.memberId || null

    if (state.activeWorkspaceId === workspaceId && entry.selectedMemberId) {
      await loadMemberRuntimeProjection(workspaceId, entry.selectedMemberId)
      syncActiveWorkspaceProjection()
      commitRender()
    }
    if (state.activeWorkspaceId === workspaceId && entry.requestSeq === seq) {
      await sessionController.attachVisibleMembers(workspaceId)
      syncActiveWorkspaceProjection()
      commitRender()
    }

    await loadWorkspaceScopedResources(workspaceId, seq)

    if (entry.requestSeq === seq) {
      entry.lastError = entry.lastError || sessionController.getLastOperationError()
      syncAndRenderActive(workspaceId)
    }
    return result
  }

  async function loadWorkspaces() {
    if (!daemonApi || typeof daemonApi.listWorkspaces !== 'function') {
      const typed = daemonUnavailableError()
      state.workspaces = []
      state.workspacesLoadable = unavailableLoadable(typed)
      state.lastError = typed
      return
    }
    try {
      const workspaces = await daemonApi.listWorkspaces()
      state.workspaces = Array.isArray(workspaces) ? workspaces : []
      state.workspacesLoadable = readyLoadable(state.workspaces)
      if (!state.activeWorkspaceId && !state.explicitRequestedWorkspaceId && state.workspaces.length > 0) {
        state.activeWorkspaceId = state.workspaces[0].workspaceId
      }
    } catch (error) {
      const typed = normalizeTypedError(error, 'WORKSPACES_UNAVAILABLE')
      state.workspaces = []
      state.workspacesLoadable = unavailableLoadable(typed)
      state.lastError = typed
    }
  }

  async function loadBootstrapSurface() {
    if (!daemonApi || typeof daemonApi.getBootstrap !== 'function') {
      state.bootstrap = { status: 'unavailable', value: null, error: daemonUnavailableError() }
      return
    }
    try {
      state.bootstrap = { status: 'ready', value: await daemonApi.getBootstrap(), error: null }
    } catch (error) {
      state.bootstrap = { status: 'unavailable', value: null, error: normalizeTypedError(error, 'BOOTSTRAP_UNAVAILABLE') }
    }
  }

  async function initialize() {
    if (initialized) return app
    initialized = true
    await loadWorkspaces()
    await loadBootstrapSurface()
    if (state.activeRoute === 'connections') {
      await ensureAccountsSession()
      if (state.accountsSession.status === 'authenticated') await loadMachines()
    }
    await loadWorkspace(state.activeWorkspaceId)
    commitRender()
    return app
  }

  async function navigate(routeOrTarget, options = {}) {
    const parsed = parseNavigationTarget(routeOrTarget, {
      fallbackRoute: 'setup',
      fallbackWorkspaceId: options.workspaceId !== undefined ? options.workspaceId : state.activeWorkspaceId,
    })
    const nextRoute = parsed.route
    const requestedWorkspaceId = options.workspaceId !== undefined
      ? options.workspaceId
      : (parsed.explicitWorkspace ? parsed.workspaceId : state.activeWorkspaceId)

    state.mobileNavOpen = false

    if (isWorkspaceScopedRoute(nextRoute)) {
      if (requestedWorkspaceId !== state.activeWorkspaceId) {
        setRoute(nextRoute, requestedWorkspaceId)
        await loadWorkspace(requestedWorkspaceId)
        return app
      }
      setRoute(nextRoute, state.activeWorkspaceId)
      if (state.activeWorkspaceId) {
        const entry = ensureWorkspaceEntry(state.activeWorkspaceId)
        if (entry.membersLoadable.status === 'loading' || entry.goalsLoadable.status === 'loading' || entry.ticketsLoadable.status === 'loading') {
          await loadWorkspace(state.activeWorkspaceId)
          return app
        }
      }
      syncActiveWorkspaceProjection()
      commitRender()
      return app
    }

    setRoute(nextRoute, null)
    if (nextRoute === 'connections' && state.connectionsLoadable.status !== 'ready') {
      await ensureAccountsSession()
      if (state.accountsSession.status === 'authenticated') await loadMachines()
    }
    commitRender()
    return app
  }

  function setViewport({ width, height, userAgent: nextUserAgent } = {}) {
    if (typeof width === 'number' && width > 0) state.viewportWidth = width
    if (typeof height === 'number' && height > 0) state.viewportHeight = height
    if (typeof nextUserAgent === 'string') state.userAgent = nextUserAgent
    const decision = VIEWPORT_ADAPTATION_CHIP.run(policy.viewport, {
      width: state.viewportWidth,
      height: state.viewportHeight,
      userAgent: state.userAgent,
    })
    state.viewportMode = decision.viewportMode
    if (decision.closeMobileNav) state.mobileNavOpen = false
    commitRender()
  }

  async function toggleProperty(windowId, memberId) {
    const resolvedMemberId = resolveWindowMemberId(windowId, memberId)
    const isOpen = Boolean(state.openPropertyByWindow[windowId])
    state.openPropertyByWindow[windowId] = !isOpen
    if (state.activeWorkspaceId) {
      ensureWorkspaceEntry(state.activeWorkspaceId).openPropertyByWindow = { ...state.openPropertyByWindow }
    }
    if (state.layout) {
      state.layout.openPropertyByWindow = { ...(state.layout.openPropertyByWindow || {}), [windowId]: !isOpen }
    }
    if (!isOpen && resolvedMemberId) {
      state.propertyLoading = true
      propertyController.openWindowProperties(windowId, resolvedMemberId)
      await propertyController.loadMemberProperties(resolvedMemberId)
      state.propertyLoading = false
    } else {
      propertyController.closeWindowProperties(windowId)
    }
    commitRender()
  }

  async function saveProperties(memberId, patch) {
    const result = await propertyController.saveMemberProperties(memberId, patch)
    commitRender()
    return result
  }

  async function sendMessage(recipientMemberIdOrPayload, body, options = {}) {
    let recipientMemberId = recipientMemberIdOrPayload
    let messageBody = body
    let resolvedOptions = options
    if (recipientMemberIdOrPayload && typeof recipientMemberIdOrPayload === 'object') {
      recipientMemberId = recipientMemberIdOrPayload.recipientMemberId || recipientMemberIdOrPayload.toMemberId || recipientMemberIdOrPayload.memberId
      messageBody = recipientMemberIdOrPayload.body ?? recipientMemberIdOrPayload.text ?? ''
      resolvedOptions = recipientMemberIdOrPayload
    }
    const targetWorkspaceId = resolvedOptions.workspaceId || state.activeWorkspaceId
    const entry = targetWorkspaceId ? ensureWorkspaceEntry(targetWorkspaceId) : null
    try {
      const receipt = await sessionController.sendMemberMessage({
        workspaceId: targetWorkspaceId,
        senderMemberId: resolvedOptions.fromMemberId || (entry?.selectedMemberId || state.selectedMemberId) || (entry?.members?.[0]?.memberId || state.members[0]?.memberId),
        recipientMemberId,
        body: messageBody,
      })
      if (entry) {
        entry.receipts.push(receipt)
        entry.lastError = null
      }
      syncAndRenderActive(targetWorkspaceId)
      return receipt
    } catch (error) {
      const typed = normalizeTypedError(error, 'DELIVERY_TARGET_UNKNOWN_STATE')
      if (entry) entry.lastError = typed
      if (state.activeWorkspaceId === targetWorkspaceId) {
        state.lastError = typed
        commitRender()
      }
      throw error
    }
  }

  async function sendTerminalInput(memberId, data) {
    const targetWorkspaceId = state.activeWorkspaceId
    const entry = targetWorkspaceId ? ensureWorkspaceEntry(targetWorkspaceId) : null
    try {
      const result = await sessionController.sendTerminalInput(memberId, data)
      if (entry) entry.lastError = null
      if (state.activeWorkspaceId === targetWorkspaceId) {
        state.lastError = null
        commitRender()
      }
      return result
    } catch (error) {
      const typed = normalizeTypedError(error, 'SESSION_TARGET_UNAVAILABLE')
      if (entry) entry.lastError = typed
      if (state.activeWorkspaceId === targetWorkspaceId) {
        state.lastError = typed
        commitRender()
      }
      throw error
    }
  }

  function failEntryTransition(entry, workspaceId, err) {
    entry.lastError = err
    entry.transitionError = err
    syncAndRenderActive(workspaceId)
    return { ok: false, error: err }
  }

  async function runWorkTrackingMutation({
    entry,
    workspaceId,
    opPrefix,
    kind,
    ticketId = null,
    fallbackCode,
    syncOnSuccess = true,
    execute,
  }) {
    let operationId = null
    try {
      operationId = newOperationId(opPrefix)
      retainWorkTrackingOperation(entry, { operationId, kind, ticketId, state: 'pending' })
      const outcome = await execute(operationId)
      entry.lastError = null
      entry.transitionError = null
      clearWorkTrackingOperation(entry, operationId)
      const seq = ++entry.requestSeq
      await loadWorkspaceScopedResources(workspaceId, seq)
      if (syncOnSuccess) syncAndRenderActive(workspaceId)
      return outcome
    } catch (error) {
      const typed = preserveDomainTypedError('workTracking', error, fallbackCode, policy)
      const operation = typed.operation ?? null
      const failedOperationId = workTrackingOperationId(typed)
      const retention = resolveWorkTrackingRetention(operation?.state, policy)
      if (!retention.retain) {
        clearWorkTrackingOperation(entry, failedOperationId)
      } else {
        retainWorkTrackingOperation(entry, {
          operation,
          operationId: failedOperationId || operationId,
          kind,
          ticketId,
          state: retention.nextState,
        })
      }
      return failEntryTransition(entry, workspaceId, typed)
    }
  }

  async function createOrReportTicket({
    workspaceId = state.activeWorkspaceId,
    title,
    description,
    priority = 0,
    goalId = state.selectedGoalId,
    ownerMemberId = state.ownerMemberSelected ? state.selectedMemberId : null,
  } = {}) {
    if (!workspaceId) {
      const err = workspaceSelectionRequiredError()
      state.lastError = err
      commitRender()
      return { ok: false, error: err }
    }
    const entry = ensureWorkspaceEntry(workspaceId)
    if (!goalId || !ownerMemberId) {
      return failEntryTransition(
        entry,
        workspaceId,
        typedShellError('TICKET_SELECTION_REQUIRED', 'validation', 'Select a goal and an owner before creating a ticket.'),
      )
    }
    if (!daemonApi || typeof daemonApi.createTicket !== 'function') {
      return failEntryTransition(entry, workspaceId, daemonUnavailableError('Ticket write port is not configured.'))
    }
    return runWorkTrackingMutation({
      entry,
      workspaceId,
      opPrefix: 'ticket-create',
      kind: 'create',
      fallbackCode: 'TICKET_REPORT_FAILED',
      execute: async (operationId) => {
        const created = await daemonApi.createTicket({
          workspaceId,
          operationId,
          goalId,
          ownerMemberId,
          category: 'requirement',
          title: String(title || ''),
          description: String(description || ''),
          priority,
        })
        const record = validateScopedRecord(created, workspaceId, ['ticketId', 'title', 'status'], 'TICKET_RESPONSE_INVALID', {
          stampWorkspace: true,
          requiredArrayFields: [
            { field: 'allowedTransitions', message: 'Backend ticket response is missing authoritative allowedTransitions array.' },
          ],
        })
        const existing = entry.ticketsLoadable.status === 'ready' && Array.isArray(entry.ticketsLoadable.value)
          ? entry.ticketsLoadable.value
          : []
        entry.ticketsLoadable = readyLoadable([record, ...existing.filter((item) => item.ticketId !== record.ticketId)])
        entry.selectedTicketId = record.ticketId
        return { ok: true, ticket: record }
      },
    })
  }

  async function appendWorkspaceTicketReport({
    workspaceId = state.activeWorkspaceId,
    ticketId = state.selectedTicketId,
    body,
    reportKind = 'status',
    actorMemberId = state.ownerMemberSelected ? state.selectedMemberId : null,
  } = {}) {
    if (!workspaceId || !ticketId || !actorMemberId) {
      return {
        ok: false,
        error: typedShellError('TICKET_REPORT_SELECTION_REQUIRED', 'validation', 'Select a ticket and owner before appending a report.'),
      }
    }
    const entry = ensureWorkspaceEntry(workspaceId)
    if (!daemonApi || typeof daemonApi.appendReport !== 'function') {
      const error = daemonUnavailableError('Ticket report port is not configured.')
      entry.lastError = error
      entry.transitionError = error
      return { ok: false, error }
    }
    return runWorkTrackingMutation({
      entry,
      workspaceId,
      opPrefix: 'ticket-report',
      kind: 'appendReport',
      ticketId,
      fallbackCode: 'TICKET_REPORT_FAILED',
      syncOnSuccess: false,
      execute: async (operationId) => {
        const payload = await daemonApi.appendReport({
          workspaceId,
          ticketId,
          operationId,
          actorMemberId,
          reportKind,
          body: String(body || ''),
        })
        return { ok: true, operation: payload.operation }
      },
    })
  }

  async function transitionWorkspaceTicket({
    workspaceId = state.activeWorkspaceId,
    ticketId = state.selectedTicketId,
    transition,
    nextStatus,
  } = {}) {
    const requestedTransition = transition || nextStatus
    if (!workspaceId) {
      const err = workspaceSelectionRequiredError()
      state.lastError = err
      commitRender()
      return { ok: false, error: err }
    }
    const entry = ensureWorkspaceEntry(workspaceId)
    if (!daemonApi || typeof daemonApi.transitionTicket !== 'function') {
      return failEntryTransition(entry, workspaceId, daemonUnavailableError('Ticket transition port is not configured.'))
    }
    return runWorkTrackingMutation({
      entry,
      workspaceId,
      opPrefix: `ticket-${requestedTransition || 'transition'}`,
      kind: requestedTransition || 'transition',
      ticketId,
      fallbackCode: 'TICKET_TRANSITION_FAILED',
      execute: async (operationId) => {
        const updated = await daemonApi.transitionTicket({
          workspaceId,
          ticketId,
          operationId,
          transition: requestedTransition,
        })
        const record = validateScopedRecord(updated, workspaceId, ['ticketId', 'title', 'status'], 'TICKET_RESPONSE_INVALID', {
          stampWorkspace: true,
          requiredArrayFields: [
            { field: 'allowedTransitions', message: 'Backend ticket transition response is missing authoritative allowedTransitions array.' },
          ],
        })
        if (String(record.ticketId) !== String(ticketId)) {
          throw typedShellError(
            'TICKET_RESPONSE_INVALID',
            'protocol',
            `Response ticketId (${record.ticketId}) does not match requested ticketId (${ticketId}).`,
          )
        }
        const existing = entry.ticketsLoadable.status === 'ready' && Array.isArray(entry.ticketsLoadable.value)
          ? entry.ticketsLoadable.value
          : []
        entry.ticketsLoadable = readyLoadable(existing.map((item) => (item.ticketId === ticketId ? { ...item, ...record } : item)))
        return { ok: true, ticket: record }
      },
    })
  }

  function explicitOwnerMemberId(workspaceId) {
    if (!workspaceId) return null
    const target = ensureWorkspaceEntry(workspaceId)
    return target.ownerMemberSelected ? target.selectedMemberId : null
  }

  async function createWorkspaceGoal({
    workspaceId = state.activeWorkspaceId,
    title,
    ownerMemberId = explicitOwnerMemberId(workspaceId),
  } = {}) {
    if (!workspaceId) {
      const err = workspaceSelectionRequiredError()
      state.lastError = err
      commitRender()
      return { ok: false, error: err }
    }
    const entry = ensureWorkspaceEntry(workspaceId)
    if (!daemonApi || typeof daemonApi.createGoal !== 'function') {
      const err = daemonUnavailableError('Goal write port is not configured.')
      entry.lastError = err
      syncAndRenderActive(workspaceId)
      return { ok: false, error: err }
    }
    try {
      if (!ownerMemberId) {
        throw typedShellError('GOAL_OWNER_REQUIRED', 'validation', 'Select an owner before creating a goal.')
      }
      const created = await daemonApi.createGoal({
        workspaceId,
        title: String(title || ''),
        ownerMemberId,
      })
      const record = validateScopedRecord(created, workspaceId, ['goalId', 'title', 'status'], 'GOAL_RESPONSE_INVALID', {
        stampWorkspace: true,
      })
      const existing = entry.goalsLoadable.status === 'ready' && Array.isArray(entry.goalsLoadable.value)
        ? entry.goalsLoadable.value
        : []
      entry.goalsLoadable = readyLoadable([record, ...existing.filter((g) => g.goalId !== record.goalId)])
      entry.selectedGoalId = record.goalId
      entry.lastError = null
      const seq = ++entry.requestSeq
      await loadWorkspaceScopedResources(workspaceId, seq)
      syncAndRenderActive(workspaceId)
      return { ok: true, goal: record }
    } catch (error) {
      const typed = normalizeTypedError(error, 'GOAL_CREATE_FAILED')
      entry.lastError = typed
      syncAndRenderActive(workspaceId)
      return { ok: false, error: typed }
    }
  }

  function organizationRevision(entry) {
    const revision = Number(entry.workspace?.revision)
    return Number.isInteger(revision) ? revision : null
  }

  async function runWorkspaceLocalGroupAction({
    detail,
    opKey,
    portMethod,
    portMissingMsg,
    successMessage,
    fallbackCode,
    invoke,
  }) {
    const workspaceId = detail.workspaceId || state.activeWorkspaceId
    if (!workspaceId) return { ok: false, error: workspaceSelectionRequiredError() }
    if (!daemonApi || typeof daemonApi[portMethod] !== 'function') {
      return { ok: false, error: daemonUnavailableError(portMissingMsg) }
    }
    const entry = ensureWorkspaceEntry(workspaceId)
    const scope = makeLocalGroupScope(entry, null)
    entry.localGroupPending = { ...entry.localGroupPending, [opKey]: true }
    syncActiveWorkspaceProjection()
    render()

    try {
      const expectedRevision = organizationRevision(entry)
      if (!Number.isInteger(expectedRevision)) {
        throw typedShellError('ORGANIZATION_REVISION_UNAVAILABLE', 'validation', 'The authoritative organization revision is not loaded.')
      }
      const receipt = await invoke({ workspaceId, expectedRevision })
      if (!localGroupScopeChanged(entry, scope)) {
        entry.localGroupResults = { ...entry.localGroupResults, [opKey]: { status: 'success', message: successMessage } }
        await loadWorkspace(workspaceId)
      }
      return { ok: true, receipt }
    } catch (error) {
      const typed = localGroupError(error, fallbackCode)
      if (!localGroupScopeChanged(entry, scope)) {
        entry.localGroupResults = {
          ...entry.localGroupResults,
          [opKey]: { status: 'error', message: typed.message, error: typed },
        }
        syncActiveWorkspaceProjection()
        commitRender()
      }
      return { ok: false, error: typed }
    } finally {
      entry.localGroupPending = { ...entry.localGroupPending, [opKey]: false }
      syncActiveWorkspaceProjection()
      commitRender()
    }
  }

  async function runMemberLocalGroupAction({
    detail,
    opKey,
    portMethod,
    portMissingMsg,
    selectMemberMsg,
    successMessage,
    fallbackCode,
    reloadOnlyWhenSameScope = false,
    invoke,
  }) {
    const workspaceId = detail.workspaceId || state.activeWorkspaceId
    if (!workspaceId) return { ok: false, error: workspaceSelectionRequiredError() }
    if (!daemonApi || typeof daemonApi[portMethod] !== 'function') {
      return { ok: false, error: daemonUnavailableError(portMissingMsg) }
    }
    const entry = ensureWorkspaceEntry(workspaceId)
    const memberId = detail.memberId || entry.selectedMemberId
    if (!memberId) {
      return { ok: false, error: typedShellError('MEMBER_SELECTION_REQUIRED', 'validation', selectMemberMsg) }
    }

    const scope = makeLocalGroupScope(entry, memberId)
    setMemberLocalGroupPending(entry, memberId, opKey, true)
    syncActiveWorkspaceProjection()
    commitRender()

    try {
      const outcome = await invoke({ workspaceId, memberId, entry, scope })
      if (outcome && outcome.earlyReturn) return outcome.earlyReturn
      const { receipt } = outcome
      if (!reloadOnlyWhenSameScope || !localGroupScopeChanged(entry, scope)) {
        entry.localGroupMemberResults = {
          ...entry.localGroupMemberResults,
          [memberId]: { status: 'success', message: successMessage },
        }
        await loadWorkspace(workspaceId)
      }
      return { ok: true, receipt }
    } catch (error) {
      const typed = localGroupError(error, fallbackCode)
      if (!localGroupScopeChanged(entry, scope)) {
        entry.localGroupMemberResults = {
          ...entry.localGroupMemberResults,
          [memberId]: { status: 'error', message: typed.message, error: typed },
        }
        syncActiveWorkspaceProjection()
        commitRender()
      }
      return { ok: false, error: typed }
    } finally {
      setMemberLocalGroupPending(entry, memberId, opKey, false)
      syncActiveWorkspaceProjection()
      commitRender()
    }
  }

  function createLocalGroupGroup(detail = {}) {
    return runWorkspaceLocalGroupAction({
      detail,
      opKey: 'group',
      portMethod: 'createGroup',
      portMissingMsg: 'Group creation port is not configured.',
      successMessage: 'Group created.',
      fallbackCode: 'GROUP_CREATION_FAILED',
      invoke: async ({ workspaceId, expectedRevision }) => {
        const receipt = await daemonApi.createGroup({
          workspaceId,
          name: detail.name,
          parentGroupId: detail.parentGroupId ?? detail.groupParentId ?? null,
          expectedRevision,
        })
        if (!receipt || typeof receipt !== 'object' || !receipt.groupId) {
          throw typedShellError('GROUP_RESPONSE_INVALID', 'protocol', 'Group creation did not return a stable group receipt.')
        }
        return receipt
      },
    })
  }

  function createLocalGroupMember(detail = {}) {
    return runWorkspaceLocalGroupAction({
      detail,
      opKey: 'member',
      portMethod: 'createMember',
      portMissingMsg: 'Member creation port is not configured.',
      successMessage: 'Member created.',
      fallbackCode: 'MEMBER_CREATION_FAILED',
      invoke: async ({ workspaceId, expectedRevision }) => {
        const receipt = await daemonApi.createMember({
          workspaceId,
          groupId: detail.groupId || detail.memberGroupId,
          name: detail.name,
          expectedRevision,
        })
        if (!receipt || typeof receipt !== 'object' || !receipt.memberId) {
          throw typedShellError('MEMBER_RESPONSE_INVALID', 'protocol', 'Member creation did not return a stable member receipt.')
        }
        return receipt
      },
    })
  }

  function configureMemberRuntime(detail = {}) {
    return runMemberLocalGroupAction({
      detail,
      opKey: 'runtime',
      portMethod: 'configureMemberRuntime',
      portMissingMsg: 'Runtime configuration port is not configured.',
      selectMemberMsg: 'Select a member before configuring its runtime.',
      successMessage: 'Runtime configured.',
      fallbackCode: 'RUNTIME_CONFIGURATION_FAILED',
      reloadOnlyWhenSameScope: true,
      invoke: async ({ workspaceId, memberId }) => {
        const receipt = await daemonApi.configureMemberRuntime({
          workspaceId,
          memberId,
          machineId: detail.machineId,
          hostKind: detail.hostKind,
          agentKind: detail.agentKind,
          launchProfileRef: detail.launchProfileRef,
        })
        if (!receipt || typeof receipt !== 'object' || receipt.memberId !== memberId) {
          throw typedShellError('RUNTIME_RESPONSE_INVALID', 'protocol', 'Runtime configuration did not return the selected member receipt.')
        }
        return { receipt }
      },
    })
  }

  function bindMemberSession(detail = {}) {
    return runMemberLocalGroupAction({
      detail,
      opKey: 'binding',
      portMethod: 'bindMemberSession',
      portMissingMsg: 'Session binding port is not configured.',
      selectMemberMsg: 'Select a member before binding a session.',
      successMessage: 'Session bound.',
      fallbackCode: 'SESSION_BINDING_FAILED',
      invoke: async ({ workspaceId, memberId, entry, scope }) => {
        const sessionId = String(detail.sessionId ?? '').trim()
        const anchor = String(detail.anchor ?? '').trim()
        if (sessionId === '' || anchor === '') {
          throw typedShellError('BINDING_TARGET_REQUIRED', 'validation', 'Session ID and pane anchor are required.')
        }
        const projection = await loadMemberRuntimeProjection(workspaceId, memberId)
        if (localGroupScopeChanged(entry, scope)) {
          return {
            earlyReturn: {
              ok: false,
              error: typedShellError('LOCAL_GROUP_SCOPE_CHANGED', 'validation', 'The selected workspace or member changed during this request.'),
            },
          }
        }
        const expectedGeneration = projection?.bindingGeneration
        if (!Number.isInteger(expectedGeneration)) {
          throw typedShellError('BINDING_GENERATION_UNAVAILABLE', 'validation', 'The authoritative binding generation is not loaded.')
        }
        const receipt = await daemonApi.bindMemberSession({
          workspaceId,
          memberId,
          sessionId,
          anchor,
          expectedGeneration,
          ...(detail.terminalTarget !== undefined ? { terminalTarget: detail.terminalTarget } : {}),
        })
        if (!receipt || typeof receipt !== 'object' || receipt.memberId !== memberId) {
          throw typedShellError('BINDING_RESPONSE_INVALID', 'protocol', 'Session binding did not return the selected member receipt.')
        }
        return { receipt }
      },
    })
  }

  function restoreMemberBinding(detail = {}) {
    return runMemberLocalGroupAction({
      detail,
      opKey: 'restore',
      portMethod: 'restoreMemberBinding',
      portMissingMsg: 'Binding verification port is not configured.',
      selectMemberMsg: 'Select a member before verifying its saved binding.',
      successMessage: 'Binding verified.',
      fallbackCode: 'BINDING_VERIFICATION_FAILED',
      invoke: async ({ workspaceId, memberId, entry, scope }) => {
        const projection = await loadMemberRuntimeProjection(workspaceId, memberId)
        if (localGroupScopeChanged(entry, scope)) {
          return {
            earlyReturn: {
              ok: false,
              error: typedShellError('LOCAL_GROUP_SCOPE_CHANGED', 'validation', 'The selected workspace or member changed during this request.'),
            },
          }
        }
        if (!projection || !Number.isInteger(projection.bindingGeneration)) {
          throw typedShellError('BINDING_GENERATION_UNAVAILABLE', 'validation', 'The authoritative binding generation is not loaded.')
        }
        const machineId = projection.runtime?.machineId
        if (typeof machineId !== 'string' || machineId === '') {
          throw typedShellError('BINDING_MACHINE_UNAVAILABLE', 'validation', 'The authoritative runtime machine is not loaded.')
        }
        const receipt = await daemonApi.restoreMemberBinding({
          workspaceId,
          memberId,
          machineId,
          expectedGeneration: projection.bindingGeneration,
        })
        if (!receipt || typeof receipt !== 'object' || receipt.restored !== true) {
          throw typedShellError('RESTORE_RESPONSE_INVALID', 'protocol', 'Binding verification did not return a verification receipt.')
        }
        return { receipt }
      },
    })
  }

  async function dispatchFormSubmission(detail) {
    const workspaceId = detail.workspaceId || state.activeWorkspaceId
    const memberId = detail.memberId || state.selectedMemberId
    switch (detail.formId) {
      case 'accounts-login-form':
        return loginAccounts(detail)
      case 'workspace-group-create-form':
        return createLocalGroupGroup({ ...detail, workspaceId })
      case 'workspace-member-create-form':
        return createLocalGroupMember({ ...detail, workspaceId })
      case 'workspace-runtime-form':
        return configureMemberRuntime({ ...detail, workspaceId, memberId })
      case 'workspace-binding-form':
        return bindMemberSession({ ...detail, workspaceId, memberId })
      case 'ticket-report-form':
        return createOrReportTicket({
          workspaceId,
          title: detail.title || 'Reported ticket',
          description: detail.description || '',
          goalId: detail.goalId || state.selectedGoalId,
          ownerMemberId: detail.ownerMemberId,
          priority: detail.priority ?? 0,
        })
      case 'ticket-append-report-form':
        return appendWorkspaceTicketReport({
          workspaceId,
          ticketId: detail.ticketId || state.selectedTicketId,
          body: detail.body || '',
          reportKind: detail.reportKind || 'status',
        })
      default: {
        const resolvedMemberId = detail.memberId
          || (detail.windowId ? propertyController.openWindowMemberMap?.get?.(detail.windowId) : null)
          || state.selectedMemberId
          || state.members[0]?.memberId
        if (!resolvedMemberId) {
          state.lastError = daemonUnavailableError()
          render()
          return { ok: false, error: state.lastError }
        }
        const stateForMember = propertyController.getMemberState(resolvedMemberId)
        return saveProperties(resolvedMemberId, stateForMember.draft || detail.patch || {})
      }
    }
  }

  async function dispatchAction(action, detail = {}) {
    const shortcutBuilder = policy.layoutShortcuts[action]
    if (shortcutBuilder) {
      const { op, returnResult } = shortcutBuilder(detail)
      const result = await dispatchAction('apply-layout-operation', op)
      return returnResult ? result : app
    }

    switch (action) {
      case 'navigate':
        return navigate(detail.route, { workspaceId: detail.workspaceId || state.activeWorkspaceId })
      case 'open-board':
        state.navigationMemberId = detail.memberId || null
        return navigate('board', { workspaceId: detail.workspaceId || state.activeWorkspaceId })
      case 'open-tickets':
        state.navigationMemberId = detail.memberId || null
        return navigate('tickets', { workspaceId: detail.workspaceId || state.activeWorkspaceId })
      case 'toggle-mobile-nav':
        state.mobileNavOpen = !state.mobileNavOpen
        commitRender()
        return app
      case 'quick-switch-workspace':
      case 'select-workspace': {
        const nextWsId = detail.workspaceId !== undefined ? detail.workspaceId : state.activeWorkspaceId
        state.explicitRequestedWorkspaceId = nextWsId
        await loadWorkspace(nextWsId)
        return app
      }
      case 'toggle-workspace-overflow':
        state.workspaceOverflowOpen = !state.workspaceOverflowOpen
        render()
        return app
      case 'filter-tickets': {
        const targetWsId = detail.workspaceId || state.activeWorkspaceId
        if (!targetWsId) return app
        const requestedFilter = detail.filter || detail.status || 'all'
        if (!policy.supportedTicketFilters.includes(requestedFilter)) return app
        const entry = ensureWorkspaceEntry(targetWsId)
        entry.activeTicketFilter = requestedFilter
        if (state.activeWorkspaceId === targetWsId) state.activeTicketFilter = entry.activeTicketFilter
        if (daemonApi && typeof daemonApi.listTickets === 'function') {
          await loadWorkspaceScopedResources(targetWsId, ++entry.requestSeq)
        } else {
          syncActiveWorkspaceProjection()
          commitRender()
        }
        return app
      }
      case 'open-workspace-ticket': {
        const targetWsId = detail.workspaceId || state.activeWorkspaceId
        if (targetWsId) {
          const entry = ensureWorkspaceEntry(targetWsId)
          entry.selectedTicketId = detail.ticketId || entry.selectedTicketId
        }
        await navigate('tickets', { workspaceId: targetWsId })
        return app
      }
      case 'create-group':
      case 'create-local-group':
        return createLocalGroupGroup({ ...detail, workspaceId: detail.workspaceId || state.activeWorkspaceId })
      case 'create-member':
      case 'create-local-member':
        return createLocalGroupMember({ ...detail, workspaceId: detail.workspaceId || state.activeWorkspaceId })
      case 'configure-member-runtime':
      case 'configure-runtime':
        return configureMemberRuntime({
          ...detail,
          workspaceId: detail.workspaceId || state.activeWorkspaceId,
          memberId: detail.memberId || state.selectedMemberId,
        })
      case 'bind-member-session':
      case 'bind-session':
        return bindMemberSession({
          ...detail,
          workspaceId: detail.workspaceId || state.activeWorkspaceId,
          memberId: detail.memberId || state.selectedMemberId,
        })
      case 'restore-member-binding':
      case 'verify-member-binding':
        return restoreMemberBinding({
          ...detail,
          workspaceId: detail.workspaceId || state.activeWorkspaceId,
          memberId: detail.memberId || state.selectedMemberId,
        })
      case 'filter-members-by-machine': {
        const filter = String(detail.machineId ?? detail.value ?? '')
        state.machineFilter = filter
        if (state.activeWorkspaceId) ensureWorkspaceEntry(state.activeWorkspaceId).machineFilter = filter
        syncActiveWorkspaceProjection()
        render()
        return app
      }
      case 'start-agent':
      case 'resume-agent': {
        const code = action === 'start-agent' ? 'AGENT_START_UNSUPPORTED' : 'AGENT_RESUME_UNSUPPORTED'
        return {
          ok: false,
          error: typedShellError(code, 'unsupported', 'Agent start and resume are not supported by this daemon composition.'),
        }
      }
      case 'create-goal':
      case 'create-workspace-goal':
        return createWorkspaceGoal({
          workspaceId: detail.workspaceId || state.activeWorkspaceId,
          title: detail.title || 'Workspace Milestone Goal',
          ownerMemberId: detail.ownerMemberId,
        })
      case 'report-ticket':
      case 'create-ticket':
        return createOrReportTicket({
          workspaceId: detail.workspaceId || state.activeWorkspaceId,
          title: detail.title || 'Workspace ticket',
          description: detail.description || '',
          priority: detail.priority ?? 0,
          goalId: detail.goalId || state.selectedGoalId,
          ownerMemberId: detail.ownerMemberId || (state.ownerMemberSelected ? state.selectedMemberId : null),
        })
      case 'append-ticket-report':
        return appendWorkspaceTicketReport({
          workspaceId: detail.workspaceId || state.activeWorkspaceId,
          ticketId: detail.ticketId || state.selectedTicketId,
          body: detail.body || '',
          reportKind: detail.reportKind || 'status',
        })
      case 'transition-ticket':
        return transitionWorkspaceTicket({
          workspaceId: detail.workspaceId || state.activeWorkspaceId,
          ticketId: detail.ticketId || state.selectedTicketId,
          transition: detail.transition || detail.nextStatus || 'review',
        })
      case 'toggle-property':
        await toggleProperty(detail.windowId, detail.memberId)
        return app
      case 'save-properties':
      case 'submit-form':
        return dispatchFormSubmission(detail)
      case 'cancel-form':
        if (detail.windowId) {
          state.openPropertyByWindow[detail.windowId] = false
          propertyController.closeWindowProperties(detail.windowId)
        }
        render()
        return app
      case 'update-property-draft':
        propertyController.updateDraft(detail.memberId, detail.patch || {})
        render()
        return app
      case 'toggle-window-overflow':
      case 'open-overflow':
        state.overflowOpenByWindow[detail.windowId] = !state.overflowOpenByWindow[detail.windowId]
        render()
        return app
      case 'apply-layout-operation': {
        const result = await sessionController.applyLayoutOperation(state.activeWorkspaceId, detail.operation || detail)
        if (result.ok) {
          state.layout = result.layout
          if (state.activeWorkspaceId) ensureWorkspaceEntry(state.activeWorkspaceId).layout = result.layout
          commitRender()
        } else {
          state.lastError = result.error
          render()
        }
        return result
      }
      case 'preview-zoom-reset':
        if (state.layout) {
          state.layout.previewViewport = { zoom: 1, panX: 0, panY: 0 }
          await layoutStore.saveLayout(state.layout)
        }
        commitRender()
        return app
      case 'enter-member-focus':
        await dispatchAction('apply-layout-operation', {
          kind: 'enterMemberFocus',
          memberId: detail.memberId || state.members[0]?.memberId,
        })
        return app
      case 'remove-stale-member':
        if (detail.memberId) {
          state.layout = await layoutStore.removeStaleMember('acc-default', state.activeWorkspaceId, detail.memberId, state.members)
          state.members = state.members.filter((m) => m.memberId !== detail.memberId)
          state.membersLoadable = readyLoadable(state.members)
          if (state.activeWorkspaceId) {
            const entry = ensureWorkspaceEntry(state.activeWorkspaceId)
            entry.layout = state.layout
            entry.members = state.members
            entry.membersLoadable = state.membersLoadable
          }
          commitRender()
        }
        return app
      case 'send-terminal-input':
        return sendTerminalInput(detail.memberId, detail.data || '')
      case 'send-member-message':
        return sendMessage(detail.memberId || detail.recipientMemberId, detail.body || '', {
          workspaceId: detail.workspaceId || state.activeWorkspaceId,
        })
      case 'select-member':
      case 'toggle-member':
        if (state.activeWorkspaceId) {
          const entry = ensureWorkspaceEntry(state.activeWorkspaceId)
          if (String(entry.selectedMemberId ?? '') !== String(detail.memberId ?? '')) {
            entry.localGroupScopeEpoch = Number(entry.localGroupScopeEpoch || 0) + 1
          }
        }
        state.selectedMemberId = detail.memberId
        state.ownerMemberSelected = true
        if (state.activeWorkspaceId) {
          const entry = ensureWorkspaceEntry(state.activeWorkspaceId)
          entry.selectedMemberId = detail.memberId
          entry.ownerMemberSelected = true
          if (detail.memberId) await loadMemberRuntimeProjection(state.activeWorkspaceId, detail.memberId)
          if (state.activeRoute === 'board') {
            await loadWorkspaceScopedResources(state.activeWorkspaceId, ++entry.requestSeq)
            return app
          }
        }
        render()
        return app
      case 'select-goal':
        state.selectedGoalId = detail.goalId
        if (state.activeWorkspaceId) ensureWorkspaceEntry(state.activeWorkspaceId).selectedGoalId = detail.goalId
        render()
        return app
      case 'select-ticket':
        state.selectedTicketId = detail.ticketId
        if (state.activeWorkspaceId) ensureWorkspaceEntry(state.activeWorkspaceId).selectedTicketId = detail.ticketId
        render()
        return app
      case 'connect-machine':
      case 'recover-machine':
      case 'disconnect-machine':
        return runMachineConnectionAction(detail.machineId, action)
      case 'list-machine-sessions':
        return loadMachineSessions(detail.machineId)
      case 'logout-accounts':
        return logoutAccounts()
      case 'retry-error':
      case 'retry-form':
        state.lastError = null
        if (state.activeWorkspaceId) {
          const entry = ensureWorkspaceEntry(state.activeWorkspaceId)
          entry.lastError = null
          entry.transitionError = null
        }
        await loadWorkspaces()
        await loadBootstrapSurface()
        await loadWorkspace(state.activeWorkspaceId)
        render()
        return app
      default:
        return { ok: false, error: normalizeTypedError(new Error(`Unsupported action ${action}`), 'UI_ACTION_UNSUPPORTED') }
    }
  }

  function detachRootListeners(root, win) {
    if (!root) return
    if (root.__ztermV2Handler) root.removeEventListener('click', root.__ztermV2Handler)
    if (root.__ztermV2InputHandler) root.removeEventListener('input', root.__ztermV2InputHandler)
    if (root.__ztermV2PointerDownHandler) root.removeEventListener('pointerdown', root.__ztermV2PointerDownHandler)
    if (win && root.__ztermV2ResizeHandler) {
      win.removeEventListener('resize', root.__ztermV2ResizeHandler)
      win.removeEventListener('orientationchange', root.__ztermV2ResizeHandler)
    }
    if (win && root.__ztermV2HashHandler) {
      win.removeEventListener('hashchange', root.__ztermV2HashHandler)
    }
  }

  function attachRoot(root) {
    if (!root) return
    state.mountedRoot = root
    const doc = root.ownerDocument || globalThis.document
    state.document = doc
    const win = doc?.defaultView || (typeof window !== 'undefined' ? window : null)
    if (win && typeof win.innerWidth === 'number' && win.innerWidth > 0 && viewportWidth === null) {
      state.viewportWidth = win.innerWidth
    }
    if (win && typeof win.innerHeight === 'number' && win.innerHeight > 0 && viewportHeight === null) {
      state.viewportHeight = win.innerHeight
    }
    if (win?.navigator?.userAgent && userAgent === null) {
      state.userAgent = win.navigator.userAgent
    }
    state.viewportMode = computeViewportMode({
      width: state.viewportWidth,
      height: state.viewportHeight,
      userAgent: state.userAgent,
    }, policy)

    render()
    if (!doc) return

    detachRootListeners(root, win)

    const resolveAttr = (element, attrName) => {
      const direct = element.getAttribute?.(attrName)
      if (direct != null) return direct
      const ancestor = element.closest?.(`[${attrName}]`)
      return ancestor ? ancestor.getAttribute(attrName) : null
    }

    const onClick = (event) => {
      const target = event.target?.closest?.('[data-action]')
      if (!target) return
      const action = target.getAttribute('data-action')
      const detail = {}
      for (const attr of ['windowId', 'memberId', 'workspaceId', 'route', 'ticketId', 'goalId', 'machineId', 'mode', 'mobileMode', 'formId', 'filter', 'status', 'transition']) {
        const key = attr.replace(/[A-Z]/g, (match) => `-${match.toLowerCase()}`)
        const value = resolveAttr(target, `data-${key}`)
        if (value != null) detail[attr] = value
      }
      extractFormSubmissionDetail(action, detail, target, root, policy)
      event.preventDefault?.()
      void dispatchAction(action, detail)
    }

    const onInput = (event) => {
      const target = event.target
      if (!target) return
      if (target.getAttribute?.('data-action') === 'filter-members-by-machine') {
        void dispatchAction('filter-members-by-machine', { value: target.value })
        return
      }
      const field = target.getAttribute?.('data-property-field') || target.getAttribute?.('data-field') || target.getAttribute?.('name')
      const memberId = resolveAttr(target, 'data-member-id')
      if (field && memberId && target.closest?.('[data-component="property-panel"]')) {
        propertyController.updateDraft(memberId, { [field]: target.value })
      }
    }

    const onPointerDown = (event) => {
      const handle = event.target?.closest?.('[data-resize-handle], [data-splitter]')
      if (!handle) return
      const startX = event.clientX
      const startY = event.clientY
      const edge = handle.getAttribute('data-resize-handle') || handle.getAttribute('data-edge') || 'e'
      const splitter = handle.getAttribute('data-splitter')
      const windowId = resolveAttr(handle, 'data-window-id') || (splitter === 'vertical-main' ? 'window-primary' : null)
      const rowIndex = Number(resolveAttr(handle, 'data-row-index') ?? 0)
      event.preventDefault?.()

      const onPointerUp = (upEvent) => {
        doc.removeEventListener('pointerup', onPointerUp)
        const deltaX = (upEvent.clientX ?? startX) - startX
        const deltaY = (upEvent.clientY ?? startY) - startY
        if (Math.abs(deltaX) > 1 || Math.abs(deltaY) > 1) {
          void dispatchAction('drag-border', {
            windowId,
            edge: splitter === 'horizontal-peer-row' ? 's' : edge,
            rowIndex,
            deltaX,
            deltaY,
            containerWidth: state.viewportWidth || 1280,
            containerHeight: state.viewportHeight || 760,
          })
        }
      }
      doc.addEventListener('pointerup', onPointerUp, { once: true })
    }

    const onWindowResize = () => {
      if (!win) return
      setViewport({
        width: typeof win.innerWidth === 'number' && win.innerWidth > 0 ? win.innerWidth : state.viewportWidth,
        height: typeof win.innerHeight === 'number' && win.innerHeight > 0 ? win.innerHeight : state.viewportHeight,
        userAgent: win.navigator?.userAgent ?? state.userAgent,
      })
    }

    const onHashChange = () => {
      if (suppressHashListener || !win?.location) return
      const parsed = parseNavigationTarget(win.location.hash, {
        fallbackRoute: state.activeRoute,
        fallbackWorkspaceId: state.activeWorkspaceId,
      })
      if (parsed.explicitWorkspace) state.explicitRequestedWorkspaceId = parsed.workspaceId
      void navigate(win.location.hash, {
        workspaceId: parsed.explicitWorkspace ? parsed.workspaceId : state.activeWorkspaceId,
      })
    }

    root.addEventListener('click', onClick)
    root.addEventListener('input', onInput)
    root.addEventListener('pointerdown', onPointerDown)
    root.__ztermV2Handler = onClick
    root.__ztermV2InputHandler = onInput
    root.__ztermV2PointerDownHandler = onPointerDown
    if (win) {
      win.addEventListener('resize', onWindowResize)
      win.addEventListener('orientationchange', onWindowResize)
      win.addEventListener('hashchange', onHashChange)
      root.__ztermV2ResizeHandler = onWindowResize
      root.__ztermV2HashHandler = onHashChange
    }
    if (typeof globalThis !== 'undefined') globalThis.__ZTERM_V2_WEBUI__ = app
  }

  const app = {
    state,
    ports: { daemonApi, terminalClient, deliveryClient, terminalViewportFactory, layoutStore },
    propertyController,
    sessionController,
    helpers,
    ready: null,
    render,
    renderPage: () => renderPage(),
    navigate,
    setViewport,
    dispatchAction,
    mount: attachRoot,
    getState: () => state,
    getViewModel: () => renderPage().model,
    loadWorkspace,
    loadWorkspaces,
    toggleProperty,
    saveProperties,
    sendMessage,
    sendTerminalInput,
    createOrReportTicket,
    transitionWorkspaceTicket,
    createWorkspaceGoal,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    destroy() {
      clearPendingFrameWatches()
      unsubscribeTerminalStatus?.()
      const win = state.document?.defaultView || (typeof window !== 'undefined' ? window : null)
      if (state.mountedRoot && state.document) {
        detachRootListeners(state.mountedRoot, win)
      }
      for (const stash of terminalStashByMemberId.values()) stash.remove()
      terminalStashByMemberId.clear()
      listeners.clear()
    },
  }

  app.ready = initialize()
  return app
}

export { buildHelpers, memoryStorage, GLOBAL_ROUTES, WORKSPACE_ROUTES }
