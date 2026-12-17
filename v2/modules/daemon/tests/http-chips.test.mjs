import assert from "node:assert/strict";
import test from "node:test";

import { DAEMON_HTTP_COLD_POLICY } from "../src/config/ontology.mjs";
import {
  DAEMON_ERROR_NORMALIZER_CHIP,
  DAEMON_HTTP_ROUTE_CHIP,
  DAEMON_PORT_REQUIREMENT_CHIP,
  DAEMON_V2_AUTH_CHIP,
} from "../src/operators/http-chips.mjs";

test("DAEMON_HTTP_ROUTE_CHIP compiles 3-step typed circuit and swaps route decisions via Cold Slot", () => {
  const inspected = DAEMON_HTTP_ROUTE_CHIP.inspect();
  assert.equal(inspected.graph.id, "v2.daemon.http.route_dispatch");
  assert.deepEqual(inspected.graph.nodes, [
    "tokenize_http_path",
    "match_route_pattern",
    "classify_route_resolution",
  ]);

  const matched = DAEMON_HTTP_ROUTE_CHIP.run(DAEMON_HTTP_COLD_POLICY, {
    method: "POST",
    pathname: "/api/workspaces/ws-alpha/tickets/bind-1/reports",
  });
  assert.equal(matched.matched, true);
  assert.equal(matched.kind, "work-ticket-report");
  assert.equal(matched.family, "work");
  assert.deepEqual(matched.params, { workspaceId: "ws-alpha", bindingId: "bind-1" });
  assert.equal(matched.methodAllowed, true);

  const swappedPolicy = Object.freeze({
    ...DAEMON_HTTP_COLD_POLICY,
    routeRows: Object.freeze([DAEMON_HTTP_COLD_POLICY.routeRows[0]]),
    fallbackRows: Object.freeze(
      DAEMON_HTTP_COLD_POLICY.fallbackRows.map((row) =>
        row.fact === "api_get_or_post"
          ? { ...row, op: "reject_route_not_found", httpStatus: 404, errorCode: "ROUTE_NOT_FOUND" }
          : row,
      ),
    ),
  });
  const flipped = DAEMON_HTTP_ROUTE_CHIP.run(swappedPolicy, {
    method: "POST",
    pathname: "/api/workspaces/ws-alpha/tickets/bind-1/reports",
  });
  assert.equal(flipped.matched, false);
  assert.equal(flipped.httpStatus, 404);
  assert.equal(flipped.errorCode, "ROUTE_NOT_FOUND");
});

test("DAEMON_V2_AUTH_CHIP enforces bearer, cookie, origin, and CSRF rules and flips on Cold Slot swap", () => {
  const inspected = DAEMON_V2_AUTH_CHIP.inspect();
  assert.equal(inspected.execution.length, 3);

  const loopbackHost = "127.0.0.1:4100";
  const reqInput = {
    headers: {
      cookie: "zterm_v2_session=sid-1; custom_session=sid-2",
      origin: ["http", "://", loopbackHost].join(""),
      host: loopbackHost,
      "x-zterm-csrf": "csrf-ok",
    },
    v2Token: "secret-token",
    sessionRecord: { sid: "sid-1", csrf: "csrf-ok", expired: false },
    requireCsrf: true,
  };

  const ok = DAEMON_V2_AUTH_CHIP.run(DAEMON_HTTP_COLD_POLICY, reqInput);
  assert.equal(ok.ok, true);
  assert.equal(ok.kind, "cookie");
  assert.equal(ok.sid, "sid-1");

  const headerOnlyPolicy = Object.freeze({
    ...DAEMON_HTTP_COLD_POLICY,
    authRows: Object.freeze(
      DAEMON_HTTP_COLD_POLICY.authRows.map((row) =>
        row.fact === "cookie_session_valid"
          ? { ...row, ok: false, kind: null, errorCode: "V2_CREDENTIAL_REQUIRED", message: "Bearer token required." }
          : row,
      ),
    ),
  });
  const denied = DAEMON_V2_AUTH_CHIP.run(headerOnlyPolicy, reqInput);
  assert.equal(denied.ok, false);
  assert.equal(denied.errorCode, "V2_CREDENTIAL_REQUIRED");
});

test("DAEMON_ERROR_NORMALIZER_CHIP normalizes composed errors and flips HTTP status via Cold Slot", () => {
  const err = Object.assign(new Error("Ticket scope denied"), {
    code: "TICKET_SCOPE_FORBIDDEN",
    owningModule: "tickets",
    retryDisposition: "terminal",
  });
  const resDefault = DAEMON_ERROR_NORMALIZER_CHIP.run(DAEMON_HTTP_COLD_POLICY, {
    error: err,
    operationId: "work-tickets",
  });
  assert.equal(resDefault.httpStatus, 403);
  assert.equal(resDefault.payload.code, "TICKET_SCOPE_FORBIDDEN");
  assert.equal(resDefault.payload.owningModule, "tickets");

  const stealthPolicy = Object.freeze({
    ...DAEMON_HTTP_COLD_POLICY,
    errorStatusRows: Object.freeze(
      DAEMON_HTTP_COLD_POLICY.errorStatusRows.map((row) =>
        row.fact === "forbidden_code" ? { ...row, httpStatus: 404 } : row,
      ),
    ),
  });
  const resStealth = DAEMON_ERROR_NORMALIZER_CHIP.run(stealthPolicy, {
    error: err,
    operationId: "work-tickets",
  });
  assert.equal(resStealth.httpStatus, 404);
});

test("DAEMON_PORT_REQUIREMENT_CHIP enforces ordered port predicates and flips via Cold Slot swap", () => {
  const inspected = DAEMON_PORT_REQUIREMENT_CHIP.inspect();
  assert.equal(inspected.graph.id, "v2.daemon.http.port_requirement");
  assert.deepEqual(inspected.graph.nodes, [
    "probe_daemon_ports",
    "evaluate_port_rule",
    "materialize_port_verdict",
  ]);

  const partialContext = {
    organization: { queryTree: () => ({}) },
    members: { queryRuntime: () => ({}), queryBindingState: () => ({}), hasHostProbe: () => false },
  };
  const treeOk = DAEMON_PORT_REQUIREMENT_CHIP.run(DAEMON_HTTP_COLD_POLICY, {
    portReq: "control_tree",
    context: partialContext,
    operationId: "workspace.tree",
  });
  assert.equal(treeOk.ok, true);

  const probeFail = DAEMON_PORT_REQUIREMENT_CHIP.run(DAEMON_HTTP_COLD_POLICY, {
    portReq: "control_host_probe",
    context: partialContext,
    operationId: "workspace.member-binding",
  });
  assert.equal(probeFail.ok, false);
  assert.equal(probeFail.errorCode, "CONTROL_HOST_PROBE_UNCONFIGURED");

  const relaxedPolicy = Object.freeze({
    ...DAEMON_HTTP_COLD_POLICY,
    portRequirementRows: Object.freeze(
      DAEMON_HTTP_COLD_POLICY.portRequirementRows.map((row) =>
        row.fact === "control_host_probe"
          ? { ...row, checks: row.checks.filter((c) => c.flag !== "hasHostProbe") }
          : row,
      ),
    ),
  });
  const relaxedOk = DAEMON_PORT_REQUIREMENT_CHIP.run(relaxedPolicy, {
    portReq: "control_host_probe",
    context: partialContext,
    operationId: "workspace.member-binding",
  });
  assert.equal(relaxedOk.ok, true);
});
