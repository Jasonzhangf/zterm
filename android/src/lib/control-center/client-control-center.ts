// @policy-table
import { decideWorkspaceExact, decideWorkspaceStateFactUnique } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  errorControlOutcome,
  createControlErrorChain,
  type ControlAuditEntry,
  type ControlCapabilityId,
  type ControlCenterError,
  type ControlCommand,
  type ControlOutcome,
} from '@zterm/shared/terminal/control-contract';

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
  readonly now?: () => number;
  readonly defaultDeadlineMs?: number;
  readonly maxAuditEntries?: number;
  readonly dagpipeGate?: (request: {
    commandId: string;
    commandType: string;
    owner: string;
    subject: string;
    payload: unknown;
  }) => Promise<{ ok: boolean; error?: string }>;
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

// @table:permissions module=client_control_center
export const CONTROL_PERMISSION_ROWS = Object.freeze([
  {
    actor: 'client_subject',
    channel: 'control_center',
    target: 'unrestricted_command',
    effect: 'allow',
    guard: 'no_capability_required',
  },
  {
    actor: 'client_subject',
    channel: 'control_center',
    target: 'capability_gated_command_authorized',
    effect: 'allow',
    guard: 'subject_holds_required_capability',
  },
  {
    actor: 'client_subject',
    channel: 'control_center',
    target: 'capability_gated_command_missing_cap',
    effect: 'deny',
    guard: 'subject_missing_required_capability',
  },
] as const satisfies readonly ControlPermissionRow[]);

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

// @table:decisions object=ControlCommandAdmission module=client_control_center
export const CONTROL_COMMAND_ADMISSION_ROWS = Object.freeze([
  { state: 'ingress', fact: 'missing_identity', op: 'reject_invalid_command' },
  { state: 'ingress', fact: 'unregistered_owner', op: 'reject_unknown_command' },
  { state: 'ingress', fact: 'dagpipe_denied', op: 'deny_dagpipe_gate' },
  { state: 'ingress', fact: 'capability_denied', op: 'deny_capability' },
  { state: 'ingress', fact: 'duplicate_idempotency_key', op: 'return_idempotent' },
  { state: 'ingress', fact: 'invalid_deadline', op: 'reject_invalid_deadline' },
  { state: 'ingress', fact: 'admitted', op: 'allow_execute' },
] as const satisfies readonly ControlAdmissionDecisionRow[]);

interface ControlAdmissionFacts {
  readonly identityValid: boolean;
  readonly ownerRegistered: boolean;
  readonly dagpipeAllowed: boolean;
  readonly capabilityAllowed: boolean;
  readonly isDuplicate: boolean;
  readonly deadlineValid: boolean;
}

function permissionGuardFor(
  requiredCapability: ControlCapabilityId,
  capabilities: readonly ControlCapabilityId[],
): PermissionGuardId {
  return requiredCapability.length === 0
    ? 'no_capability_required'
    : capabilities.includes(requiredCapability)
      ? 'subject_holds_required_capability'
      : 'subject_missing_required_capability';
}

export function authorizeControlCapability(
  requiredCapability: ControlCapabilityId,
  capabilities: readonly ControlCapabilityId[],
  permissionRows: readonly ControlPermissionRow[] = CONTROL_PERMISSION_ROWS,
): boolean {
  const target = !requiredCapability
    ? 'unrestricted_command'
    : capabilities.includes(requiredCapability)
      ? 'capability_gated_command_authorized'
      : 'capability_gated_command_missing_cap';
  const matched = decideWorkspaceExact(permissionRows, {
    actor: 'client_subject',
    channel: 'control_center',
    target,
    guard: permissionGuardFor(requiredCapability, capabilities),
  });
  return matched.effect === 'allow';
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
  return decideWorkspaceStateFactUnique(
    decisionRows,
    'ingress',
    admissionFactFlags(facts),
  ).op;
}

class ControlDeadlineError extends Error {
  constructor(
    readonly commandType: string,
    readonly deadlineMs: number,
  ) {
    super(`control deadline exceeded: ${commandType}`);
  }
}

export class ClientControlCenter {
  private readonly owners = new Map<string, ClientControlCommandOwner>();
  private readonly requiredCapabilities = new Map<string, ControlCapabilityId>();
  private readonly audit: ControlAuditEntry[] = [];
  private readonly idempotentOutcomes = new Map<
    string,
    Promise<ControlOutcome<unknown, unknown>>
  >();
  private readonly now: () => number;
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
    this.owners.has(commandType)
      ? (() => { throw new Error(`duplicate command owner: ${commandType}`); })()
      : undefined;
    this.owners.set(commandType, owner);
    this.requiredCapabilities.set(commandType, requiredCapability ?? '');
  }

  has(commandType: string): boolean {
    return this.owners.has(commandType);
  }

  getCommandTypes(): readonly string[] {
    return [...this.owners.keys()];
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
    const owner = identityValid ? this.owners.get(commandType) : undefined;

    let dagpipeAllowed = true;
    let dagpipeError: string | undefined;
    const gateFailure = identityValid && owner && this.dagpipeGate
      ? await (async (): Promise<ControlOutcome<R, E | ControlCenterError> | undefined> => {
          try {
            const gate = await this.dagpipeGate!({
              commandId: command.commandId,
              commandType,
              owner: owner.ownerId,
              subject,
              payload: command.params ?? {},
            });
            dagpipeAllowed = gate.ok;
            dagpipeError = gate.error;
            return undefined;
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.recordAudit(command, subject, 'error', startedAtMs);
            return errorControlOutcome({
              code: 'gate_failed',
              commandType,
              message,
              chain: createControlErrorChain(
                'gate_failed',
                message,
                'client.control_center',
              ),
            }) as ControlOutcome<R, E | ControlCenterError>;
          }
        })()
      : undefined;

    return gateFailure ?? await (async (): Promise<ControlOutcome<R, E | ControlCenterError>> => {
      const requiredCapability = this.requiredCapabilities.get(commandType) ?? '';
      const capabilityAllowed =
        identityValid && owner
          ? authorizeControlCapability(requiredCapability, capabilities)
          : false;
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

      const outcomeByDecision: Record<
        ControlAdmissionOp,
        () => Promise<ControlOutcome<R, E | ControlCenterError>> | ControlOutcome<R, E | ControlCenterError>
      > = {
        reject_invalid_command: () => {
          this.recordAudit(command, subject, 'error', startedAtMs);
          return errorControlOutcome({
            code: 'invalid_command',
            commandType,
            message: 'command id, correlation id, command type, and subject are required',
          });
        },
        reject_unknown_command: () => {
          this.recordAudit(command, subject, 'unknown', startedAtMs);
          return errorControlOutcome({
            code: 'unknown_command',
            commandType,
          });
        },
        deny_dagpipe_gate: () => {
          this.recordAudit(command, subject, 'denied', startedAtMs);
          return errorControlOutcome({
            code: 'capability_denied',
            commandType,
            requiredCapability: 'dagpipe',
            message: dagpipeError || 'control command denied by dagpipe gate',
          });
        },
        deny_capability: () => {
          this.recordAudit(command, subject, 'denied', startedAtMs);
          return errorControlOutcome({
            code: 'capability_denied',
            commandType,
            requiredCapability,
          });
        },
        return_idempotent: () => {
          this.recordAudit(command, subject, 'duplicate', startedAtMs);
          return this.idempotentOutcomes.get(
            idempotencyKey!,
          ) as Promise<ControlOutcome<R, E | ControlCenterError>>;
        },
        reject_invalid_deadline: () => {
          this.recordAudit(command, subject, 'error', startedAtMs);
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
        allow_execute: () => {
          const execution = this.executeOwner(
            owner!,
            command,
            commandType,
            timeoutMs,
            startedAtMs,
            subject,
            idempotencyKey,
          );
          idempotencyKey
            ? this.idempotentOutcomes.set(idempotencyKey, execution)
            : undefined;
          return execution as unknown as Promise<ControlOutcome<R, E | ControlCenterError>>;
        },
      };
      return outcomeByDecision[decision]();
    })();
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
      const result = await Promise.race([
        owner.execute(command),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(new ControlDeadlineError(commandType, timeoutMs));
          }, timeoutMs);
        }),
      ]);
      this.recordAudit(
        command,
        subject,
        result.ok ? 'ok' : 'error',
        startedAtMs,
      );
      return result as unknown as ControlOutcome<unknown, unknown>;
    } catch (error) {
      const deadlineExceeded = error instanceof ControlDeadlineError;
      deadlineExceeded && idempotencyKey
        ? this.idempotentOutcomes.delete(idempotencyKey)
        : undefined;
      return deadlineExceeded
        ? (() => {
            this.recordAudit(command, subject, 'timeout', startedAtMs);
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
          })()
        : (() => {
            this.recordAudit(command, subject, 'error', startedAtMs);
            const message = error instanceof Error ? error.message : String(error);
            return errorControlOutcome({
              code: 'handler_failed',
              commandType,
              message,
              chain: createControlErrorChain(
                'handler_failed',
                message,
                'client.control_center',
              ),
            });
          })();
    } finally {
      timer !== undefined ? clearTimeout(timer) : undefined;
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
    this.audit.length > this.maxAuditEntries ? this.audit.shift() : undefined;
  }
}

function isNonEmpty(value: string): boolean {
  return value.trim().length > 0;
}
