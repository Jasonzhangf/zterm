import { createReadStream } from "node:fs";
import { randomBytes } from "node:crypto";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { asTypedError } from "../../../errors/src/public/index.mjs";
import { observation } from "../../../status/src/public/index.mjs";
import { frameToAnsi, frameToText } from "../../../terminal/src/public/index.mjs";
import { isTypedError as isControlTypedError } from "../../../organization/src/public/typed-error.mjs";
import { MEMBER_ERROR_CODES } from "../../../members/src/public/index.mjs";
import {
  checkV2RelationCount,
  DAEMON_HTTP_COLD_POLICY,
  resolveDaemonErrorStatus,
  resolveMemberAvailabilityDecision,
} from "../config/ontology.mjs";
import { inspectV2DaemonDagpipe } from "../operators/dagpipe-runtime.mjs";
import {
  assertDaemonPortRequirement,
  DAEMON_HTTP_ROUTE_CHIP,
  DAEMON_V2_AUTH_CHIP,
  daemonTypedError,
  extractAccountsSessionHeader,
  extractBearerToken,
  extractV2CredentialHeader,
  parseCookies,
  requestOriginAllowed,
  runControlOperation,
  toControlErrorRecord,
  toControlTypedError,
  withTerminalAdmission,
} from "../operators/http-chips.mjs";
import { createTerminalAdmission, requireTarget } from "../operators/terminal-admission.mjs";

const moduleDir = path.dirname(fileURLToPath(import.meta.url));
const repoRootDir = path.resolve(moduleDir, "../../../../..");
const defaultWebuiDir = path.resolve(moduleDir, "../../../webui/src");
const sharedFsmDistDir = path.resolve(repoRootDir, "packages/shared/dist/fsm");
const runtimeContractsOperatorsDistDir = path.resolve(repoRootDir, "packages/runtime-contracts/dist/operators");

export function resolveV1WsUrl(baseUrl, token) {
  const trimmed = typeof baseUrl === "string" ? baseUrl.trim() : "";
  const fallback = process.env.ZTERM_V1_HOST && process.env.ZTERM_V1_PORT
    ? `ws://${process.env.ZTERM_V1_HOST}:${process.env.ZTERM_V1_PORT}/ws`
    : "ws://127.0.0.1:3333/ws";
  const url = new URL(trimmed || fallback);
  if (token && !url.searchParams.has("token")) {
    url.searchParams.set("token", token);
  }
  return url.toString();
}

function validateNonEmptyString(value, field, operationId) {
  if (typeof value !== "string" || !value.trim()) {
    throw daemonTypedError("CONTROL_INPUT_INVALID", operationId, `${field} must be a non-empty string.`, `${field} must be a non-empty string.`);
  }
  return value;
}

function requireBodyText(body, field, operationId) {
  return validateNonEmptyString(body?.[field], field, operationId);
}

function validateExpectedRevision(value, operationId) {
  if (!Number.isInteger(value)) {
    throw daemonTypedError("CONTROL_INPUT_INVALID", operationId, "expectedRevision must be an integer.");
  }
  return value;
}

function validateNonNegativeInt(value, field, operationId) {
  if (!Number.isInteger(value) || value < 0) {
    throw daemonTypedError("CONTROL_INPUT_INVALID", operationId, `${field} must be a non-negative integer.`);
  }
  return value;
}

function parsePositiveInteger(value, field, fallback, operationId) {
  if (value === undefined || value === null || value === "") return fallback;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw daemonTypedError("CONTROL_INPUT_INVALID", operationId, `${field} must be a non-negative integer.`);
  }
  return parsed;
}

function parseOptionalInteger(value) {
  return value === null || value.trim() === "" ? undefined : Number(value);
}

function optionalQueryText(url, name) {
  const value = url.searchParams.get(name);
  return value === null || value === "" ? undefined : value;
}

function assertRouteMethod(route, request) {
  if (!route.methodAllowed) {
    throw daemonTypedError(
      "METHOD_NOT_ALLOWED",
      route.operationId,
      "HTTP method is not allowed for this endpoint.",
      `${request.method} ${request.url}`,
    );
  }
}

function redactWsUrl(value) {
  try {
    const url = new URL(value);
    if (url.searchParams.has("token")) {
      url.searchParams.set("token", "<redacted>");
    }
    return url.toString();
  } catch {
    return "<invalid-url>";
  }
}

export function createDaemon({
  v1WsUrl = process.env.ZTERM_V1_WS_URL || "",
  v1Token = process.env.ZTERM_V1_AUTH_TOKEN || "",
  v2Token = process.env.ZTERM_V2_AUTH_TOKEN || "",
  webuiDir = defaultWebuiDir,
  log = () => {},
  sessionTtlMs = DAEMON_HTTP_COLD_POLICY.defaultSessionTtlMs,
  policy = DAEMON_HTTP_COLD_POLICY,
  terminalPort,
  admission = null,
  clientInstanceId,
  workspaceAuth,
  organization,
  members,
  routing,
  memberHostObserver,
  terminalCatalog,
  authService,
  machineService,
  machineAuthorization,
  connectionManager,
  machineLinks = new Map(),
  goals,
  tickets,
  board,
  resolveActor,
} = {}) {
  const resolvedV1WsUrl = resolveV1WsUrl(v1WsUrl, v1Token);
  const terminal = terminalPort || createLazyTerminal({ wsUrl: resolvedV1WsUrl, clientInstanceId, log });
  const terminalAdmission = admission
    ? createTerminalAdmission({
        auth: admission.auth,
        members: admission.members,
        routing: admission.routing,
        machineTerminal: admission.machineTerminal,
        resolveBindingTarget: admission.resolveBindingTarget,
        terminal,
        log,
      })
    : null;
  const context = {
    policy,
    terminal,
    admission: terminalAdmission,
    v2Token,
    webuiDir,
    sessions: new Map(),
    sessionTtlMs,
    log,
    resolvedV1WsUrl,
    workspaceAuth,
    organization,
    members,
    routing,
    memberHostObserver,
    terminalCatalog,
    authService,
    machineService,
    machineAuthorization,
    connectionManager,
    machineLinks,
    goals,
    tickets,
    board,
    resolveActor,
  };

  const server = createServer((request, response) => {
    handleRequest({ request, response, context }).catch((error) => {
      const typed = asTypedError(error, {
        code: "DAEMON_REQUEST_FAILED",
        owningModule: "daemon",
        operationId: "request",
        message: "The daemon request failed.",
      });
      log({ event: "request.error", path: request.url, error: typed.toJSON() });
      if (!response.headersSent) {
        sendJson(response, statusForError(typed), { error: typed.toJSON() });
      } else {
        response.end();
      }
    });
  });

  server.on("close", () => {
    for (const link of machineLinks.values()) {
      try {
        context.connectionManager?.closeOwnLink(link);
      } catch {}
    }
    machineLinks.clear();
    void terminal.close?.();
    void context.tickets?.closeStore?.();
  });

  return { server, terminal, resolvedV1WsUrl: redactWsUrl(resolvedV1WsUrl) };
}

function createLazyTerminal({ wsUrl, clientInstanceId, log }) {
  let terminal = null;
  async function ensureTerminal() {
    if (!terminal) {
      const { TerminalPort } = await import("../../../terminal/src/public/index.mjs");
      terminal = new TerminalPort({ wsUrl, clientInstanceId, log });
    }
    return terminal;
  }
  return {
    async listSessions() {
      return (await ensureTerminal()).listSessions();
    },
    async subscribe(target, callbacks) {
      return (await ensureTerminal()).subscribe(target, callbacks);
    },
    async input(target, data) {
      return (await ensureTerminal()).input(target, data);
    },
    async close() {
      if (!terminal) return;
      return (await ensureTerminal()).close?.();
    },
  };
}

async function handleRequest({ request, response, context }) {
  const url = new URL(request.url, "http://127.0.0.1");
  context.log({ event: "request", method: request.method, path: url.pathname });

  const resolved = DAEMON_HTTP_ROUTE_CHIP.run(context.policy, {
    method: request.method,
    pathname: url.pathname,
  });

  if (!resolved.matched) {
    if (resolved.fallbackOp === "serve_static_asset") {
      return serveStatic(response, context, url.pathname);
    }
    const isMethodErr = resolved.errorCode === "METHOD_NOT_ALLOWED";
    return sendJson(response, resolved.httpStatus, {
      error: daemonTypedError(
        resolved.errorCode,
        "route",
        isMethodErr ? "HTTP method is not allowed for this endpoint." : "Route was not found.",
        isMethodErr ? `${request.method} ${url.pathname}` : url.pathname,
      ).toJSON(),
    });
  }

  if (resolved.family === "machine") {
    return handleMachineRoute({ request, response, context, route: resolved });
  }
  if (resolved.family === "workspace" || resolved.family === "work") {
    return handleWorkspaceRoute({ request, response, context, url, route: resolved });
  }

  switch (resolved.kind) {
    case "health":
      return sendJson(response, 200, {
        status: "ok",
        observation: observation("daemon", { livenessOnly: true }),
      });
    case "dagpipe":
      return sendJson(response, 200, {
        status: "ok",
        dagpipe: inspectV2DaemonDagpipe(),
        observation: observation("dagpipe", { scope: "zterm-v2-daemon" }),
      });
    case "auth-login":
      return login(request, response, context);
    case "auth-session":
      return sessionState(request, response, context);
    case "auth-logout":
      return logout(request, response, context);
    case "accounts-login":
      return accountsLogin(request, response, context);
    case "accounts-session":
      return accountsSession(request, response, context);
    case "accounts-logout":
      return accountsLogout(request, response, context);
    case "v1-sessions": {
      authenticate(request, context);
      const sessions = await context.terminal.listSessions();
      return sendJson(response, 200, {
        sessions,
        observation: observation("v1-mux", { sessions: sessions.length }),
      });
    }
    case "terminal-stream":
      assertDaemonPortRequirement(resolved.portReq, context, resolved.operationId);
      return streamTerminal(request, response, context, url, extractAccountsSessionHeader(request.headers));
    case "terminal-input":
      assertDaemonPortRequirement(resolved.portReq, context, resolved.operationId);
      return sendTerminalInput(request, response, context, extractAccountsSessionHeader(request.headers));
    case "workspaces-list":
      return listWorkspaces(request, response, context, resolved);
    default:
      return sendJson(response, 404, {
        error: daemonTypedError("ROUTE_NOT_FOUND", "route", "Route was not found.", url.pathname).toJSON(),
      });
  }
}

async function handleMachineRoute({ request, response, context, route }) {
  authenticate(request, context);
  const accountsToken = extractAccountsSessionHeader(request.headers);
  const { machineId } = route.params;

  if (route.kind === "machine-list") {
    assertRouteMethod(route, request);
    assertDaemonPortRequirement(route.portReq, context, route.operationId, { accountsToken });
    const machines = await runControlOperation(
      route.operationId,
      () => context.machineService.listAuthorizedMachines(accountsToken),
      context.policy,
    );
    return sendJson(response, 200, {
      machines,
      observation: observation("accounts", { machines: machines.length }),
    });
  }

  assertDaemonPortRequirement(route.portReq, context, route.operationId, { accountsToken });
  assertRouteMethod(route, request);
  const authorization = await authorizeCallerMachine(machineId, accountsToken, context, route.operationId);
  const linkKey = machineLinkKey(authorization, machineId);

  if (route.kind === "machine-connect" || route.kind === "machine-recover") {
    const link = await withTerminalAdmission(
      route.operationId,
      () => context.connectionManager.connect(machineId, accountsToken, authorization),
    );
    let connection;
    try {
      connection = await withTerminalAdmission(
        route.operationId,
        () => context.connectionManager.observeLink(link),
      );
    } catch (error) {
      try { context.connectionManager.closeOwnLink(link); } catch {}
      throw error;
    }
    if (!context.machineLinks.has(linkKey)) {
      let existingForAccount = 0;
      for (const key of context.machineLinks.keys()) {
        if (machineLinkAccountId(key) === authorization.accountId) existingForAccount += 1;
      }
      try {
        checkV2RelationCount("Account", "owns", "MachineLink", existingForAccount + 1);
      } catch (err) {
        try { context.connectionManager.closeOwnLink(link); } catch {}
        throw daemonTypedError(
          "ONTOLOGY_CARDINALITY_MISMATCH",
          route.operationId,
          err.message,
          { accountId: authorization.accountId, nextCount: existingForAccount + 1 },
        );
      }
    }
    context.machineLinks.set(linkKey, link);
    return sendJson(response, 200, {
      connection,
      observation: observation("connections", {
        machineId: connection.machineId,
        generation: connection.generation,
        status: connection.status,
        freshness: connection.freshness,
      }),
    });
  }

  if (route.kind === "machine-connection") {
    const link = context.machineLinks.get(linkKey);
    if (!link) {
      return sendJson(response, 200, {
        connection: null,
        status: "unavailable",
        observation: observation("connections", {
          machineId,
          status: "unavailable",
          freshness: "unavailable",
        }),
      });
    }
    const connection = await withTerminalAdmission(
      route.operationId,
      () => context.connectionManager.observeLink(link),
    );
    return sendJson(response, 200, {
      connection,
      status: connection.status,
      observation: observation("connections", {
        machineId: connection.machineId,
        generation: connection.generation,
        status: connection.status,
        freshness: connection.freshness,
      }),
    });
  }

  if (route.kind === "machine-disconnect") {
    const link = requireCurrentMachineLink(linkKey, machineId, context, route.operationId);
    await withTerminalAdmission(route.operationId, () => context.connectionManager.closeOwnLink(link));
    context.machineLinks.delete(linkKey);
    return sendJson(response, 200, {
      disconnected: true,
      machineId,
      connection: null,
      status: "unavailable",
      observation: observation("connections", {
        machineId,
        status: "unavailable",
        freshness: "unavailable",
      }),
    });
  }

  if (route.kind === "machine-sessions") {
    const link = requireCurrentMachineLink(linkKey, machineId, context, route.operationId);
    const sessions = await withTerminalAdmission(
      route.operationId,
      () => context.connectionManager.listSessions(link),
    );
    return sendJson(response, 200, {
      sessions,
      observation: observation("connections", {
        machineId,
        generation: link.generation,
        sessions: sessions.length,
      }),
    });
  }

  throw daemonTypedError("ROUTE_NOT_FOUND", route.operationId, "Route was not found.", request.url);
}

function requireCurrentMachineLink(linkKey, machineId, context, operationId) {
  const link = context.machineLinks.get(linkKey);
  if (!link) {
    throw daemonTypedError(
      "MACHINE_NOT_CONNECTED",
      operationId,
      "The machine has no current connection in this caller scope.",
      { machineId },
    );
  }
  return link;
}

async function authorizeCallerMachine(machineId, accountsToken, context, operationId) {
  return runControlOperation(operationId, async () => {
    const authorization = await context.machineAuthorization.authorizeCallerMachine(machineId, accountsToken);
    const accountId = typeof authorization?.accountId === "string" ? authorization.accountId.trim() : "";
    if (!accountId) {
      throw daemonTypedError("MACHINE_ACCOUNT_SESSION_REQUIRED", operationId, "The accounts machine authorization has no account scope.");
    }
    if (authorization.machineId !== machineId) {
      throw daemonTypedError("machine_mismatch", operationId, "Machine authorization does not match the requested machine.", machineId);
    }
    return authorization;
  }, context.policy);
}

function machineLinkKey(authorization, machineId) {
  return JSON.stringify([authorization.accountId, machineId]);
}

function machineLinkAccountId(key) {
  const [accountId] = JSON.parse(key);
  return accountId;
}

async function handleWorkspaceRoute({ request, response, context, url, route }) {
  const { token, account } = await controlAuth(request, context);
  assertDaemonPortRequirement(
    route.portReq,
    context,
    route.family === "workspace" ? route.kind : route.operationId,
  );
  if (route.family === "work") {
    return handleWorkTrackingRoute({ request, response, context, url, route, token, account });
  }

  const { workspaceId, memberId } = route.params;
  if (route.kind === "member-runtime" && request.method === "GET") {
    const member = await queryMemberControl(token, workspaceId, memberId, context);
    return sendJson(response, 200, member);
  }
  assertRouteMethod(route, request);

  if (route.kind === "tree") {
    const tree = await listWorkspaceTree(token, workspaceId, context);
    return sendJson(response, 200, tree);
  }

  const body = await readJson(request, context.policy);
  const opId = route.operationId;

  if (route.kind === "create-group") {
    const group = await runControlOperation(opId, () => context.organization.createGroup({
      token,
      workspaceId,
      name: requireBodyText(body, "name", opId),
      parentGroupId: body.parentGroupId ?? null,
      expectedRevision: validateExpectedRevision(body.expectedRevision, opId),
    }), context.policy);
    return sendJson(response, 201, { group });
  }

  if (route.kind === "create-member") {
    const member = await runControlOperation(opId, () => context.organization.addMember({
      token,
      workspaceId,
      groupId: requireBodyText(body, "groupId", opId),
      name: requireBodyText(body, "name", opId),
      ...(body.managerMemberId !== undefined ? { managerMemberId: body.managerMemberId } : {}),
      expectedRevision: validateExpectedRevision(body.expectedRevision, opId),
    }), context.policy);
    return sendJson(response, 201, { member });
  }

  if (route.kind === "member-runtime") {
    await findAuthorizedMember(token, workspaceId, memberId, context, opId);
    if (typeof context.members.configureRuntime !== "function") {
      throw daemonTypedError("CONTROL_MEMBERS_UNCONFIGURED", opId, "The members runtime write port is not configured.");
    }
    const runtime = await runControlOperation(opId, () => context.members.configureRuntime({
      token,
      memberId,
      machineId: requireBodyText(body, "machineId", opId),
      hostKind: requireBodyText(body, "hostKind", opId),
      agentKind: requireBodyText(body, "agentKind", opId),
      launchProfileRef: requireBodyText(body, "launchProfileRef", opId),
    }), context.policy);
    return sendJson(response, 200, { runtime });
  }

  if (route.kind === "member-binding") {
    await findAuthorizedMember(token, workspaceId, memberId, context, opId);
    if (typeof context.members.bindSession !== "function") {
      throw daemonTypedError("CONTROL_MEMBERS_UNCONFIGURED", opId, "The members binding port is not configured.");
    }
    validateNonNegativeInt(body.expectedGeneration, "expectedGeneration", opId);
    const binding = await runControlOperation(opId, () => context.members.bindSession({
      token,
      memberId,
      sessionId: requireBodyText(body, "sessionId", opId),
      anchor: requireBodyText(body, "anchor", opId),
      expectedGeneration: body.expectedGeneration,
      ...(body.terminalTarget !== undefined ? { terminalTarget: body.terminalTarget } : {}),
    }), context.policy);
    return sendJson(response, 200, { binding });
  }

  if (route.kind === "member-restore-binding") {
    await findAuthorizedMember(token, workspaceId, memberId, context, opId);
    if (typeof context.members.restoreBinding !== "function") {
      throw daemonTypedError("CONTROL_MEMBERS_UNCONFIGURED", opId, "The members restore port is not configured.");
    }
    validateNonNegativeInt(body.expectedGeneration, "expectedGeneration", opId);
    const verification = await runControlOperation(opId, () => context.members.restoreBinding({
      token,
      memberId,
      machineId: requireBodyText(body, "machineId", opId),
      expectedGeneration: body.expectedGeneration,
    }), context.policy);
    return sendJson(response, 200, { verification });
  }

  if (route.kind === "resolve") {
    const address = buildResolveAddress(body);
    const resolved = await runControlOperation(
      opId,
      () => context.routing.resolve({ token, workspaceId, address }),
      context.policy,
    );
    return sendJson(response, 200, {
      resolved,
      observation: observation("routing", { workspaceId, memberId: resolved.memberId }),
    });
  }

  throw daemonTypedError("ROUTE_NOT_FOUND", "workspace.route", "Route was not found.", request.url);
}

async function resolveWorkTrackingActor(context, token, account, workspaceId) {
  const resolver = typeof context.tickets?.resolveActor === "function"
    ? context.tickets.resolveActor.bind(context.tickets)
    : (typeof context.resolveActor === "function" ? context.resolveActor : null);
  if (!resolver) {
    throw daemonTypedError("WORK_TRACKING_ACTOR_UNCONFIGURED", "work-tracking.auth", "The verified account-to-member resolver is not configured.");
  }
  return runControlOperation("work-tracking.auth", () => resolver({ token, account, workspaceId }), context.policy);
}

function projectTicketObservation(item, allowedTransitions = []) {
  return (!item || typeof item !== "object") ? item : { ...item, allowedTransitions };
}

async function handleWorkTrackingRoute({ request, response, context, url, route, token, account }) {
  assertRouteMethod(route, request);
  const { operationId } = route;
  const { workspaceId, goalId, bindingId } = route.params;

  if (route.kind === "work-goals") {
    if (request.method === "GET") {
      const parentGoalId = optionalQueryText(url, "parentGoalId");
      const goals = await runControlOperation(operationId, () => context.goals.listGoals({
        token,
        workspaceId,
        ...(parentGoalId ? { parentGoalId } : {}),
      }), context.policy);
      return sendJson(response, 200, { goals });
    }
    const body = await readJson(request, context.policy);
    const goal = await runControlOperation(operationId, () => context.goals.createGoal({
      token,
      workspaceId,
      name: requireBodyText(body, "name", operationId),
      ownerMemberId: requireBodyText(body, "ownerMemberId", operationId),
      ...(body.parentGoalId !== undefined ? { parentGoalId: body.parentGoalId } : {}),
      ...(body.status !== undefined ? { status: body.status } : {}),
    }), context.policy);
    return sendJson(response, 200, { goal });
  }

  if (route.kind === "work-goal") {
    const goal = await runControlOperation(
      operationId,
      () => context.goals.getGoal({ token, workspaceId, goalId }),
      context.policy,
    );
    return sendJson(response, 200, { goal });
  }

  if (route.kind === "work-board") {
    const managerId = requireBodyText({ managerId: url.searchParams.get("managerId") }, "managerId", operationId);
    const result = await runControlOperation(
      operationId,
      () => context.board.queryManagerBoard({ token, workspaceId, managerId }),
      context.policy,
    );
    return sendJson(response, 200, result);
  }

  const actor = await resolveWorkTrackingActor(context, token, account, workspaceId);

  if (route.kind === "work-tickets") {
    if (request.method === "GET") {
      const status = optionalQueryText(url, "status") || "all";
      if (!context.policy.ticketStatuses.includes(status)) {
        throw daemonTypedError("CONTROL_INPUT_INVALID", operationId, "status must be all, open, or closed.");
      }
      const goalFilter = optionalQueryText(url, "goalId");
      const ownerFilter = optionalQueryText(url, "ownerMemberId");
      const cursor = optionalQueryText(url, "cursor");
      const result = await runControlOperation(operationId, () => context.tickets.list(actor, {
        workspaceId,
        ...(goalFilter ? { goalId: goalFilter } : {}),
        status,
        ...(ownerFilter ? { ownerMemberId: ownerFilter } : {}),
        limit: parsePositiveInteger(url.searchParams.get("limit"), "limit", context.policy.defaultTicketLimit, operationId),
        ...(cursor ? { cursor } : {}),
      }), context.policy);
      const items = await Promise.all(result.items.map(async (item) => projectTicketObservation(
        item,
        await context.tickets.authorizedTransitions(actor, item),
      )));
      return sendJson(response, 200, { ...result, items });
    }
    const body = await readJson(request, context.policy);
    if (!context.policy.ticketCategories.includes(body.category)) {
      throw daemonTypedError("CONTROL_INPUT_INVALID", operationId, "category must be requirement, bug, report, or other.");
    }
    if (!Number.isSafeInteger(body.priority)) {
      throw daemonTypedError("CONTROL_INPUT_INVALID", operationId, "priority must be an integer.");
    }
    const result = await runControlOperation(operationId, async () => {
      const created = await context.tickets.create(actor, {
        operationId: requireBodyText(body, "operationId", operationId),
        workspaceId,
        goalId: requireBodyText(body, "goalId", operationId),
        ownerMemberId: requireBodyText(body, "ownerMemberId", operationId),
        category: body.category,
        title: requireBodyText(body, "title", operationId),
        description: typeof body.description === "string" ? body.description : "",
        priority: body.priority,
      });
      if (created.operation?.state === "succeeded" && created.binding?.bindingId) {
        const authoritative = await context.tickets.get(actor, { bindingId: created.binding.bindingId });
        return {
          ...created,
          ticket: projectTicketObservation(
            authoritative,
            await context.tickets.authorizedTransitions(actor, authoritative),
          ),
        };
      }
      return created;
    }, context.policy);
    return sendJson(response, 200, result);
  }

  if (route.kind === "work-ticket") {
    const ticketObs = await runControlOperation(
      operationId,
      () => context.tickets.getInWorkspace(actor, workspaceId, bindingId),
      context.policy,
    );
    return sendJson(response, 200, projectTicketObservation(
      ticketObs,
      await context.tickets.authorizedTransitions(actor, ticketObs),
    ));
  }

  if (route.kind === "work-ticket-report") {
    const body = await readJson(request, context.policy);
    if (!context.policy.ticketReportKinds.includes(body.reportKind)) {
      throw daemonTypedError("CONTROL_INPUT_INVALID", operationId, "reportKind must be status, result, blocker, or note.");
    }
    const result = await runControlOperation(operationId, () => context.tickets.appendReportInWorkspace(actor, workspaceId, {
      operationId: requireBodyText(body, "operationId", operationId),
      bindingId,
      actorMemberId: requireBodyText(body, "actorMemberId", operationId),
      ...(body.executingMemberId !== undefined ? { executingMemberId: body.executingMemberId } : {}),
      reportKind: body.reportKind,
      body: requireBodyText(body, "body", operationId),
    }), context.policy);
    return sendJson(response, 200, result);
  }

  if (route.kind === "work-ticket-close" || route.kind === "work-ticket-reopen") {
    const body = await readJson(request, context.policy);
    const method = route.kind === "work-ticket-close" ? "closeInWorkspace" : "reopenInWorkspace";
    const result = await runControlOperation(operationId, () => context.tickets[method](actor, workspaceId, {
      operationId: requireBodyText(body, "operationId", operationId),
      bindingId,
    }), context.policy);
    return sendJson(response, 200, result);
  }

  if (route.kind === "work-ticket-operations") {
    const operations = await runControlOperation(
      operationId,
      () => context.tickets.listPendingWrites(actor, workspaceId),
      context.policy,
    );
    return sendJson(response, 200, { operations: context.tickets.operationsView(operations) });
  }

  throw daemonTypedError("ROUTE_NOT_FOUND", operationId, "Route was not found.", request.url);
}

async function controlAuth(request, context) {
  if (!requestOriginAllowed(request.headers)) {
    throw daemonTypedError("ORIGIN_NOT_ALLOWED", "control.auth", "Cross-origin request is not allowed.");
  }
  if (!context.workspaceAuth || typeof context.workspaceAuth.verify !== "function") {
    throw daemonTypedError("CONTROL_AUTH_UNCONFIGURED", "control.auth", "The control-plane workspace authorization adapter is not configured.");
  }
  const token = extractAccountsSessionHeader(request.headers) || extractBearerToken(request.headers);
  if (!token) {
    throw daemonTypedError("CONTROL_CREDENTIAL_REQUIRED", "control.auth", "A control-plane credential is required.");
  }
  const account = await runControlOperation("control.auth", () => context.workspaceAuth.verify(token), context.policy);
  if (!account || typeof account !== "object") {
    throw daemonTypedError("CONTROL_AUTH_INVALID", "control.auth", "The workspace authorization adapter returned an invalid account context.");
  }
  return { token, account };
}

async function listWorkspaces(request, response, context, route) {
  const { token } = await controlAuth(request, context);
  assertDaemonPortRequirement(route.portReq, context, route.operationId);
  const workspaces = await runControlOperation(
    route.operationId,
    () => context.organization.listWorkspaces({ token }),
    context.policy,
  );
  sendJson(response, 200, {
    workspaces,
    observation: observation("organization", { workspaces: workspaces.length }),
  });
}

async function listWorkspaceTree(token, workspaceId, context) {
  const tree = await runControlOperation(
    "workspace.tree",
    () => context.organization.queryTree({ token, workspaceId }),
    context.policy,
  );
  const groups = collectGroups(tree.root);
  const members = groups.flatMap((group) => group.members ?? []);
  const controls = new Map();
  for (const member of members) {
    controls.set(member.memberId, await projectMemberControl(token, member, context, { preserveUnbound: true }));
  }
  for (const member of members) {
    const control = controls.get(member.memberId);
    Object.assign(member, {
      availability: control.availability,
      runtime: control.runtime,
      binding: control.binding,
    });
  }
  const terminalCatalog = await observeTerminalCatalog(context);
  const organizationTargets = new Set(
    members.flatMap((member) => [member.memberId, member.name].filter(Boolean)),
  );
  const unassignedTerminalTargets = terminalCatalog.status === "observed"
    ? terminalCatalog.sessions
        .map((session) => session.name ?? session.id ?? session.target ?? null)
        .filter((target) => target !== null && !organizationTargets.has(target))
    : null;
  return {
    workspace: tree.workspace,
    root: tree.root,
    observation: observation("daemon-control-plane", {
      workspaceId,
      memberCount: members.length,
      unassignedTerminalTargets,
      terminalCatalog: {
        status: terminalCatalog.status,
        reason: terminalCatalog.reason ?? null,
        ...(terminalCatalog.error ? { error: terminalCatalog.error } : {}),
      },
    }),
  };
}

async function observeTerminalCatalog(context) {
  if (!context.terminalCatalog || typeof context.terminalCatalog.listSessions !== "function") {
    return { status: "unknown", reason: "terminal_catalog_unconfigured", sessions: null };
  }
  let sessions;
  try {
    sessions = await context.terminalCatalog.listSessions();
  } catch (error) {
    return {
      status: "unknown",
      reason: "terminal_catalog_unavailable",
      sessions: null,
      error: toControlErrorRecord(error, "workspace.tree.terminal-catalog", context.policy),
    };
  }
  if (!Array.isArray(sessions)) {
    return {
      status: "unknown",
      reason: "terminal_catalog_invalid",
      sessions: null,
      error: toControlErrorRecord(
        daemonTypedError("TERMINAL_CATALOG_INVALID", "workspace.tree.terminal-catalog", "The terminal catalog port returned an invalid observation."),
        "workspace.tree.terminal-catalog",
        context.policy,
      ),
    };
  }
  return { status: "observed", reason: null, sessions };
}

function collectGroups(node, result = []) {
  if (!node) return result;
  result.push(node);
  for (const child of node.children ?? []) {
    collectGroups(child, result);
  }
  return result;
}

async function queryMemberControl(token, workspaceId, memberId, context, options = {}) {
  const { member, group } = await findAuthorizedMember(token, workspaceId, memberId, context, "workspace.member-runtime");
  return projectMemberControl(token, { ...member, groupPath: group.path }, context, options);
}

async function findAuthorizedMember(token, workspaceId, memberId, context, operationId) {
  const tree = await runControlOperation(
    operationId,
    () => context.organization.queryTree({ token, workspaceId }),
    context.policy,
  );
  const group = collectGroups(tree.root)
    .find((candidate) => (candidate.members ?? []).some((member) => member.memberId === memberId));
  const member = group?.members?.find((candidate) => candidate.memberId === memberId);
  if (!group || !member) {
    throw daemonTypedError("CONTROL_MEMBER_NOT_FOUND", operationId, "The member is not in the requested workspace.", `${memberId} in ${workspaceId}`);
  }
  return { member, group };
}

async function projectMemberControl(token, member, context, options = {}) {
  let runtime = null;
  let binding = null;
  let bindingGeneration = 0;
  const { memberId } = member;
  try {
    runtime = await context.members.queryRuntime({ token, memberId });
  } catch (error) {
    if (!isControlTypedError(error) || error.code !== MEMBER_ERROR_CODES.MEMBER_RUNTIME_NOT_CONFIGURED) {
      throw toControlTypedError(error, "workspace.member-runtime", context.policy);
    }
  }
  if (runtime) {
    const bindingState = await runControlOperation(
      "workspace.member-runtime",
      () => context.members.queryBindingState({ token, memberId }),
      context.policy,
    );
    bindingGeneration = bindingState.generation;
    binding = bindingState.binding ?? null;
  }
  let availability;
  if (binding) {
    availability = await observeMemberAvailability(context, { memberId, runtime, binding });
  } else {
    const decision = resolveMemberAvailabilityDecision("binding_missing");
    availability = {
      status: decision.status,
      reason: decision.defaultReason,
      unbound: options.preserveUnbound === true,
      observedAt: new Date().toISOString(),
      bindingGeneration: null,
      sessionId: null,
      anchor: null,
    };
  }

  return {
    member: { ...member },
    runtime,
    binding,
    availability,
    bindingGeneration,
    agentCapabilities: context.policy.memberAgentCapabilities,
  };
}

async function observeMemberAvailability(context, { memberId, runtime, binding }) {
  const baseBindingGeneration = binding.generation ?? binding.bindingGeneration ?? null;
  if (!context.memberHostObserver || typeof context.memberHostObserver.observe !== "function") {
    const decision = resolveMemberAvailabilityDecision("observer_unconfigured");
    return {
      status: decision.status,
      reason: decision.defaultReason,
      observedAt: new Date().toISOString(),
      bindingGeneration: baseBindingGeneration,
      sessionId: binding.sessionId ?? null,
      anchor: binding.anchor ?? null,
      machineId: runtime.machineId ?? null,
    };
  }
  try {
    const obs = await context.memberHostObserver.observe({ memberId, runtime, binding });
    const decision = resolveMemberAvailabilityDecision(
      obs.available === false ? "host_observed_unavailable" : "host_observed_available",
    );
    return {
      status: decision.status,
      reason: obs.available === false ? (obs.reason ?? decision.defaultReason) : decision.defaultReason,
      observedAt: obs.observedAt ?? new Date().toISOString(),
      bindingGeneration: baseBindingGeneration,
      sessionId: obs.sessionId ?? binding.sessionId ?? null,
      anchor: obs.anchor ?? binding.anchor ?? null,
      machineId: obs.machineId ?? runtime.machineId ?? null,
    };
  } catch (error) {
    const typed = isControlTypedError(error);
    const decision = resolveMemberAvailabilityDecision(
      typed ? "host_observation_typed_error" : "host_observation_generic_error",
    );
    return {
      status: decision.status,
      reason: typed ? error.code : decision.defaultReason,
      observedAt: new Date().toISOString(),
      bindingGeneration: baseBindingGeneration,
      sessionId: binding.sessionId ?? null,
      anchor: binding.anchor ?? null,
      machineId: runtime.machineId ?? null,
    };
  }
}

function buildResolveAddress(body) {
  const address = {
    machineId: validateNonEmptyString(body?.machineId, "machineId", "workspace.resolve"),
    groupPath: validateNonEmptyString(body?.groupPath, "groupPath", "workspace.resolve"),
  };
  if (body.memberId !== undefined) {
    address.memberId = validateNonEmptyString(body.memberId, "memberId", "workspace.resolve");
  }
  if (body.memberName !== undefined) {
    address.memberName = validateNonEmptyString(body.memberName, "memberName", "workspace.resolve");
  }
  if (body.expectedGeneration !== undefined) {
    address.expectedGeneration = validateNonNegativeInt(body.expectedGeneration, "expectedGeneration", "workspace.resolve");
  }
  return address;
}

function readSession(request, context) {
  const sid = parseCookies(request.headers.cookie)[context.policy.sessionCookieName];
  if (!sid) {
    return null;
  }
  const session = context.sessions.get(sid);
  if (!session) {
    return { expired: true };
  }
  if (session.expiresAt <= Date.now()) {
    context.sessions.delete(sid);
    return { expired: true };
  }
  return { sid, ...session };
}

function createSession(context) {
  const sid = randomBytes(24).toString("base64url");
  const csrf = randomBytes(18).toString("base64url");
  const expiresAt = Date.now() + context.sessionTtlMs;
  context.sessions.set(sid, { csrf, expiresAt });
  return { sid, csrf, expiresAt };
}

function sessionCookieValue(sid, context) {
  const maxAge = Math.max(1, Math.floor(context.sessionTtlMs / 1000));
  return `${context.policy.sessionCookieName}=${sid}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`;
}

function authenticate(request, context, options = {}) {
  const decision = DAEMON_V2_AUTH_CHIP.run(context.policy, {
    headers: request.headers,
    v2Token: context.v2Token,
    sessionRecord: readSession(request, context),
    requireCsrf: options.requireCsrf === true,
  });
  if (!decision.ok) {
    throw daemonTypedError(decision.errorCode, "auth", decision.message);
  }
  return decision.kind === "cookie"
    ? { kind: "cookie", sid: decision.sid }
    : { kind: "header" };
}

async function login(request, response, context) {
  if (!context.v2Token) {
    throw daemonTypedError("V2_AUTH_UNCONFIGURED", "auth.login", "V2 credential is not configured.");
  }
  if (!requestOriginAllowed(request.headers)) {
    throw daemonTypedError("ORIGIN_NOT_ALLOWED", "auth.login", "Cross-origin login is not allowed.");
  }
  const body = await readJson(request, context.policy);
  const provided = typeof body.token === "string" && body.token.trim()
    ? body.token.trim()
    : extractV2CredentialHeader(request.headers);
  const decision = DAEMON_V2_AUTH_CHIP.run(context.policy, {
    headers: provided ? { authorization: `Bearer ${provided}` } : {},
    v2Token: context.v2Token,
    sessionRecord: null,
  });
  if (!decision.ok) {
    throw daemonTypedError(decision.errorCode, "auth.login", decision.message);
  }
  const session = createSession(context);
  response.setHeader("set-cookie", sessionCookieValue(session.sid, context));
  sendJson(response, 200, {
    ok: true,
    csrfToken: session.csrf,
    expiresAt: new Date(session.expiresAt).toISOString(),
  });
}

function sessionState(request, response, context) {
  if (!context.v2Token) {
    return sendJson(response, 200, { authenticated: false, configured: false });
  }
  const session = readSession(request, context);
  const authenticated = Boolean(session && !session.expired);
  sendJson(response, 200, {
    authenticated,
    configured: true,
    ...(authenticated ? { csrf: session.csrf } : {}),
  });
}

function logout(request, response, context) {
  const session = readSession(request, context);
  if (session && session.sid) {
    context.sessions.delete(session.sid);
  }
  response.setHeader("set-cookie", `${context.policy.sessionCookieName}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`);
  sendJson(response, 200, { ok: true });
}

async function accountsLogin(request, response, context) {
  authenticate(request, context);
  if (!requestOriginAllowed(request.headers)) {
    throw daemonTypedError("ORIGIN_NOT_ALLOWED", "accounts.login", "Cross-origin login is not allowed.");
  }
  assertDaemonPortRequirement("accounts_auth", context, "accounts.login");
  const body = await readJson(request, context.policy);
  const loginName = validateNonEmptyString(body.loginName, "loginName", "accounts.login");
  const credential = validateNonEmptyString(body.credential, "credential", "accounts.login");
  const result = await runControlOperation(
    "accounts.login",
    () => context.authService.login({ loginName, credential }),
    context.policy,
  );
  return sendJson(response, 200, {
    token: result.token,
    account: {
      accountId: result.authContext.accountId,
      loginName: result.authContext.loginName,
    },
  });
}

async function accountsSession(request, response, context) {
  authenticate(request, context);
  assertDaemonPortRequirement("accounts_auth", context, "accounts.session");
  const authContext = await runControlOperation(
    "accounts.session",
    () => context.authService.verifySession(extractAccountsSessionHeader(request.headers)),
    context.policy,
  );
  return sendJson(response, 200, {
    account: {
      accountId: authContext.accountId,
      loginName: authContext.loginName,
    },
  });
}

async function accountsLogout(request, response, context) {
  authenticate(request, context);
  assertDaemonPortRequirement("accounts_auth", context, "accounts.logout");
  const token = extractAccountsSessionHeader(request.headers);
  const authContext = await runControlOperation(
    "accounts.logout",
    () => context.authService.verifySession(token),
    context.policy,
  );
  await closeAccountMachineLinks(authContext.accountId, context, "accounts.logout");
  await runControlOperation("accounts.logout", () => context.authService.logout(token), context.policy);
  return sendJson(response, 200, { ok: true });
}

async function closeAccountMachineLinks(accountId, context, operationId) {
  const accountLinks = [];
  for (const [key, link] of context.machineLinks) {
    if (machineLinkAccountId(key) === accountId) {
      accountLinks.push({ key, link });
    }
  }
  for (const { key, link } of accountLinks) {
    await withTerminalAdmission(operationId, () => context.connectionManager.closeOwnLink(link));
    context.machineLinks.delete(key);
  }
}

async function streamTerminal(request, response, context, url, callerToken) {
  assertDaemonPortRequirement("terminal_admission", context, "terminal.stream");
  authenticate(request, context);
  if (!callerToken) {
    throw daemonTypedError("MACHINE_ACCOUNT_SESSION_REQUIRED", "terminal.stream", "An accounts session credential is required.");
  }
  let streamResolution = await withTerminalAdmission("terminal.stream", () => context.admission.admit({
    callerToken,
    workspaceId: url.searchParams.get("workspaceId"),
    memberId: url.searchParams.get("memberId"),
    machineId: url.searchParams.get("machineId"),
    groupPath: url.searchParams.get("groupPath"),
    expectedGeneration: parseOptionalInteger(url.searchParams.get("expectedGeneration")),
    target: requireTarget(
      {
        backend: url.searchParams.get("backend"),
        stableId: url.searchParams.get("stableId"),
      },
      "terminal.stream",
    ),
  }));
  const streamSession = streamResolution.session;
  const target = streamSession.stableId;
  streamResolution = {
    ...streamResolution,
    terminal: await withTerminalAdmission("terminal.stream", () => (
      context.admission.requireCurrent(streamResolution, "terminal.stream")
    )),
  };

  let closed = false;
  let subscription = null;
  let started = false;
  let heartbeat = null;
  const pending = [];
  const send = (event, data) => {
    if (closed || response.writableEnded || response.destroyed) return;
    if (!started) {
      pending.push([event, data]);
      return;
    }
    response.write(`event: ${event}\n`);
    response.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  function finish() {
    if (closed) return;
    closed = true;
    if (heartbeat) clearInterval(heartbeat);
    try { subscription?.close(); } catch {}
    if (!response.writableEnded && !response.destroyed) {
      response.end();
    }
  }

  request.on("close", finish);
  response.on("close", finish);

  try {
    const terminal = streamResolution?.terminal || context.terminal;
    subscription = await terminal.subscribe(target, {
      onFrame: (frame, meta) => {
        send("buffer", {
          target: meta.target,
          source: "v1-mux",
          observedAt: meta.observedAt,
          frame,
          ansi: frameToAnsi(frame),
          buffer: frameToText(frame),
        });
      },
      onError: (error) => {
        send("error", {
          error: asTypedError(error, {
            code: "TERMINAL_STREAM_FAILED",
            owningModule: "daemon",
            operationId: "terminal.stream",
            message: "The terminal stream failed.",
          }).toJSON(),
        });
        finish();
      },
    });
    if (!closed && subscription?.ready) {
      await subscription.ready;
    }
  } catch (error) {
    if (closed) {
      context.log({
        event: "terminal.stream.subscriber_closed_before_ready",
        target,
        error: asTypedError(error, {
          code: "TERMINAL_STREAM_FAILED",
          owningModule: "daemon",
          operationId: "terminal.stream",
          message: "The terminal stream failed.",
        }).toJSON(),
      });
      return;
    }
    throw error;
  }

  if (closed) {
    try { subscription.close(); } catch {}
    return;
  }

  response.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  started = true;
  send("ready", {
    target: streamSession ? streamSession.name : target,
    source: "v1-mux",
    observedAt: new Date().toISOString(),
    ...(streamSession ? {
      backend: streamSession.backend,
      stableId: streamSession.stableId,
      memberId: streamResolution.resolution.memberId,
      bindingGeneration: streamResolution.resolution.bindingGeneration,
    } : {}),
  });
  for (const [event, data] of pending.splice(0, pending.length)) {
    send(event, data);
  }

  heartbeat = setInterval(() => {
    if (!closed && !response.writableEnded) {
      response.write(": keepalive\n\n");
    }
  }, context.policy.keepaliveIntervalMs);
}

async function sendTerminalInput(request, response, context, callerToken) {
  assertDaemonPortRequirement("terminal_admission", context, "terminal.input");
  authenticate(request, context);
  if (!callerToken) {
    throw daemonTypedError("MACHINE_ACCOUNT_SESSION_REQUIRED", "terminal.input", "An accounts session credential is required.");
  }
  const body = await readJson(request, context.policy);
  let machineId = body.machineId;
  if (context.connectionManager || context.machineAuthorization) {
    machineId = validateNonEmptyString(body.machineId, "machineId", "terminal.input").trim();
    assertDaemonPortRequirement("machine_link", context, "terminal.input", { accountsToken: callerToken });
    const authorization = await authorizeCallerMachine(machineId, callerToken, context, "terminal.input");
    const link = requireCurrentMachineLink(machineLinkKey(authorization, machineId), machineId, context, "terminal.input");
    const current = await withTerminalAdmission("terminal.input", () => context.connectionManager.observeLink(link));
    if (current.status !== "connected" || current.freshness !== "fresh") {
      throw daemonTypedError(
        "TERMINAL_TARGET_BINDING_UNAVAILABLE",
        "terminal.input",
        "The machine has no connected and fresh UI link in this caller scope.",
        {
          reason: "machine-link-unavailable",
          machineId,
          status: current.status,
          freshness: current.freshness,
        },
      );
    }
  }
  const result = await withTerminalAdmission("terminal.input", () => context.admission.forwardInput({
    callerToken,
    workspaceId: body.workspaceId,
    memberId: body.memberId,
    machineId,
    groupPath: body.groupPath,
    expectedGeneration: body.expectedGeneration,
    target: requireTarget(body.target, "terminal.input"),
    data: body.data,
  }));
  return sendJson(response, 200, {
    accepted: true,
    receipt: result.receipt,
    admission: {
      memberId: result.resolution.memberId,
      bindingGeneration: result.resolution.bindingGeneration,
      backend: result.target.backend,
      stableId: result.target.stableId,
    },
    observation: observation("v1-mux", { target: result.session.name, inputSubmitted: true }),
  });
}

async function readJson(request, policy = DAEMON_HTTP_COLD_POLICY) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > policy.maxBodyBytes) {
      throw daemonTypedError("REQUEST_TOO_LARGE", "request.body", "Request body is too large.", `Body exceeds ${policy.maxBodyBytes} bytes.`);
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch (error) {
    throw daemonTypedError("REQUEST_INVALID_JSON", "request.body", "Request body must be valid JSON.", error.message);
  }
}

function resolveStaticFileTarget(webuiDir, pathname) {
  if (pathname.startsWith("/packages/shared/dist/fsm/")) {
    const relative = pathname.slice("/packages/shared/dist/fsm/".length);
    return { root: sharedFsmDistDir, resolved: path.resolve(sharedFsmDistDir, relative) };
  }
  if (pathname.startsWith("/packages/runtime-contracts/dist/operators/")) {
    const relative = pathname.slice("/packages/runtime-contracts/dist/operators/".length);
    return { root: runtimeContractsOperatorsDistDir, resolved: path.resolve(runtimeContractsOperatorsDistDir, relative) };
  }
  const relative = pathname === "/" ? "features/terminal/index.html" : pathname.replace(/^\/+/u, "");
  const root = path.resolve(webuiDir);
  return { root, resolved: path.resolve(root, relative) };
}

async function serveStatic(response, context, pathname) {
  const { root, resolved } = resolveStaticFileTarget(context.webuiDir, pathname);
  const withinRoot = resolved === root || resolved.startsWith(`${root}${path.sep}`);
  if (!withinRoot) {
    throw daemonTypedError("ROUTE_NOT_FOUND", "static", "Route was not found.", pathname);
  }
  let info;
  try {
    info = await stat(resolved);
  } catch {
    throw daemonTypedError("ROUTE_NOT_FOUND", "static", "Route was not found.", pathname);
  }
  if (!info.isFile()) {
    throw daemonTypedError("ROUTE_NOT_FOUND", "static", "Route was not found.", pathname);
  }
  response.writeHead(200, {
    "content-type": context.policy.contentTypes[path.extname(resolved)] || "application/octet-stream",
    "cache-control": "no-store",
  });
  createReadStream(resolved).pipe(response);
}

function sendJson(response, status, payload) {
  if (response.headersSent) {
    response.end();
    return;
  }
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(payload));
}

export function statusForError(error) {
  return resolveDaemonErrorStatus(error);
}
