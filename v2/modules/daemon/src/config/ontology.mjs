import { decideRow, lookupRow } from "../../../../../packages/shared/dist/fsm/table-engine.js";

// @table:objects module=v2_daemon
export const V2_DAEMON_OBJECTS = Object.freeze([
  { object: "V2Daemon", idField: "daemonId", authorityStore: "v2/modules/daemon", derivedViews: "/api/health", owner: "daemon", stateful: false },
  { object: "Graph", idField: "id", authorityStore: "v2/docs/dagpipe/graphs", derivedViews: "/api/dagpipe", owner: "daemon", stateful: false },
  { object: "Account", idField: "accountId", authorityStore: "accounts-store", derivedViews: "/api/accounts/session", owner: "accounts", stateful: true },
  { object: "LoginSession", idField: "sessionTokenHash", authorityStore: "accounts-store", derivedViews: "/api/accounts/login", owner: "accounts", stateful: true },
  { object: "Machine", idField: "machineId", authorityStore: "accounts-directory", derivedViews: "/api/machines", owner: "accounts", stateful: true },
  { object: "MachineLink", idField: "linkId", authorityStore: "connections-link-store", derivedViews: "/api/machines/:id/connection", owner: "connections", stateful: true },
  { object: "LogicalChannel", idField: "channelId", authorityStore: "connections-channel-table", derivedViews: "mux-channel-opened", owner: "connections", stateful: true },
  { object: "Workspace", idField: "workspaceId", authorityStore: "organization.json", derivedViews: "/api/workspaces", owner: "organization", stateful: true },
  { object: "Group", idField: "groupId", authorityStore: "organization.json", derivedViews: "/api/workspaces/:id/tree", owner: "organization", stateful: true },
  { object: "Member", idField: "memberId", authorityStore: "organization.json", derivedViews: "/api/workspaces/:id/tree", owner: "organization", stateful: true },
  { object: "Peer", idField: "peerId", authorityStore: "organization.json", derivedViews: "/api/workspaces/:id/members/:memberId/runtime", owner: "organization", stateful: true },
  { object: "MemberBinding", idField: "bindingId", authorityStore: "members.json", derivedViews: "/api/workspaces/:id/members/:memberId/binding", owner: "members", stateful: true },
  { object: "TerminalTarget", idField: "stableId", authorityStore: "v1-mux-catalog", derivedViews: "/api/terminal/stream", owner: "terminal", stateful: true },
  { object: "Message", idField: "deliveryRef", authorityStore: "v1-receipt-store", derivedViews: "delivery.submit", owner: "delivery", stateful: true },
  { object: "MessageReceipt", idField: "receiptId", authorityStore: "v1-receipt-store", derivedViews: "delivery.query", owner: "delivery", stateful: true },
  { object: "DeliveryAttempt", idField: "attemptRef", authorityStore: "v1-receipt-store", derivedViews: "delivery.resume", owner: "delivery", stateful: true },
  { object: "Goal", idField: "goalId", authorityStore: "goals.json", derivedViews: "/api/workspaces/:id/goals", owner: "goals", stateful: true },
  { object: "Ticket", idField: "bindingId", authorityStore: "tickets.sqlite", derivedViews: "/api/workspaces/:id/tickets", owner: "tickets", stateful: true },
  { object: "TicketOperation", idField: "operationRef", authorityStore: "tickets.sqlite", derivedViews: "/api/workspaces/:id/ticket-operations", owner: "tickets", stateful: true },
  { object: "BoardView", idField: "boardQueryKey", authorityStore: "board-projection", derivedViews: "/api/workspaces/:id/board", owner: "board", stateful: false },
]);

// @table:relations module=v2_daemon
export const V2_DAEMON_RELATIONS = Object.freeze([
  { from: "V2Daemon", relation: "exposes", to: "Graph", cardinality: "1..*", direction: "forward" },
  { from: "V2Daemon", relation: "owns", to: "Account", cardinality: "0..1024", direction: "downward" },
  { from: "V2Daemon", relation: "owns", to: "Workspace", cardinality: "0..256", direction: "downward" },
  { from: "V2Daemon", relation: "owns", to: "Message", cardinality: "0..4096", direction: "downward" },
  { from: "Account", relation: "owns", to: "LoginSession", cardinality: "0..32", direction: "downward" },
  { from: "Account", relation: "owns", to: "Machine", cardinality: "0..128", direction: "downward" },
  { from: "Account", relation: "owns", to: "MachineLink", cardinality: "0..64", direction: "downward" },
  { from: "MachineLink", relation: "targets", to: "Machine", cardinality: "1..1", direction: "forward" },
  { from: "MachineLink", relation: "owns", to: "LogicalChannel", cardinality: "0..32", direction: "downward" },
  { from: "Workspace", relation: "owns", to: "Group", cardinality: "1..256", direction: "downward" },
  { from: "Workspace", relation: "owns", to: "Goal", cardinality: "0..512", direction: "downward" },
  { from: "Workspace", relation: "owns", to: "BoardView", cardinality: "0..64", direction: "downward" },
  { from: "Group", relation: "owns", to: "Member", cardinality: "0..256", direction: "downward" },
  { from: "Member", relation: "represents", to: "Peer", cardinality: "1..1", direction: "forward" },
  { from: "Peer", relation: "owns", to: "MemberBinding", cardinality: "0..1", direction: "downward" },
  { from: "MemberBinding", relation: "targets", to: "TerminalTarget", cardinality: "0..1", direction: "forward" },
  { from: "Message", relation: "owns", to: "MessageReceipt", cardinality: "1..1", direction: "downward" },
  { from: "Message", relation: "owns", to: "DeliveryAttempt", cardinality: "0..16", direction: "downward" },
  { from: "Goal", relation: "owns", to: "Ticket", cardinality: "0..512", direction: "downward" },
  { from: "Goal", relation: "owns", to: "TicketOperation", cardinality: "0..1024", direction: "downward" },
  { from: "BoardView", relation: "projects", to: "Ticket", cardinality: "0..5", direction: "forward" },
]);

// @table:protocols protocol=v2_daemon_http direction=inbound module=v2_daemon
export const V2_DAEMON_PROTOCOLS = Object.freeze([
  { wireKey: "GET /api/health", canonical: "daemon.health", targetOp: "daemon.health" },
  { wireKey: "GET /api/dagpipe", canonical: "daemon.dagpipe_inspect", targetOp: "daemon.dagpipe_inspect" },
  { wireKey: "POST /api/auth/login", canonical: "daemon.auth.login", targetOp: "accounts.verify_session" },
  { wireKey: "GET /api/auth/session", canonical: "daemon.auth.session", targetOp: "accounts.verify_session" },
  { wireKey: "POST /api/auth/logout", canonical: "daemon.auth.logout", targetOp: "accounts.verify_session" },
  { wireKey: "POST /api/accounts/login", canonical: "accounts.login", targetOp: "accounts.login" },
  { wireKey: "GET /api/accounts/session", canonical: "accounts.session", targetOp: "accounts.verify_session" },
  { wireKey: "POST /api/accounts/logout", canonical: "accounts.logout", targetOp: "accounts.verify_session" },
  { wireKey: "GET /api/machines", canonical: "machines.list", targetOp: "accounts.list_machines" },
  { wireKey: "POST /api/machines/:id/connect", canonical: "machines.connect", targetOp: "connections.connect_machine" },
  { wireKey: "GET /api/machines/:id/connection", canonical: "machines.observe", targetOp: "connections.connect_machine" },
  { wireKey: "POST /api/machines/:id/recover", canonical: "machines.recover", targetOp: "connections.connect_machine" },
  { wireKey: "POST /api/machines/:id/disconnect", canonical: "machines.disconnect", targetOp: "connections.connect_machine" },
  { wireKey: "GET /api/machines/:id/sessions", canonical: "machines.sessions", targetOp: "connections.open_channel" },
  { wireKey: "GET /api/terminal/stream", canonical: "terminal.stream", targetOp: "terminal.admit_stream" },
  { wireKey: "POST /api/terminal/input", canonical: "terminal.input", targetOp: "terminal.forward_input" },
  { wireKey: "GET /api/workspaces", canonical: "workspaces.list", targetOp: "organization.list_workspaces" },
  { wireKey: "GET /api/workspaces/:id/tree", canonical: "workspaces.tree", targetOp: "organization.query_tree" },
  { wireKey: "POST /api/workspaces/:id/resolve", canonical: "workspaces.resolve", targetOp: "routing.resolve_member" },
  { wireKey: "GET /api/workspaces/:id/goals", canonical: "goals.list", targetOp: "goals.manage_goal" },
  { wireKey: "GET /api/workspaces/:id/tickets", canonical: "tickets.list", targetOp: "tickets.mutate_ticket" },
  { wireKey: "GET /api/workspaces/:id/board", canonical: "board.query", targetOp: "board.query_manager_board" },
]);

// @table:permissions module=v2_daemon
export const V2_DAEMON_PERMISSIONS = Object.freeze([
  { actor: "any_caller", channel: "http_v2", target: "daemon.liveness", effect: "allow", guard: "public_endpoint" },
  { actor: "v2_operator", channel: "http_v2", target: "daemon.dagpipe", effect: "allow", guard: "public_endpoint" },
  { actor: "v2_operator", channel: "http_v2", target: "accounts.session", effect: "allow", guard: "v2_credential_valid" },
  { actor: "account_holder", channel: "http_v2", target: "machines.directory", effect: "allow", guard: "v2_and_accounts_session_valid" },
  { actor: "workspace_member", channel: "http_v2", target: "workspace.control_plane", effect: "allow", guard: "workspace_token_verified" },
  { actor: "workspace_member", channel: "sse_v2", target: "terminal.stream_and_input", effect: "allow", guard: "workspace_and_binding_verified" },
]);

const HTTP_400_CODES = new Set([
  "CONTROL_INPUT_INVALID",
  "VALIDATION",
  "GOAL_INVALID_NAME",
  "GOAL_PARENT_INVALID",
  "GOAL_OWNER_INVALID",
  "BOARD_INVALID_REQUEST",
  "INVALID_REQUEST",
  "PROVIDER_VALIDATION_FAILED",
  "TARGET_REQUIRED",
  "INPUT_INVALID",
  "REQUEST_INVALID_JSON",
  "invalid_input",
  "TERMINAL_TARGET_IDENTITY_REQUIRED",
]);

const HTTP_401_CODES = new Set([
  "CONTROL_CREDENTIAL_REQUIRED",
  "CONTROL_AUTH_INVALID",
  "UNAUTHENTICATED",
  "BOARD_UNAUTHORIZED",
  "PROVIDER_UNAUTHORIZED",
  "V2_CREDENTIAL_REQUIRED",
  "V2_CREDENTIAL_INVALID",
  "V2_SESSION_EXPIRED",
  "MACHINE_ACCOUNT_SESSION_REQUIRED",
  "unauthorized",
  "peer_identity_mismatch",
]);

const HTTP_403_CODES = new Set([
  "TICKET_SCOPE_FORBIDDEN",
  "TICKET_REPORT_DELEGATION_FORBIDDEN",
  "GOAL_FORBIDDEN",
  "BOARD_SCOPE_FORBIDDEN",
  "ORGANIZATION_FORBIDDEN",
  "ROUTE_FORBIDDEN",
  "MEMBER_FORBIDDEN_SCOPE",
  "MEMBER_FORBIDDEN_WORKSPACE",
  "MEMBER_FORBIDDEN_MEMBER",
  "CSRF_REQUIRED",
  "ORIGIN_NOT_ALLOWED",
  "WORKSPACE_AUTHORIZATION_REQUIRED",
  "WORKSPACE_FORBIDDEN",
  "MACHINE_REVOKED",
  "directory_rejected",
]);

const HTTP_404_CODES = new Set([
  "GOAL_WORKSPACE_NOT_FOUND",
  "GOAL_NOT_FOUND",
  "BOARD_NOT_FOUND",
  "PROVIDER_NOT_FOUND",
  "WORKSPACE_NOT_FOUND",
  "GROUP_NOT_FOUND",
  "MEMBER_NOT_FOUND",
  "ROUTE_NOT_FOUND",
  "CONTROL_MEMBER_NOT_FOUND",
  "MEMBER_BINDING_NOT_FOUND",
  "TARGET_NOT_FOUND",
  "TERMINAL_TARGET_IDENTITY_MISMATCH",
  "MACHINE_NOT_FOUND",
]);

const HTTP_409_CODES = new Set([
  "GOAL_NAME_CONFLICT",
  "GOAL_NOT_EMPTY",
  "GOAL_REFERENCED",
  "GROUP_NAME_CONFLICT",
  "MEMBER_NAME_CONFLICT",
  "BINDING_CONFLICT",
  "OPERATION_CONFLICT",
  "OPERATION_SUPERSEDED",
  "WRITE_OUTCOME_UNKNOWN",
  "ROUTE_AMBIGUOUS",
  "ORGANIZATION_REVISION_STALE",
  "BINDING_GENERATION_STALE",
  "MEMBER_BINDING_INVALID",
  "BINDING_HOST_MISMATCH",
  "MACHINE_NOT_CONNECTED",
  "machine_mismatch",
  "stale_generation",
  "ONTOLOGY_CARDINALITY_MISMATCH",
]);

const HTTP_413_CODES = new Set(["REQUEST_TOO_LARGE"]);

const HTTP_424_CODES = new Set([
  "TERMINAL_TARGET_BINDING_UNAVAILABLE",
  "link_not_found",
  "link_closed",
  "unreachable",
  "unsupported_channel",
  "channel_close_failed",
]);

const HTTP_502_CODES = new Set([
  "BOARD_INVALID_RESPONSE",
  "V1_CONNECTION_AUTH_FAILED",
  "unknown",
]);

const HTTP_503_CODES = new Set([
  "CONTROL_AUTH_UNCONFIGURED",
  "CONTROL_ORGANIZATION_UNCONFIGURED",
  "CONTROL_MEMBERS_UNCONFIGURED",
  "CONTROL_ROUTING_UNCONFIGURED",
  "CONTROL_HOST_PROBE_UNCONFIGURED",
  "GOAL_REFERENCE_UNAVAILABLE",
  "PROVIDER_UNAVAILABLE",
  "WORK_TRACKING_UNCONFIGURED",
  "WORK_TRACKING_ACTOR_UNCONFIGURED",
  "MEMBER_RUNTIME_NOT_CONFIGURED",
  "BINDING_HOST_UNAVAILABLE",
  "BINDING_HOST_IDENTITY_UNAVAILABLE",
  "V2_AUTH_UNCONFIGURED",
  "ACCOUNTS_SERVICE_UNCONFIGURED",
  "TERMINAL_ADMISSION_REQUIRED",
  "MACHINE_SERVICE_UNCONFIGURED",
  "MACHINE_AUTHORIZATION_UNCONFIGURED",
  "MACHINE_CONNECTIONS_UNCONFIGURED",
]);

// @table:decisions object=V2Daemon module=v2_daemon
export const DAEMON_ERROR_STATUS_ROWS = Object.freeze([
  { state: "handling_request", fact: "explicit_http_status", op: "preserve_explicit_status", escalation: "none", httpStatus: 0 },
  { state: "handling_request", fact: "bad_request_code", op: "respond_400", escalation: "caller_fix", httpStatus: 400 },
  { state: "handling_request", fact: "unauthorized_code", op: "respond_401", escalation: "reauthenticate", httpStatus: 401 },
  { state: "handling_request", fact: "forbidden_code", op: "respond_403", escalation: "access_denied", httpStatus: 403 },
  { state: "handling_request", fact: "not_found_code", op: "respond_404", escalation: "resource_missing", httpStatus: 404 },
  { state: "handling_request", fact: "conflict_or_stale_code", op: "respond_409", escalation: "reconcile_state", httpStatus: 409 },
  { state: "handling_request", fact: "payload_too_large_code", op: "respond_413", escalation: "shrink_request", httpStatus: 413 },
  { state: "handling_request", fact: "failed_dependency_code", op: "respond_424", escalation: "recover_link_or_binding", httpStatus: 424 },
  { state: "handling_request", fact: "service_unconfigured_code", op: "respond_503", escalation: "configure_port", httpStatus: 503 },
  { state: "handling_request", fact: "upstream_gateway_code", op: "respond_502", escalation: "inspect_upstream", httpStatus: 502 },
  { state: "handling_request", fact: "unclassified_error_code", op: "respond_500", escalation: "report_error_center", httpStatus: 500 },
]);

function classifyDaemonErrorFact(error) {
  if (error && Number.isInteger(error.status)) {
    return "explicit_http_status";
  }
  const code = String(error?.code || "");
  if (HTTP_400_CODES.has(code)) return "bad_request_code";
  if (HTTP_401_CODES.has(code)) return "unauthorized_code";
  if (HTTP_403_CODES.has(code)) return "forbidden_code";
  if (HTTP_404_CODES.has(code)) return "not_found_code";
  if (HTTP_409_CODES.has(code)) return "conflict_or_stale_code";
  if (HTTP_413_CODES.has(code)) return "payload_too_large_code";
  if (HTTP_424_CODES.has(code)) return "failed_dependency_code";
  if (HTTP_503_CODES.has(code)) return "service_unconfigured_code";
  if (HTTP_502_CODES.has(code) || code.startsWith("V1_") || code.startsWith("TERMINAL_")) {
    return "upstream_gateway_code";
  }
  return "unclassified_error_code";
}

export function resolveDaemonErrorStatus(error) {
  const fact = classifyDaemonErrorFact(error);
  const row = decideRow(DAEMON_ERROR_STATUS_ROWS, (candidate) => candidate.fact === fact);
  return row.fact === "explicit_http_status" ? error.status : row.httpStatus;
}

export const ADMISSION_PASS_THROUGH_CODES = new Set([
  "UNAUTHENTICATED",
  "ROUTE_FORBIDDEN",
  "ROUTE_AMBIGUOUS",
  "VALIDATION",
  "MEMBER_BINDING_NOT_FOUND",
  "MEMBER_RUNTIME_NOT_CONFIGURED",
  "MEMBER_BINDING_INVALID",
  "BINDING_GENERATION_STALE",
]);

// @table:decisions object=TerminalTarget module=v2_daemon
export const TERMINAL_ADMISSION_TRANSLATION_ROWS = Object.freeze([
  { state: "admitting_terminal", fact: "route_not_found", op: "map_member_not_found", escalation: "none" },
  { state: "admitting_terminal", fact: "typed_record_error", op: "preserve_typed_record", escalation: "none" },
  { state: "admitting_terminal", fact: "pass_through_code", op: "preserve_pass_through", escalation: "none" },
  { state: "admitting_terminal", fact: "accounts_error", op: "preserve_accounts_error", escalation: "none" },
  { state: "admitting_terminal", fact: "unclassified_upstream_error", op: "rethrow_raw_error", escalation: "report_error_center" },
]);

export function resolveAdmissionErrorTranslation(error) {
  const code = error && typeof error.code === "string" ? error.code : "";
  const fact = code === "ROUTE_NOT_FOUND"
    ? "route_not_found"
    : (error && error.name === "TypedError" && typeof error.toRecord === "function")
      ? "typed_record_error"
      : ADMISSION_PASS_THROUGH_CODES.has(code)
        ? "pass_through_code"
        : (error && error.name === "AccountsError" && code)
          ? "accounts_error"
          : "unclassified_upstream_error";
  return decideRow(TERMINAL_ADMISSION_TRANSLATION_ROWS, (row) => row.fact === fact);
}

function parseCardinalityBounds(cardinality) {
  const [minText, maxText] = String(cardinality).split("..");
  const min = Number(minText);
  const max = maxText === "*" ? Number.POSITIVE_INFINITY : Number(maxText);
  return { min, max };
}

export function checkV2RelationCount(from, relation, to, nextCount) {
  const rel = lookupRow(
    V2_DAEMON_RELATIONS,
    (row) => row.from === from && row.relation === relation && row.to === to,
  );
  if (!rel) {
    throw new Error(`ONTOLOGY_RELATION_NOT_FOUND:${from}:${relation}:${to}`);
  }
  const { min, max } = parseCardinalityBounds(rel.cardinality);
  if (!Number.isInteger(nextCount) || nextCount < min || nextCount > max) {
    const err = new Error(
      `Relation ${from} --${relation}--> ${to} cardinality ${rel.cardinality} violated by count ${nextCount}.`,
    );
    err.code = "ONTOLOGY_CARDINALITY_MISMATCH";
    throw err;
  }
  return true;
}
