// @policy-table
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import {
  createControlErrorChain,
  errorControlOutcome,
  type ControlAuditEntry,
  type ControlCapabilityId,
  type ControlCenterError,
  type ControlCommand,
  type ControlOutcome,
} from '@zterm/shared/terminal/control-contract';
import { decideWorkspaceExact, decideWorkspaceStateFactUnique } from '@zterm/shared/workspace/workspace-policy-wasm';
import { CONTROL_COMMAND_ADMISSION_ROWS, CONTROL_PERMISSION_ROWS } from './client-control-center.tables.generated';

const evalConnectionsHome = makeV3Chip<Record<string, unknown>, Record<string, unknown>>(
  'connections_home_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

export interface ClientControlCommandOwner<R = unknown, E = unknown> {
  readonly ownerId: string;
  execute(
    command: Readonly<ControlCommand<unknown>>,
  ): Promise<ControlOutcome<R, E>>;
}

export interface ClientControlExecutionRequest<C> {
  readonly command: Readonly<ControlCommand<C>>;
  readonly subject: string;
  readonly capabilities: readonly ControlCapabilityId[];
  readonly deadlineMs?: number;
  readonly idempotencyKey?: string;
}

export interface ClientControlCenterOptions {
  readonly now?: { (): number };
  readonly defaultDeadlineMs?: number;
  readonly maxAuditEntries?: number;
  readonly dagpipeGate?: {
    (request: {
      commandId: string;
      commandType: string;
      owner: string;
      subject: string;
      payload: unknown;
    }): Promise<{ ok: boolean; error?: string }>;
  };
}

type PermissionGuardId =
  | 'no_capability_required'
  | 'subject_holds_required_capability'
  | 'subject_missing_required_capability';

export interface ControlPermissionRow {
  readonly actor: 'client_subject';
  readonly channel: 'control_center';
  readonly target:
    | 'unrestricted_command'
    | 'capability_gated_command_authorized'
    | 'capability_gated_command_missing_cap';
  readonly effect: 'allow' | 'deny';
  readonly guard: PermissionGuardId;
}

type ControlAdmissionFact =
  | 'missing_identity'
  | 'unregistered_owner'
  | 'dagpipe_denied'
  | 'capability_denied'
  | 'duplicate_idempotency_key'
  | 'invalid_deadline'
  | 'admitted';

type ControlAdmissionOp =
  | 'reject_invalid_command'
  | 'reject_unknown_command'
  | 'deny_dagpipe_gate'
  | 'deny_capability'
  | 'return_idempotent'
  | 'reject_invalid_deadline'
  | 'allow_execute';

export interface ControlAdmissionDecisionRow {
  readonly state: 'ingress';
  readonly fact: ControlAdmissionFact;
  readonly op: ControlAdmissionOp;
}

interface ControlAdmissionFacts {
  readonly identityValid: boolean;
  readonly ownerRegistered: boolean;
  readonly dagpipeAllowed: boolean;
  readonly capabilityAllowed: boolean;
  readonly isDuplicate: boolean;
  readonly deadlineValid: boolean;
}

const ADMISSION_WIRE_TO_OP: Readonly<Record<string, ControlAdmissionOp>> = Object.freeze({
  'reject-invalid-command': 'reject_invalid_command',
  'reject-unknown-command': 'reject_unknown_command',
  'deny-dagpipe-gate': 'deny_dagpipe_gate',
  'deny-capability': 'deny_capability',
  'return-idempotent': 'return_idempotent',
  'reject-invalid-deadline': 'reject_invalid_deadline',
  'allow-execute': 'allow_execute',
});

function permissionGuardFor(
  requiredCapability: ControlCapabilityId,
  capabilities: readonly ControlCapabilityId[],
): PermissionGuardId {
  return pickBool(
    requiredCapability.length === 0,
    'no_capability_required',
    pickBool(
      capabilities.includes(requiredCapability),
      'subject_holds_required_capability',
      'subject_missing_required_capability',
    ),
  );
}

export function authorizeControlCapability(
  requiredCapability: ControlCapabilityId,
  capabilities: readonly ControlCapabilityId[],
  permissionRows: readonly ControlPermissionRow[] = CONTROL_PERMISSION_ROWS,
): boolean {
  return callBool(
    permissionRows === CONTROL_PERMISSION_ROWS,
    function useChip() {
      return Boolean(
        evalConnectionsHome({
          op: 'authorize-control-capability',
          requiredCapability,
          capabilities,
        }).allowed,
      );
    },
    function useCustomTable() {
      const target = pickBool(
        !requiredCapability,
        'unrestricted_command',
        pickBool(
          capabilities.includes(requiredCapability),
          'capability_gated_command_authorized',
          'capability_gated_command_missing_cap',
        ),
      );
      const matched = decideWorkspaceExact(permissionRows, {
        actor: 'client_subject',
        channel: 'control_center',
        target,
        guard: permissionGuardFor(requiredCapability, capabilities),
      });
      return matched.effect === 'allow';
    },
  );
}

function admissionFactFlags(facts: ControlAdmissionFacts): Record<ControlAdmissionFact, boolean> {
  const routed = facts.identityValid && facts.ownerRegistered;
  const authorized = routed && facts.dagpipeAllowed && facts.capabilityAllowed;
  return {
    missing_identity: !facts.identityValid,
    unregistered_owner: facts.identityValid && !facts.ownerRegistered,
    dagpipe_denied: routed && !facts.dagpipeAllowed,
    capability_denied: routed && facts.dagpipeAllowed && !facts.capabilityAllowed,
    duplicate_idempotency_key: authorized && facts.isDuplicate,
    invalid_deadline: authorized && !facts.isDuplicate && !facts.deadlineValid,
    admitted: authorized && !facts.isDuplicate && facts.deadlineValid,
  };
}

export function decideControlAdmission(
  facts: ControlAdmissionFacts,
  decisionRows: readonly ControlAdmissionDecisionRow[] = CONTROL_COMMAND_ADMISSION_ROWS,
): ControlAdmissionOp {
  return callBool(
    decisionRows === CONTROL_COMMAND_ADMISSION_ROWS,
    function useChip() {
      const wireOp = evalConnectionsHome({
        op: 'decide-control-admission',
        identityValid: facts.identityValid,
        ownerRegistered: facts.ownerRegistered,
        dagpipeAllowed: facts.dagpipeAllowed,
        capabilityAllowed: facts.capabilityAllowed,
        isDuplicate: facts.isDuplicate,
        deadlineValid: facts.deadlineValid,
      }).op as string;
      return ADMISSION_WIRE_TO_OP[wireOp]!;
    },
    function useCustomTable() {
      return decideWorkspaceStateFactUnique(
        decisionRows,
        'ingress',
        admissionFactFlags(facts),
      ).op;
    },
  );
}

class ControlDeadlineError extends Error {
  constructor(
    readonly commandType: string,
    readonly deadlineMs: number,
  ) {
    super(`control deadline exceeded: ${commandType}`);
  }
}

function formatErrorMessage(error: unknown): string {
  return callBool(
    error instanceof Error,
    function fromErr() { return (error as Error).message; },
    function fromOther() { return String(error); },
  );
}

function isNonEmpty(value: string): boolean {
  return value.trim().length > 0;
}

export class ClientControlCenter {
  private readonly owners = new Map<string, ClientControlCommandOwner>();
  private readonly requiredCapabilities = new Map<string, ControlCapabilityId>();
  private readonly audit: ControlAuditEntry[] = [];
  private readonly idempotentOutcomes = new Map<
    string,
    Promise<ControlOutcome<unknown, unknown>>
  >();
  private readonly now: { (): number };
  private readonly defaultDeadlineMs: number;
  private readonly maxAuditEntries: number;
  private readonly dagpipeGate?: ClientControlCenterOptions['dagpipeGate'];

  constructor(options: ClientControlCenterOptions = {}) {
    this.now = options.now ?? Date.now;
    this.defaultDeadlineMs = options.defaultDeadlineMs ?? 30_000;
    this.maxAuditEntries = Math.max(1, Math.floor(options.maxAuditEntries ?? 1_000));
    this.dagpipeGate = options.dagpipeGate;
  }

  register<R, E>(
    commandType: string,
    owner: ClientControlCommandOwner<R, E>,
    requiredCapability?: ControlCapabilityId,
  ): void {
    function failDuplicate(): never {
      throw new Error(`duplicate command owner: ${commandType}`);
    }
    void (this.owners.has(commandType) && failDuplicate());
    this.owners.set(commandType, owner);
    this.requiredCapabilities.set(commandType, requiredCapability ?? '');
  }

  has(commandType: string): boolean {
    return this.owners.has(commandType);
  }

  getCommandTypes(): readonly string[] {
    return [...this.owners.keys()];
  }

  private async runDagpipeGate<C, R, E>(
    owner: ClientControlCommandOwner,
    command: Readonly<ControlCommand<C>>,
    subject: string,
    startedAtMs: number,
  ): Promise<{
    allowed: boolean;
    error?: string;
    failure?: ControlOutcome<R, E | ControlCenterError>;
  }> {
    const commandType = command.commandType;
    try {
      const gate = await this.dagpipeGate!({
        commandId: command.commandId,
        commandType,
        owner: owner.ownerId,
        subject,
        payload: command.params ?? {},
      });
      return { allowed: gate.ok, error: gate.error };
    } catch (error) {
      const message = formatErrorMessage(error);
      this.recordAudit(command, subject, 'error', startedAtMs);
      return {
        allowed: false,
        failure: errorControlOutcome({
          code: 'gate_failed',
          commandType,
          message,
          chain: createControlErrorChain('gate_failed', message, 'client.control_center'),
        }) as ControlOutcome<R, E | ControlCenterError>,
      };
    }
  }

  private dispatchDecision<C, R, E>(
    decision: ControlAdmissionOp,
    owner: ClientControlCommandOwner | undefined,
    command: Readonly<ControlCommand<C>>,
    subject: string,
    requiredCapability: ControlCapabilityId,
    dagpipeError: string | undefined,
    timeoutMs: number,
    startedAtMs: number,
    idempotencyKey: string | undefined,
  ): Promise<ControlOutcome<R, E | ControlCenterError>> | ControlOutcome<R, E | ControlCenterError> {
    const commandType = command.commandType;
    const center = this;
    const handlers: Record<
      ControlAdmissionOp,
      { (): Promise<ControlOutcome<R, E | ControlCenterError>> | ControlOutcome<R, E | ControlCenterError> }
    > = {
      reject_invalid_command: function rejectInvalid() {
        center.recordAudit(command, subject, 'error', startedAtMs);
        return errorControlOutcome({
          code: 'invalid_command',
          commandType,
          message: 'command id, correlation id, command type, and subject are required',
        });
      },
      reject_unknown_command: function rejectUnknown() {
        center.recordAudit(command, subject, 'unknown', startedAtMs);
        return errorControlOutcome({ code: 'unknown_command', commandType });
      },
      deny_dagpipe_gate: function denyGate() {
        center.recordAudit(command, subject, 'denied', startedAtMs);
        return errorControlOutcome({
          code: 'capability_denied',
          commandType,
          requiredCapability: 'dagpipe',
          message: dagpipeError || 'control command denied by dagpipe gate',
        });
      },
      deny_capability: function denyCap() {
        center.recordAudit(command, subject, 'denied', startedAtMs);
        return errorControlOutcome({
          code: 'capability_denied',
          commandType,
          requiredCapability,
        });
      },
      return_idempotent: function returnDup() {
        center.recordAudit(command, subject, 'duplicate', startedAtMs);
        return center.idempotentOutcomes.get(
          idempotencyKey!,
        ) as Promise<ControlOutcome<R, E | ControlCenterError>>;
      },
      reject_invalid_deadline: function rejectDeadline() {
        center.recordAudit(command, subject, 'error', startedAtMs);
        return errorControlOutcome({
          code: 'invalid_deadline',
          commandType,
          message: 'deadlineMs must be a non-negative safe integer',
          chain: createControlErrorChain(
            'invalid_deadline',
            'deadlineMs must be a non-negative safe integer',
            'client.control_center',
          ),
        });
      },
      allow_execute: function allowExec() {
        const execution = center.executeOwner(
          owner!,
          command,
          commandType,
          timeoutMs,
          startedAtMs,
          subject,
          idempotencyKey,
        );
        callBool(
          Boolean(idempotencyKey),
          function saveKey() { center.idempotentOutcomes.set(idempotencyKey!, execution); },
          function skipKey() {},
        );
        return execution as unknown as Promise<ControlOutcome<R, E | ControlCenterError>>;
      },
    };
    return handlers[decision]();
  }

  private finishExecute<C, R, E>(
    owner: ClientControlCommandOwner | undefined,
    command: Readonly<ControlCommand<C>>,
    subject: string,
    capabilities: readonly ControlCapabilityId[],
    deadlineMs: number | undefined,
    startedAtMs: number,
    idempotencyKey: string | undefined,
    identityValid: boolean,
    dagpipeAllowed: boolean,
    dagpipeError: string | undefined,
  ): Promise<ControlOutcome<R, E | ControlCenterError>> | ControlOutcome<R, E | ControlCenterError> {
    const commandType = command.commandType;
    const requiredCapability = this.requiredCapabilities.get(commandType) ?? '';
    const capabilityAllowed = pickBool(
      Boolean(identityValid && owner),
      authorizeControlCapability(requiredCapability, capabilities),
      false,
    );
    const timeoutMs = deadlineMs ?? this.defaultDeadlineMs;
    const deadlineValid = Number.isSafeInteger(timeoutMs) && timeoutMs >= 0;
    const isDuplicate = Boolean(idempotencyKey && this.idempotentOutcomes.has(idempotencyKey));
    const decision = decideControlAdmission({
      identityValid,
      ownerRegistered: Boolean(owner),
      dagpipeAllowed,
      capabilityAllowed,
      isDuplicate,
      deadlineValid,
    });
    return this.dispatchDecision<C, R, E>(
      decision,
      owner,
      command,
      subject,
      requiredCapability,
      dagpipeError,
      timeoutMs,
      startedAtMs,
      idempotencyKey,
    );
  }

  async execute<C, R, E>(
    request: ClientControlExecutionRequest<C>,
  ): Promise<ControlOutcome<R, E | ControlCenterError>> {
    const startedAtMs = this.now();
    const { command, subject, capabilities, deadlineMs, idempotencyKey } = request;
    const commandType = command.commandType;

    const identityValid =
      isNonEmpty(command.commandId) &&
      isNonEmpty(command.correlationId) &&
      isNonEmpty(command.commandType) &&
      isNonEmpty(subject);
    const owner = pickBool(identityValid, this.owners.get(commandType), undefined);
    const center = this;

    return callBool(
      Boolean(identityValid && owner && this.dagpipeGate),
      async function withGate() {
        const gateResult = await center.runDagpipeGate<C, R, E>(owner!, command, subject, startedAtMs);
        return callBool(
          Boolean(gateResult.failure),
          function failedGate() { return gateResult.failure!; },
          function passedGate() {
            return center.finishExecute<C, R, E>(
              owner,
              command,
              subject,
              capabilities,
              deadlineMs,
              startedAtMs,
              idempotencyKey,
              identityValid,
              gateResult.allowed,
              gateResult.error,
            );
          },
        );
      },
      function withoutGate() {
        return center.finishExecute<C, R, E>(
          owner,
          command,
          subject,
          capabilities,
          deadlineMs,
          startedAtMs,
          idempotencyKey,
          identityValid,
          true,
          undefined,
        );
      },
    );
  }

  private async executeOwner(
    owner: ClientControlCommandOwner,
    command: Readonly<ControlCommand<unknown>>,
    commandType: string,
    timeoutMs: number,
    startedAtMs: number,
    subject: string,
    idempotencyKey?: string,
  ): Promise<ControlOutcome<unknown, unknown>> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadlinePromise = new Promise<never>(function createDeadline(_resolve, reject) {
        timer = setTimeout(function onTimeout() {
          reject(new ControlDeadlineError(commandType, timeoutMs));
        }, timeoutMs);
      });
      const result = await Promise.race([owner.execute(command), deadlinePromise]);
      this.recordAudit(command, subject, pickBool(result.ok, 'ok', 'error'), startedAtMs);
      return result as unknown as ControlOutcome<unknown, unknown>;
    } catch (error) {
      const deadlineExceeded = error instanceof ControlDeadlineError;
      void (deadlineExceeded && idempotencyKey && this.idempotentOutcomes.delete(idempotencyKey));
      this.recordAudit(command, subject, pickBool(deadlineExceeded, 'timeout', 'error'), startedAtMs);
      const message = formatErrorMessage(error);
      return callBool<ControlOutcome<unknown, unknown>>(
        deadlineExceeded,
        function onDeadline() {
          return errorControlOutcome({
            code: 'deadline_exceeded',
            commandType,
            deadlineMs: timeoutMs,
            chain: createControlErrorChain(
              'deadline_exceeded',
              `control deadline exceeded: ${commandType}`,
              'client.control_center',
            ),
          });
        },
        function onHandlerError() {
          return errorControlOutcome({
            code: 'handler_failed',
            commandType,
            message,
            chain: createControlErrorChain('handler_failed', message, 'client.control_center'),
          });
        },
      );
    } finally {
      callBool(
        timer !== undefined,
        function doClear() { clearTimeout(timer); },
        function noop() {},
      );
    }
  }

  getAuditEntries(): readonly ControlAuditEntry[] {
    return this.audit;
  }

  private recordAudit(
    command: Readonly<ControlCommand<unknown>>,
    subject: string,
    result: ControlAuditEntry['result'],
    startedAtMs: number,
  ): void {
    this.audit.push({
      commandId: command.commandId,
      correlationId: command.correlationId,
      commandType: command.commandType,
      subject,
      result,
      startedAt: new Date(startedAtMs).toISOString(),
      durationMs: Math.max(0, this.now() - startedAtMs),
    });
    void (this.audit.length > this.maxAuditEntries && this.audit.shift());
  }
}

export { CONTROL_COMMAND_ADMISSION_ROWS, CONTROL_PERMISSION_ROWS };
