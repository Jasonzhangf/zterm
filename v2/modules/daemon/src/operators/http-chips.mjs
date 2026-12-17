import { decideRow, lookupRow } from "../../../../../packages/shared/dist/fsm/table-engine.js";
import { bindTypedChips, chip } from "../../../../../packages/runtime-contracts/dist/operators/chips.js";
import { asTypedError, TypedError } from "../../../errors/src/public/index.mjs";
import { isTypedError as isControlTypedError } from "../../../organization/src/public/typed-error.mjs";
import { DAEMON_HTTP_COLD_POLICY, resolveDaemonErrorStatus } from "../config/ontology.mjs";

export function daemonTypedError(code, operationId, message, cause) {
  return new TypedError({ code, owningModule: "daemon", operationId, cause, message });
}

export function constantTimeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1) diff |= a[index] ^ b[index];
  return diff === 0;
}

export function parseCookies(header) {
  const cookies = {};
  if (typeof header !== "string" || !header) return cookies;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (key) cookies[key] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

export function requestOriginAllowed(headers = {}) {
  const origin = headers.origin;
  if (typeof origin !== "string" || !origin) return true;
  try {
    return new URL(origin).host === headers.host;
  } catch {
    return false;
  }
}

export function extractBearerToken(headers = {}) {
  const bearer = headers.authorization;
  return typeof bearer === "string" && bearer.toLowerCase().startsWith("bearer ") ? bearer.slice(7).trim() : "";
}

export function extractV2CredentialHeader(headers = {}) {
  const bearer = extractBearerToken(headers);
  if (bearer) return bearer;
  const headerToken = headers["x-zterm-v2-token"];
  return typeof headerToken === "string" && headerToken.trim() ? headerToken.trim() : "";
}

export function extractAccountsSessionHeader(headers = {}) {
  const value = headers["x-zterm-accounts-session"];
  return typeof value === "string" ? value.trim() : "";
}

function matchPatternSegments(pathname, segments, pattern) {
  if (!pattern.includes(":")) return pathname === pattern ? {} : null;
  const patternSegments = pattern.split("/").filter(Boolean);
  if (patternSegments.length !== segments.length) return null;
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
      return { method, pathname, isApiPath: pathname.startsWith("/api/"), segments: pathname.split("/").filter(Boolean) };
    }),
    chip("match_route_pattern", "tokenized_http_path", "matched_http_candidate", "Pure", (ctx, tokenized) => {
      let matchedParams = null;
      const row = lookupRow(
        ctx.routeRows,
        (candidate) => {
          if (candidate.matchMode === "method_and_path" && !candidate.methods.includes(tokenized.method)) return false;
          const params = matchPatternSegments(tokenized.pathname, tokenized.segments, candidate.pattern);
          if (!params) return false;
          matchedParams = params;
          return true;
        },
        "ordered",
      );
      return { ...tokenized, row: row ?? null, params: matchedParams ?? {} };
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
      return { matched: false, fallbackOp: fallback.op, httpStatus: fallback.httpStatus, errorCode: fallback.errorCode };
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
      if (!state.v2Token) return { fact: "v2_token_unconfigured", sid: null };
      if (state.providedHeaderToken) {
        return { fact: constantTimeEqual(state.providedHeaderToken, state.v2Token) ? "header_token_valid" : "header_token_invalid", sid: null };
      }
      if (state.sessionRecord?.expired) return { fact: "cookie_session_expired", sid: null };
      if (!state.sessionRecord || !state.sessionRecord.sid) return { fact: "cookie_session_missing", sid: null };
      if (!state.originAllowed) return { fact: "cross_origin_disallowed", sid: state.sessionRecord.sid };
      if (state.requireCsrf && (!state.csrfHeader || !constantTimeEqual(state.csrfHeader, state.sessionRecord.csrf))) {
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
      const hasCode = Boolean(error && typeof error === "object" && typeof error.code === "string");
      const isComposed = Boolean(hasCode && (ctx.composedErrorModules.includes(error.owningModule) || error.name === "AccountsError"));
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
        const cause = error.cause instanceof Error ? error.cause.message : (error.cause ?? null);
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
        payload: asTypedError(error, { code: fallbackCode, owningModule: "daemon", operationId, message: fallbackMessage }).toJSON(),
      };
    }),
    chip("resolve_http_error_projection", "typed_error_payload", "normalized_daemon_error", "Pure", (ctx, state) => {
      const { rawError, operationId, payload } = state;
      const statusCandidate = Number.isInteger(rawError?.status) ? { ...payload, status: rawError.status } : payload;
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
      return { httpStatus, payload, record, explicitStatus: Number.isInteger(rawError?.status) ? rawError.status : null };
    }),
  ],
);

export const DAEMON_PORT_REQUIREMENT_CHIP = bindTypedChips(
  "v2.daemon.http.port_requirement",
  "raw_port_check",
  "port_requirement_decision",
  [
    chip("probe_daemon_ports", "raw_port_check", "probed_daemon_ports", "Pure", (_ctx, input = {}) => {
      const c = input.context || {};
      const extra = input.extra || {};
      const fn = (obj, k) => typeof obj?.[k] === "function";
      return {
        portReq: String(input.portReq || "none"),
        operationId: input.operationId || "request",
        flags: {
          hasAccountsAuth: fn(c.authService, "login") && fn(c.authService, "verifySession") && fn(c.authService, "logout"),
          hasAdmission: Boolean(c.admission),
          hasAccountsToken: Boolean(extra.accountsToken),
          hasMachineService: fn(c.machineService, "listAuthorizedMachines"),
          hasConnectionManager: fn(c.connectionManager, "connect") && fn(c.connectionManager, "observeLink") && fn(c.connectionManager, "listSessions") && fn(c.connectionManager, "closeOwnLink"),
          hasMachineAuthorization: fn(c.machineAuthorization, "authorizeCallerMachine") && fn(c.machineAuthorization, "authorizeMachine"),
          hasWorkTracking: Boolean(c.goals && c.tickets && c.board),
          hasOrgList: fn(c.organization, "listWorkspaces"),
          hasOrgCreateGroup: fn(c.organization, "createGroup"),
          hasOrgCreateMember: fn(c.organization, "addMember"),
          hasRoutingResolve: fn(c.routing, "resolve"),
          hasOrgTree: fn(c.organization, "queryTree"),
          hasMembersControl: fn(c.members, "queryRuntime") && fn(c.members, "queryBindingState"),
          hasHostProbe: fn(c.members, "hasHostProbe") && Boolean(c.members.hasHostProbe()),
        },
      };
    }),
    chip("evaluate_port_rule", "probed_daemon_ports", "evaluated_port_rule", "Pure", (ctx, probed) => {
      const row = lookupRow(ctx.portRequirementRows, (r) => r.fact === probed.portReq);
      const failed = (row?.checks || []).find((check) => !probed.flags[check.flag]) || null;
      return { portReq: probed.portReq, operationId: probed.operationId, failed };
    }),
    chip("materialize_port_verdict", "evaluated_port_rule", "port_requirement_decision", "Pure", (_ctx, evaluated) => (
      evaluated.failed
        ? {
            ok: false,
            portReq: evaluated.portReq,
            operationId: evaluated.operationId,
            errorCode: evaluated.failed.errorCode,
            message: evaluated.failed.message,
            cause: evaluated.failed.cause,
          }
        : { ok: true, portReq: evaluated.portReq, operationId: evaluated.operationId }
    )),
  ],
);

export const toHttpTypedError = (error, operationId, policy = DAEMON_HTTP_COLD_POLICY) =>
  DAEMON_ERROR_NORMALIZER_CHIP.run(policy, { error, operationId }).payload;

export const toControlErrorRecord = (error, operationId, policy = DAEMON_HTTP_COLD_POLICY) =>
  DAEMON_ERROR_NORMALIZER_CHIP.run(policy, { error, operationId }).record;

export function toControlTypedError(error, operationId, policy = DAEMON_HTTP_COLD_POLICY) {
  const { payload, explicitStatus } = DAEMON_ERROR_NORMALIZER_CHIP.run(policy, { error, operationId });
  const typed = daemonTypedError(payload.code, payload.operationId ?? operationId, payload.message, payload.cause);
  Object.assign(typed, {
    owningModule: payload.owningModule,
    retryDisposition: payload.retryDisposition,
    details: payload.details,
    operationRef: payload.operationRef,
    providerStatus: payload.providerStatus,
    toJSON: () => Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined)),
  });
  if (explicitStatus !== null) typed.status = explicitStatus;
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
        cause: { message: error.message || error.code, machineId: error.machineId ?? null, channelId: error.channelId ?? null, cause: error.cause ?? null },
        message: error.message || error.code,
      });
    }
    if (error && error.name === "TypedError" && typeof error.code === "string") {
      throw new TypedError({
        code: error.code,
        owningModule: typeof error.owningModule === "string" && error.owningModule.length > 0 ? error.owningModule : "daemon",
        operationId: error.operationId || operationId,
        cause: error.cause ?? error.details ?? null,
        message: error.message || error.code,
      });
    }
    throw error;
  }
}

export function assertDaemonPortRequirement(portReq, context, operationId, extra = {}, policy = context?.policy || DAEMON_HTTP_COLD_POLICY) {
  const verdict = DAEMON_PORT_REQUIREMENT_CHIP.run(policy, { portReq, context, operationId, extra });
  if (!verdict.ok) {
    throw daemonTypedError(verdict.errorCode, verdict.operationId, verdict.message, verdict.cause);
  }
}
