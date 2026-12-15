import { checkV2RelationCount, resolveAdmissionErrorTranslation } from "../config/ontology.mjs";
import { bindFixedChips, ChipEffect, createChip, registerCompiledChain } from "./dagpipe-runtime.mjs";

const MODULE = "daemon";

function admissionError(code, operationId, message, cause, owningModule = MODULE) {
  const error = new Error(message);
  error.name = "TypedError";
  error.code = code;
  error.owningModule = owningModule;
  error.operationId = operationId;
  error.cause = cause;
  return error;
}

function fail(code, operationId, message, cause) {
  throw admissionError(code, operationId, message, cause);
}

function requireText(value, field, operationId) {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    fail("VALIDATION", operationId, `${field} must be a non-empty string.`, { field });
  }
  return text;
}

function requireGeneration(value, operationId) {
  if (!Number.isInteger(value) || value < 0) {
    fail("VALIDATION", operationId, "expectedGeneration must be a non-negative integer.", {
      expectedGeneration: value ?? null,
    });
  }
  return value;
}

export function requireTarget(target, operationId) {
  const backend = target && typeof target === "object" && !Array.isArray(target) ? target.backend : undefined;
  const stableId = target && typeof target === "object" && !Array.isArray(target) ? target.stableId : undefined;
  const backendText = typeof backend === "string" ? backend.trim() : "";
  const stableIdText = typeof stableId === "string" ? stableId.trim() : "";
  if (!backendText || !stableIdText) {
    fail(
      "TERMINAL_TARGET_IDENTITY_REQUIRED",
      operationId,
      "Terminal target identity requires backend and stableId.",
      { backend: backendText || null, stableId: stableIdText || null },
    );
  }
  return { backend: backendText, stableId: stableIdText };
}

function normalizeBindingTarget(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const backend = typeof value.backend === "string" ? value.backend.trim() : "";
  const stableId = typeof value.stableId === "string" ? value.stableId.trim() : "";
  if (!backend || !stableId) {
    return null;
  }
  return { backend, stableId };
}

export function translateAdmissionError(error, operationId) {
  const code = error && typeof error.code === "string" ? error.code : "";
  const cause = {
    sourceCode: code || null,
    sourceModule: error && typeof error.owningModule === "string" ? error.owningModule : null,
    details: error && error.details ? error.details : null,
    message: error && error.message ? error.message : null,
  };
  const decision = resolveAdmissionErrorTranslation(error);
  switch (decision.op) {
    case "map_member_not_found":
      return admissionError(
        "MEMBER_NOT_FOUND",
        operationId,
        "The target member was not found at the authorized workspace address.",
        cause,
      );
    case "preserve_typed_record": {
      const record = error.toRecord();
      return admissionError(
        code,
        record.operationId || operationId,
        error.message || code,
        cause,
        typeof error.owningModule === "string" ? error.owningModule : MODULE,
      );
    }
    case "preserve_pass_through":
      return admissionError(
        code,
        operationId,
        error.message || code,
        cause,
        error && typeof error.owningModule === "string" ? error.owningModule : MODULE,
      );
    case "preserve_accounts_error":
      return admissionError(code, operationId, error.message || code, cause, "accounts");
    default:
      return error;
  }
}

const ADMIT_PIPELINE = registerCompiledChain(
  bindFixedChips("v2.daemon.terminal.admit", "request", "admitted", [
    createChip("authenticate_caller", "request", "authenticated", ChipEffect.READ, async (ctx, req) => {
      await ctx.authenticate(req.callerToken, req.operationId);
      return { state: req };
    }),
    createChip("validate_admission_fields", "authenticated", "validated", ChipEffect.PURE, async (_ctx, req) => {
      const resolvedWorkspaceId = requireText(req.workspaceId, "workspaceId", req.operationId);
      const resolvedMemberId = requireText(req.memberId, "memberId", req.operationId);
      const resolvedMachineId = requireText(req.machineId, "machineId", req.operationId);
      const resolvedGroupPath = requireText(req.groupPath, "groupPath", req.operationId);
      const generation = requireGeneration(req.expectedGeneration, req.operationId);
      const exactTarget = requireTarget(req.target, req.operationId);
      return {
        state: {
          ...req,
          resolvedWorkspaceId,
          resolvedMemberId,
          resolvedMachineId,
          resolvedGroupPath,
          generation,
          exactTarget,
        },
      };
    }),
    createChip("resolve_workspace_member", "validated", "member_resolved", ChipEffect.READ, async (ctx, state) => {
      let resolution;
      try {
        resolution = await ctx.routing.resolve({
          token: state.callerToken,
          workspaceId: state.resolvedWorkspaceId,
          address: {
            machineId: state.resolvedMachineId,
            groupPath: state.resolvedGroupPath,
            memberId: state.resolvedMemberId,
          },
        });
      } catch (error) {
        throw translateAdmissionError(error, state.operationId);
      }
      return { state: { ...state, resolution } };
    }),
    createChip("verify_binding_generation", "member_resolved", "binding_verified", ChipEffect.READ, async (ctx, state) => {
      let currentBinding;
      try {
        currentBinding = await ctx.members.getRuntimeBinding(state.resolution.memberId);
      } catch (error) {
        throw translateAdmissionError(error, state.operationId);
      }
      if (!currentBinding) {
        fail("MEMBER_BINDING_NOT_FOUND", state.operationId, "The member has no current runtime binding.", {
          memberId: state.resolution.memberId,
        });
      }
      checkV2RelationCount("Peer", "owns", "MemberBinding", 1);
      if (currentBinding.machineId !== state.resolution.machineId) {
        fail("MEMBER_BINDING_INVALID", state.operationId, "The member binding does not match the resolved runtime.", {
          memberId: state.resolution.memberId,
          resolvedMachineId: state.resolution.machineId,
          bindingMachineId: currentBinding.machineId ?? null,
        });
      }
      if (currentBinding.bindingGeneration !== state.generation) {
        fail(
          "BINDING_GENERATION_STALE",
          state.operationId,
          `binding generation ${currentBinding.bindingGeneration} != expected ${state.generation}`,
          {
            memberId: state.resolution.memberId,
            expectedGeneration: state.generation,
            currentGeneration: currentBinding.bindingGeneration,
          },
        );
      }
      if (typeof ctx.bindingResolver !== "function") {
        fail(
          "TERMINAL_TARGET_BINDING_UNAVAILABLE",
          state.operationId,
          "The member runtime binding does not expose a public native terminal target resolver.",
          {
            reason: "resolver-missing",
            memberId: state.resolution.memberId,
            bindingSessionId: currentBinding.sessionId ?? null,
            bindingAnchor: currentBinding.anchor ?? null,
            requested: state.exactTarget,
            publicContractGap: "members.getRuntimeBinding exposes sessionId and anchor, but no public port maps that binding to terminal backend/stableId.",
          },
        );
      }
      const resolution = Object.freeze({
        ...state.resolution,
        bindingGeneration: currentBinding.bindingGeneration,
        sessionId: currentBinding.sessionId,
        anchor: currentBinding.anchor,
      });
      return { state: { ...state, currentBinding, resolution } };
    }),
    createChip("acquire_machine_terminal", "binding_verified", "machine_acquired", ChipEffect.EXTERNAL, async (ctx, state) => {
      const scopedTerminal = await ctx.requireMachineTerminal({
        machineId: state.resolution.machineId,
        memberId: state.resolution.memberId,
        bindingGeneration: state.resolution.bindingGeneration,
        accountsToken: state.callerToken,
        operationId: state.operationId,
      });
      return { state: { ...state, scopedTerminal } };
    }),
    createChip("verify_catalog_target", "machine_acquired", "admitted", ChipEffect.READ, async (ctx, state) => {
      let sessions;
      try {
        sessions = await state.scopedTerminal.listSessions();
      } catch (error) {
        throw translateAdmissionError(error, state.operationId);
      }
      let boundTarget;
      try {
        boundTarget = normalizeBindingTarget(await ctx.bindingResolver({
          binding: state.currentBinding,
          catalog: sessions,
        }));
      } catch (error) {
        fail(
          "TERMINAL_TARGET_BINDING_UNAVAILABLE",
          state.operationId,
          "The public binding-to-terminal resolver failed.",
          {
            reason: "resolver-failed",
            memberId: state.resolution.memberId,
            bindingSessionId: state.currentBinding.sessionId ?? null,
            bindingAnchor: state.currentBinding.anchor ?? null,
            requested: state.exactTarget,
            cause: error && error.message ? error.message : null,
          },
        );
      }
      if (!boundTarget) {
        fail(
          "TERMINAL_TARGET_BINDING_UNAVAILABLE",
          state.operationId,
          "The member runtime binding does not resolve to a native terminal target.",
          {
            reason: "binding-target-unresolved",
            memberId: state.resolution.memberId,
            bindingSessionId: state.currentBinding.sessionId ?? null,
            bindingAnchor: state.currentBinding.anchor ?? null,
            requested: state.exactTarget,
          },
        );
      }
      const session = sessions.find((candidate) => (
        candidate.backend === state.exactTarget.backend
        && candidate.stableId === state.exactTarget.stableId
      ));
      if (!session) {
        fail(
          "TERMINAL_TARGET_IDENTITY_MISMATCH",
          state.operationId,
          "The exact terminal target is not in the current catalog.",
          { backend: state.exactTarget.backend, stableId: state.exactTarget.stableId },
        );
      }
      if (
        boundTarget.backend !== state.exactTarget.backend
        || boundTarget.stableId !== state.exactTarget.stableId
      ) {
        fail(
          "TERMINAL_TARGET_BINDING_UNAVAILABLE",
          state.operationId,
          "The requested terminal target is not the member's bound terminal target.",
          {
            reason: "binding-target-mismatch",
            memberId: state.resolution.memberId,
            bindingSessionId: state.currentBinding.sessionId ?? null,
            bindingAnchor: state.currentBinding.anchor ?? null,
            requested: state.exactTarget,
            boundTarget,
          },
        );
      }
      checkV2RelationCount("MemberBinding", "targets", "TerminalTarget", 1);
      ctx.log({
        event: "terminal.admission.accepted",
        memberId: state.resolution.memberId,
        machineId: state.resolution.machineId,
        bindingGeneration: state.resolution.bindingGeneration,
        backend: state.exactTarget.backend,
        stableId: state.exactTarget.stableId,
      });
      return {
        done: true,
        value: {
          resolution: state.resolution,
          session,
          target: state.exactTarget,
          terminal: state.scopedTerminal,
          accountsToken: state.callerToken,
          linkGeneration: state.scopedTerminal.linkGeneration,
          daemonHostId: state.scopedTerminal.daemonHostId,
        },
      };
    }),
  ]),
);

const FORWARD_INPUT_PIPELINE = registerCompiledChain(
  bindFixedChips("v2.daemon.terminal.forward_input", "request", "dispatched", [
    createChip("admit_target", "request", "admitted", ChipEffect.READ, async (ctx, input) => {
      const admitted = await ctx.admit({ ...input, operationId: input.operationId });
      return { state: { input, admitted } };
    }),
    createChip("recheck_current_generation", "admitted", "rechecked", ChipEffect.READ, async (ctx, state) => {
      const currentScoped = await ctx.requireCurrent(state.admitted, state.input.operationId);
      return { state: { ...state, currentScoped } };
    }),
    createChip("validate_input_payload", "rechecked", "payload_valid", ChipEffect.PURE, async (_ctx, state) => {
      if (typeof state.input.data !== "string" || state.input.data.length === 0) {
        fail("INPUT_INVALID", state.input.operationId, "Terminal input must be a non-empty string.", null);
      }
      return { state };
    }),
    createChip("dispatch_terminal_input", "payload_valid", "dispatched", ChipEffect.EXTERNAL, async (_ctx, state) => {
      const { resolution, session, linkGeneration } = state.admitted;
      let receipt;
      try {
        receipt = await state.currentScoped.input(session.stableId, state.input.data);
      } catch (error) {
        if (error && error.code === "TARGET_NOT_FOUND") {
          fail(
            "TERMINAL_TARGET_IDENTITY_MISMATCH",
            state.input.operationId,
            "The exact terminal target disappeared before the channel opened.",
            { backend: session.backend, stableId: session.stableId },
          );
        }
        throw error;
      }
      return {
        done: true,
        value: {
          resolution,
          session,
          target: { backend: session.backend, stableId: session.stableId },
          receipt,
          terminal: state.currentScoped,
          linkGeneration,
        },
      };
    }),
  ]),
);

export function createTerminalAdmission({
  auth,
  members,
  routing,
  terminal,
  machineTerminal = null,
  resolveBindingTarget = null,
  log = () => {},
} = {}) {
  if (!auth || typeof auth.verify !== "function") {
    throw new TypeError("terminal admission requires an auth port with verify(token)");
  }
  if (!members || typeof members.getRuntimeBinding !== "function") {
    throw new TypeError("terminal admission requires a members port with getRuntimeBinding(memberId)");
  }
  if (!routing || typeof routing.resolve !== "function") {
    throw new TypeError("terminal admission requires a routing service with resolve()");
  }
  if (!terminal || typeof terminal.listSessions !== "function" || typeof terminal.input !== "function") {
    throw new TypeError("terminal admission requires a terminal port with listSessions() and input()");
  }
  if (machineTerminal !== null && typeof machineTerminal.forMachine !== "function") {
    throw new TypeError("terminal admission requires machineTerminal.forMachine(machineId) when provided");
  }
  const bindingResolver = resolveBindingTarget === null
    ? (typeof members.resolveBindingTarget === "function" ? members.resolveBindingTarget : null)
    : resolveBindingTarget;
  if (bindingResolver !== null && typeof bindingResolver !== "function") {
    throw new TypeError("terminal admission requires resolveBindingTarget(binding) to be a function or null");
  }

  async function authenticate(callerToken, operationId) {
    try {
      return await auth.verify(callerToken);
    } catch (error) {
      throw translateAdmissionError(error, operationId);
    }
  }

  async function requireMachineTerminal({
    machineId,
    memberId,
    bindingGeneration,
    accountsToken,
    operationId,
  }) {
    if (!machineTerminal) {
      fail(
        "TERMINAL_TARGET_BINDING_UNAVAILABLE",
        operationId,
        "The daemon has no connections-authorized machine terminal consumer.",
        { reason: "machine-terminal-missing", memberId, machineId },
      );
    }
    let scoped;
    try {
      scoped = await machineTerminal.forMachine({
        machineId,
        memberId,
        bindingGeneration,
        accountsToken,
      });
    } catch (error) {
      throw translateAdmissionError(error, operationId);
    }
    if (!scoped || typeof scoped !== "object") {
      fail(
        "TERMINAL_TARGET_BINDING_UNAVAILABLE",
        operationId,
        "The machine terminal consumer is unavailable.",
        { reason: "machine-terminal-unavailable", memberId, machineId },
      );
    }
    if (scoped.machineId !== machineId) {
      fail(
        "MEMBER_BINDING_INVALID",
        operationId,
        "The machine terminal consumer belongs to another machine.",
        { memberId, resolvedMachineId: machineId, scopedMachineId: scoped.machineId ?? null },
      );
    }
    if (scoped.status !== "connected" || scoped.freshness !== "fresh") {
      fail(
        "TERMINAL_TARGET_BINDING_UNAVAILABLE",
        operationId,
        "The authorized machine link is not fresh and connected.",
        {
          reason: "link-unavailable",
          memberId,
          machineId,
          status: scoped.status ?? null,
          freshness: scoped.freshness ?? null,
        },
      );
    }
    if (
      scoped.peerIdentityVerified !== true
      || typeof scoped.daemonHostId !== "string"
      || scoped.daemonHostId.trim() === ""
    ) {
      fail(
        "TERMINAL_TARGET_BINDING_UNAVAILABLE",
        operationId,
        "The authorized machine link has no verified daemon host identity.",
        { reason: "daemon-identity-unverified", memberId, machineId },
      );
    }
    if (!Number.isInteger(scoped.linkGeneration) || scoped.linkGeneration < 0) {
      fail(
        "TERMINAL_TARGET_BINDING_UNAVAILABLE",
        operationId,
        "The authorized machine link has no usable generation.",
        { reason: "link-generation-missing", memberId, machineId },
      );
    }
    if (
      typeof scoped.listSessions !== "function"
      || typeof scoped.input !== "function"
      || typeof scoped.subscribe !== "function"
    ) {
      fail(
        "TERMINAL_TARGET_BINDING_UNAVAILABLE",
        operationId,
        "The machine terminal consumer is missing catalog, input, or subscribe.",
        { reason: "machine-terminal-invalid", memberId, machineId },
      );
    }
    return scoped;
  }

  const pipelineCtx = {
    authenticate,
    routing,
    members,
    bindingResolver,
    requireMachineTerminal,
    log,
  };

  async function admit({
    callerToken,
    workspaceId,
    memberId,
    machineId,
    groupPath,
    expectedGeneration,
    target,
    operationId = "terminal.admission",
  } = {}) {
    return ADMIT_PIPELINE.run(pipelineCtx, {
      callerToken,
      workspaceId,
      memberId,
      machineId,
      groupPath,
      expectedGeneration,
      target,
      operationId,
    });
  }

  async function requireCurrent(admitted, operationId) {
    const { resolution, daemonHostId, linkGeneration } = admitted;
    const currentScoped = await requireMachineTerminal({
      machineId: resolution.machineId,
      memberId: resolution.memberId,
      bindingGeneration: resolution.bindingGeneration,
      accountsToken: admitted.accountsToken,
      operationId,
    });
    let currentBinding;
    try {
      currentBinding = await members.getRuntimeBinding(resolution.memberId);
    } catch (error) {
      throw translateAdmissionError(error, operationId);
    }
    if (!currentBinding) {
      fail("MEMBER_BINDING_NOT_FOUND", operationId, "The member binding disappeared before dispatch.", {
        memberId: resolution.memberId,
      });
    }
    if (currentBinding.bindingGeneration !== resolution.bindingGeneration) {
      fail(
        "BINDING_GENERATION_STALE",
        operationId,
        "The member was rebound after admission but before dispatch.",
        {
          memberId: resolution.memberId,
          admittedGeneration: resolution.bindingGeneration,
          currentGeneration: currentBinding.bindingGeneration,
        },
      );
    }
    if (currentScoped.linkGeneration !== linkGeneration) {
      fail(
        "stale_generation",
        operationId,
        "The authorized machine link changed after admission but before dispatch.",
        {
          memberId: resolution.memberId,
          admittedLinkGeneration: linkGeneration,
          currentLinkGeneration: currentScoped.linkGeneration,
        },
      );
    }
    if (currentScoped.daemonHostId !== daemonHostId) {
      fail(
        "peer_identity_mismatch",
        operationId,
        "The authorized machine daemon identity changed after admission.",
        {
          memberId: resolution.memberId,
          admittedDaemonHostId: daemonHostId,
          currentDaemonHostId: currentScoped.daemonHostId,
        },
      );
    }
    return currentScoped;
  }

  const forwardCtx = { admit, requireCurrent };

  async function forwardInput(input = {}) {
    const operationId = input.operationId || "terminal.admission.input";
    return FORWARD_INPUT_PIPELINE.run(forwardCtx, { ...input, operationId });
  }

  return Object.freeze({
    admit,
    forwardInput,
    requireCurrent,
  });
}
