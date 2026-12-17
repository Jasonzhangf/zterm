import { decideRow, lookupRow } from "../../../../../packages/shared/dist/fsm/table-engine.js";
import { bindTypedChips, chip } from "../../../../../packages/runtime-contracts/dist/operators/chips.js";
import { asTypedError, TypedError } from "../../../errors/src/public/index.mjs";
import { isTypedError as isControlTypedError } from "../../../organization/src/public/typed-error.mjs";
import { DAEMON_HTTP_COLD_POLICY, resolveDaemonErrorStatus } from "../config/ontology.mjs";

export function daemonTypedError(code, operationId, message, cause) {
  return new TypedError({
    code,
    owningModule: "daemon",
    operationId,
    cause,
    message,
  });
}

export function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) {
    diff |= a[index] ^ b[index];
  }
  return diff === 0;
}

export function parseCookies(header) {
  const cookies = {};
  if (typeof header !== "string" || !header) {
    return cookies;
  }
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) {
      continue;
    }
    const key = part.slice(0, index).trim();
    if (key) {
      cookies[key] = decodeURIComponent(part.slice(index + 1).trim());
    }
  }
  return cookies;
}

export function requestOriginAllowed(headers = {}) {
  const origin = headers.origin;
  if (typeof origin !== "string" || !origin) {
    return true;
  }
  try {
    return new URL(origin).host === headers.host;
  } catch {
    return false;
  }
}

export function extractBearerToken(headers = {}) {
  const bearer = headers.authorization;
  if (typeof bearer === "string" && bearer.toLowerCase().startsWith("bearer ")) {
    return bearer.slice(7).trim();
  }
  return "";
}

export function extractV2CredentialHeader(headers = {}) {
  const bearer = extractBearerToken(headers);
  if (bearer) {
    return bearer;
  }
  const headerToken = headers["x-zterm-v2-token"];
  return typeof headerToken === "string" && headerToken.trim() ? headerToken.trim() : "";
}

export function extractAccountsSessionHeader(headers = {}) {
  const value = headers["x-zterm-accounts-session"];
  return typeof value === "string" ? value.trim() : "";
}

function matchPatternSegments(pathname, segments, pattern) {
  if (!pattern.includes(":")) {
    return pathname === pattern ? {} : null;
  }
  if (pathname.endsWith("/")) {
    // Preserve exact prefix + filter(Boolean) semantics for parameterized paths
  }
  const patternSegments = pattern.split("/").filter(Boolean);
  if (patternSegments.length !== segments.length) {
    return null;
  }
  const params = {};
  for (let index = 0; index < patternSegments.length; index += 1) {
    const expected = patternSegments[index];
    const actual = segments[index];
    if (expected.startsWith(":")) {
      if (!actual) return null;
      params[expected.slice(1)] = decodeURIComponent(actual);
    } else if (expected !== actual) {
      return null;
    }
  }
  return params;
}

export const DAEMON_HTTP_ROUTE_CHIP = bindTypedChips(
  "v2.daemon.http.route_dispatch",
  "raw_http_request",
  "resolved_http_route",
  [
    chip("tokenize_http_path", "raw_http_request", "tokenized_http_path", "Pure", (_ctx, input) => {
      const method = String(input.method || "GET").toUpperCase();
      const pathname = String(input.pathname || "/");
      return {
        method,
        pathname,
        isApiPath: pathname.startsWith("/api/"),
        segments: pathname.split("/").filter(Boolean),
      };
    }),
    chip("match_route_pattern", "tokenized_http_path", "matched_http_candidate", "Pure", (ctx, tokenized) => {
      let matchedParams = null;
      const row = lookupRow(
        ctx.routeRows,
        (candidate) => {
          if (candidate.matchMode === "method_and_path" && !candidate.methods.includes(tokenized.method)) {
            return false;
          }
          const params = matchPatternSegments(tokenized.pathname, tokenized.segments, candidate.pattern);
          if (!params) {
            return false;
          }
          matchedParams = params;
          return true;
        },
        "ordered",
      );
      return {
        ...tokenized,
        row: row ?? null,
        params: matchedParams ?? {},
      };
    }),
    chip("classify_route_resolution", "matched_http_candidate", "resolved_http_route", "Pure", (ctx, candidate) => {
      if (candidate.row) {
        return {
          matched: true,
          kind: candidate.row.fact,
          op: candidate.row.op,
          family: candidate.row.family,
          operationId: candidate.row.operationId,
          portReq: candidate.row.portReq,
          methodAllowed: candidate.row.methods.includes(candidate.method),
          params: candidate.params,
        };
      }
      const fallbackFact = !candidate.isApiPath && candidate.method === "GET"
        ? "static_get"
        : (candidate.isApiPath && (candidate.method === "GET" || candidate.method === "POST"))
          ? "api_get_or_post"
          : "unmatched_route";
      const fallback = decideRow(ctx.fallbackRows, (row) => row.fact === fallbackFact);
      return {
        matched: false,
        fallbackOp: fallback.op,
        httpStatus: fallback.httpStatus,
        errorCode: fallback.errorCode,
      };
    }),
  ],
);

export const DAEMON_V2_AUTH_CHIP = bindTypedChips(
  "v2.daemon.http.v2_auth",
  "raw_auth_request",
  "v2_auth_decision",
  [
    chip("extract_request_credentials", "raw_auth_request", "extracted_credentials", "Pure", (ctx, input) => {
      const headers = input.headers || {};
      const cookies = parseCookies(headers.cookie);
      return {
        v2Token: typeof input.v2Token === "string" ? input.v2Token : "",
        providedHeaderToken: extractV2CredentialHeader(headers),
        cookieSid: cookies[ctx.sessionCookieName] || "",
        csrfHeader: typeof headers["x-zterm-csrf"] === "string" ? headers["x-zterm-csrf"] : "",
        originAllowed: requestOriginAllowed(headers),
        requireCsrf: input.requireCsrf === true,
        sessionRecord: input.sessionRecord ?? null,
      };
    }),
    chip("inspect_cookie_session", "extracted_credentials", "evaluated_auth_facts", "Pure", (_ctx, state) => {
      if (!state.v2Token) {
        return { fact: "v2_token_unconfigured", sid: null };
      }
      if (state.providedHeaderToken) {
        return {
          fact: constantTimeEqual(state.providedHeaderToken, state.v2Token)
            ? "header_token_valid"
            : "header_token_invalid",
          sid: null,
        };
      }
      if (state.sessionRecord?.expired) {
        return { fact: "cookie_session_expired", sid: null };
      }
      if (!state.sessionRecord || !state.sessionRecord.sid) {
        return { fact: "cookie_session_missing", sid: null };
      }
      if (!state.originAllowed) {
        return { fact: "cross_origin_disallowed", sid: state.sessionRecord.sid };
      }
      if (
        state.requireCsrf
        && (!state.csrfHeader || !constantTimeEqual(state.csrfHeader, state.sessionRecord.csrf))
      ) {
        return { fact: "csrf_invalid", sid: state.sessionRecord.sid };
      }
      return { fact: "cookie_session_valid", sid: state.sessionRecord.sid };
    }),
    chip("decide_v2_auth", "evaluated_auth_facts", "v2_auth_decision", "Pure", (ctx, evaluated) => {
      const row = decideRow(ctx.authRows, (candidate) => candidate.fact === evaluated.fact);
      return {
        ok: row.ok,
        fact: row.fact,
        kind: row.kind ?? null,
        sid: row.ok && row.kind === "cookie" ? evaluated.sid : undefined,
        errorCode: row.errorCode,
        message: row.message,
      };
    }),
  ],
);

export const DAEMON_ERROR_NORMALIZER_CHIP = bindTypedChips(
  "v2.daemon.http.error_normalizer",
  "raw_daemon_error",
  "normalized_daemon_error",
  [
    chip("classify_error_envelope", "raw_daemon_error", "classified_error_envelope", "Pure", (ctx, input) => {
      const error = input.error;
      const isObject = Boolean(error && typeof error === "object");
      const hasCode = Boolean(isObject && typeof error.code === "string");
      const isComposed = Boolean(
        hasCode
        && (
          ctx.composedErrorModules.includes(error.owningModule)
          || error.name === "AccountsError"
        ),
      );
      return {
        error,
        operationId: input.operationId || "request",
        fallbackCode: input.fallbackCode || "DAEMON_CONTROL_FAILED",
        fallbackMessage: input.fallbackMessage || "The daemon control-plane request failed.",
        isKnownTyped: Boolean(isControlTypedError(error) || isComposed),
      };
    }),
    chip("extract_typed_error_payload", "classified_error_envelope", "typed_error_payload", "Pure", (_ctx, state) => {
      const { error, operationId, fallbackCode, fallbackMessage, isKnownTyped } = state;
      if (isKnownTyped) {
        const cause = error.cause instanceof Error
          ? error.cause.message
          : (error.cause ?? null);
        return {
          rawError: error,
          operationId,
          payload: {
            code: error.code,
            owningModule: error.owningModule ?? (error.name === "AccountsError" ? "accounts" : undefined),
            operationId: error.operationId ?? operationId,
            cause,
            message: error.message,
            retryDisposition: error.retryDisposition,
            details: error.details,
            operationRef: error.operationRef,
            providerStatus: error.providerStatus,
            freshness: error.freshness,
            observationStartedAt: error.observationStartedAt,
            observationEndedAt: error.observationEndedAt,
          },
        };
      }
      return {
        rawError: error,
        operationId,
        payload: asTypedError(error, {
          code: fallbackCode,
          owningModule: "daemon",
          operationId,
          message: fallbackMessage,
        }).toJSON(),
      };
    }),
    chip("resolve_http_error_projection", "typed_error_payload", "normalized_daemon_error", "Pure", (ctx, state) => {
      const { rawError, operationId, payload } = state;
      const statusCandidate = Number.isInteger(rawError?.status)
        ? { ...payload, status: rawError.status }
        : payload;
      const httpStatus = resolveDaemonErrorStatus(statusCandidate, ctx.errorStatusRows);
      const record = {
        code: payload.code,
        owningModule: payload.owningModule,
        operationId: payload.operationId ?? operationId,
        cause: payload.cause ?? null,
        message: payload.message,
        retryDisposition: payload.retryDisposition ?? rawError?.retryDisposition ?? "terminal",
        details: payload.details ?? null,
      };
      return {
        httpStatus,
        payload,
        record,
        explicitStatus: Number.isInteger(rawError?.status) ? rawError.status : null,
      };
    }),
  ],
);

export function toHttpTypedError(error, operationId, policy = DAEMON_HTTP_COLD_POLICY) {
  return DAEMON_ERROR_NORMALIZER_CHIP.run(policy, { error, operationId }).payload;
}

export function toControlErrorRecord(error, operationId, policy = DAEMON_HTTP_COLD_POLICY) {
  return DAEMON_ERROR_NORMALIZER_CHIP.run(policy, { error, operationId }).record;
}

export function toControlTypedError(error, operationId, policy = DAEMON_HTTP_COLD_POLICY) {
  const normalized = DAEMON_ERROR_NORMALIZER_CHIP.run(policy, { error, operationId });
  const { payload, explicitStatus } = normalized;
  const typed = daemonTypedError(payload.code, payload.operationId ?? operationId, payload.message, payload.cause);
  typed.owningModule = payload.owningModule;
  typed.retryDisposition = payload.retryDisposition;
  typed.details = payload.details;
  typed.operationRef = payload.operationRef;
  typed.providerStatus = payload.providerStatus;
  typed.toJSON = () => Object.fromEntries(
    Object.entries(payload).filter(([, value]) => value !== undefined),
  );
  if (explicitStatus !== null) {
    typed.status = explicitStatus;
  }
  return typed;
}

export async function runControlOperation(operationId, action, policy = DAEMON_HTTP_COLD_POLICY) {
  try {
    return await action();
  } catch (error) {
    throw toControlTypedError(error, operationId, policy);
  }
}

export async function withTerminalAdmission(operationId, action) {
  try {
    return await action();
  } catch (error) {
    if (error && error.name === "ConnectionError" && typeof error.code === "string") {
      throw new TypedError({
        code: error.code,
        owningModule: "connections",
        operationId,
        cause: {
          message: error.message || error.code,
          machineId: error.machineId ?? null,
          channelId: error.channelId ?? null,
          cause: error.cause ?? null,
        },
        message: error.message || error.code,
      });
    }
    if (error && error.name === "TypedError" && typeof error.code === "string") {
      throw new TypedError({
        code: error.code,
        owningModule: typeof error.owningModule === "string" && error.owningModule.length > 0
          ? error.owningModule
          : "daemon",
        operationId: error.operationId || operationId,
        cause: error.cause ?? error.details ?? null,
        message: error.message || error.code,
      });
    }
    throw error;
  }
}

export function assertDaemonPortRequirement(portReq, context, operationId, extra = {}) {
  switch (portReq) {
    case "none":
      return;
    case "accounts_auth":
      if (
        !context.authService
        || typeof context.authService.login !== "function"
        || typeof context.authService.verifySession !== "function"
        || typeof context.authService.logout !== "function"
      ) {
        throw daemonTypedError("ACCOUNTS_SERVICE_UNCONFIGURED", operationId, "The accounts session service is not configured.");
      }
      return;
    case "terminal_admission":
      if (!context.admission) {
        throw daemonTypedError(
          "TERMINAL_ADMISSION_REQUIRED",
          operationId,
          "Terminal admission is not configured; the token-only legacy path is disabled.",
          { reason: "admission-missing" },
        );
      }
      return;
    case "machine_list":
      if (!extra.accountsToken) {
        throw daemonTypedError("MACHINE_ACCOUNT_SESSION_REQUIRED", operationId, "An accounts session credential is required.");
      }
      if (!context.machineService || typeof context.machineService.listAuthorizedMachines !== "function") {
        throw daemonTypedError("MACHINE_SERVICE_UNCONFIGURED", operationId, "The accounts machine directory port is not configured.");
      }
      return;
    case "machine_link":
      if (
        !context.connectionManager
        || typeof context.connectionManager.connect !== "function"
        || typeof context.connectionManager.observeLink !== "function"
        || typeof context.connectionManager.listSessions !== "function"
        || typeof context.connectionManager.closeOwnLink !== "function"
      ) {
        throw daemonTypedError("MACHINE_CONNECTIONS_UNCONFIGURED", operationId, "The connections manager is not configured.");
      }
      if (!extra.accountsToken) {
        throw daemonTypedError("MACHINE_ACCOUNT_SESSION_REQUIRED", operationId, "An accounts session credential is required.");
      }
      if (
        !context.machineAuthorization
        || typeof context.machineAuthorization.authorizeCallerMachine !== "function"
        || typeof context.machineAuthorization.authorizeMachine !== "function"
      ) {
        throw daemonTypedError("MACHINE_AUTHORIZATION_UNCONFIGURED", operationId, "The accounts machine authorization port is not configured.");
      }
      return;
    case "work_tracking":
      if (!context.goals || !context.tickets || !context.board) {
        throw daemonTypedError("WORK_TRACKING_UNCONFIGURED", operationId, "Goals, tickets, and board are not configured.");
      }
      return;
    case "org_list":
      if (!context.organization || typeof context.organization.listWorkspaces !== "function") {
        throw daemonTypedError("CONTROL_ORGANIZATION_UNCONFIGURED", operationId, "The organization listWorkspaces port is not configured.");
      }
      return;
    case "org_create_group":
      if (!context.organization || typeof context.organization.createGroup !== "function") {
        throw daemonTypedError("CONTROL_ORGANIZATION_UNCONFIGURED", operationId, "The organization createGroup port is not configured.");
      }
      return;
    case "org_create_member":
      if (!context.organization || typeof context.organization.addMember !== "function") {
        throw daemonTypedError("CONTROL_ORGANIZATION_UNCONFIGURED", operationId, "The organization addMember port is not configured.");
      }
      return;
    case "routing_resolve":
      if (!context.routing || typeof context.routing.resolve !== "function") {
        throw daemonTypedError("CONTROL_ROUTING_UNCONFIGURED", operationId, "The routing port is not configured.");
      }
      return;
    case "control_tree":
    case "control_host_probe":
      if (!context.organization || typeof context.organization.queryTree !== "function") {
        throw daemonTypedError("CONTROL_ORGANIZATION_UNCONFIGURED", operationId, "The organization tree port is not configured.");
      }
      if (
        !context.members
        || typeof context.members.queryRuntime !== "function"
        || typeof context.members.queryBindingState !== "function"
      ) {
        throw daemonTypedError("CONTROL_MEMBERS_UNCONFIGURED", operationId, "The members runtime/binding port is not configured.");
      }
      if (
        portReq === "control_host_probe"
        && (typeof context.members.hasHostProbe !== "function" || !context.members.hasHostProbe())
      ) {
        throw daemonTypedError("CONTROL_HOST_PROBE_UNCONFIGURED", operationId, "The members host probe is not configured.");
      }
      return;
    default:
      return;
  }
}
