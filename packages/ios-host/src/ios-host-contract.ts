// @policy-table
import type {
  ControlCommand,
  ControlOutcome,
  DataStreamHandle,
  DataStreamRequest,
  Disposable,
  RuntimeEvent,
  RuntimeGateway,
  RuntimeSnapshot,
} from '@zterm/runtime-contracts';
import { IOS_CONTROL_PAYLOAD_CHIP, IOS_HOST_LIFECYCLE_SIGNAL_CHIP } from './operators/host-validation-chips.ts';

export const IOS_COMMAND_CHANNEL = 'zterm:ios:command' as const;
export const IOS_EVENT_CHANNEL = 'zterm:ios:event' as const;
export const IOS_SNAPSHOT_CHANNEL = 'zterm:ios:snapshot' as const;

const KNOWN_COMMANDS = new Set(['session.open', 'session.close', 'session.list']);

export interface IosCommandWire {
  readonly commandType: string;
  readonly commandId: string;
  readonly correlationId: string;
  readonly params: unknown;
  readonly generation: number;
}

export interface IosCommandResultWire {
  readonly commandId: string;
  readonly generation: number;
  readonly outcome: ControlOutcome<unknown>;
}

export interface IosEventWire extends RuntimeEvent {
  readonly generation: number;
}

export interface IosSnapshotWire extends RuntimeSnapshot {
  readonly generation: number;
}

export interface IosHostTransport {
  execute(wire: IosCommandWire): Promise<IosCommandResultWire>;
  readSnapshot(): Promise<IosSnapshotWire>;
  openDataStream?(request: DataStreamRequest): Promise<DataStreamHandle>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function failType(message: string): never {
  throw new TypeError(message);
}

function failError(message: string): never {
  throw new Error(message);
}

function assertBusinessPayload(value: unknown, field: string): void {
  const validation = IOS_CONTROL_PAYLOAD_CHIP.run({ payload: value });
  const offendingField = validation.offendingPath ? field + '.' + validation.offendingPath : field;
  const check = validation.ok
    ? () => undefined
    : () => failType(offendingField + ' contains control field: ' + validation.offendingKey);
  check();
}

function parseJson(value: string, field: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new TypeError(field + ' must be valid JSON');
  }
  return isRecord(parsed) ? parsed : failType(field + ' must be an object');
}

function requireString(record: Record<string, unknown>, key: string, field: string): string {
  const value = record[key];
  return typeof value === 'string' && value.trim()
    ? value
    : failType(field + '.' + key + ' must be non-empty');
}

function requireGeneration(record: Record<string, unknown>, field: string): number {
  const generation = record.generation;
  return Number.isSafeInteger(generation) && (generation as number) >= 1
    ? (generation as number)
    : failType(field + '.generation must be a positive integer');
}

function decodeCommandObject(record: Record<string, unknown>): IosCommandWire {
  const commandType = requireString(record, 'commandType', 'command');
  const commandId = KNOWN_COMMANDS.has(commandType)
    ? requireString(record, 'commandId', 'command')
    : failType('unknown command: ' + commandType);
  const correlationId = requireString(record, 'correlationId', 'command');
  const hasParams = Object.prototype.hasOwnProperty.call(record, 'params');
  const checkParams = hasParams ? () => assertBusinessPayload(record.params, 'command.params') : () => failType('command.params is required');
  checkParams();
  return { commandType, commandId, correlationId, params: record.params, generation: requireGeneration(record, 'command') };
}

export function decodeIosCommand(value: string): IosCommandWire {
  return decodeCommandObject(parseJson(value, 'command'));
}

export function encodeIosCommand(command: IosCommandWire): string {
  return JSON.stringify(decodeCommandObject(command as unknown as Record<string, unknown>));
}

export function decodeIosEvent(value: string): IosEventWire {
  const record = parseJson(value, 'event');
  const eventType = requireString(record, 'eventType', 'event');
  const hasPayload = Object.prototype.hasOwnProperty.call(record, 'payload');
  const checkPayload = hasPayload ? () => assertBusinessPayload(record.payload, 'event.payload') : () => failType('event.payload is required');
  checkPayload();
  const correlationId = record.correlationId;
  const validCorr = correlationId === undefined || typeof correlationId === 'string';
  return validCorr
    ? { eventType, correlationId, payload: record.payload, generation: requireGeneration(record, 'event') }
    : failType('event.correlationId must be a string');
}

export function decodeIosSnapshot(value: string): IosSnapshotWire {
  const record = parseJson(value, 'snapshot');
  const revision = record.revision;
  const validRev = Number.isSafeInteger(revision) && (revision as number) >= 0;
  const validData = Object.prototype.hasOwnProperty.call(record, 'data') && isRecord(record.data);
  const checkSnapshot = !validRev
    ? () => failType('snapshot.revision must be non-negative')
    : !validData
      ? () => failType('snapshot.data must be an object')
      : () => assertBusinessPayload(record.data, 'snapshot.data');
  checkSnapshot();
  return { revision: revision as number, generation: requireGeneration(record, 'snapshot'), data: record.data as Record<string, unknown> };
}

export type IosLifecycleSignal = 'foreground-resume' | 'background-entered';

export function isIosLifecycleSignal(value: unknown): value is IosLifecycleSignal {
  return IOS_HOST_LIFECYCLE_SIGNAL_CHIP.run({ value }).valid;
}

export class IosHostGateway implements RuntimeGateway {
  #generation = 0;
  readonly #listeners = new Set<(event: RuntimeEvent) => void>();

  constructor(private readonly transport: IosHostTransport) {}

  async execute<C, R>(command: ControlCommand<C>): Promise<ControlOutcome<R>> {
    const generation = this.#generation + 1;
    const wire = decodeCommandObject({
      commandType: command.commandType,
      commandId: command.commandId,
      correlationId: command.correlationId,
      params: command.params,
      generation,
    });
    const result = await this.transport.execute(wire);
    const validate = result.generation < this.#generation
      ? () => failError('stale generation ' + result.generation + ' < current ' + this.#generation)
      : result.generation !== generation || result.commandId !== command.commandId
        ? () => failError('command result identity mismatch')
        : () => undefined;
    validate();
    this.#generation = result.generation;
    return result.outcome as ControlOutcome<R>;
  }

  subscribe(listener: (event: RuntimeEvent) => void): Disposable {
    this.#listeners.add(listener);
    return { dispose: () => this.#listeners.delete(listener) };
  }

  async readSnapshot(): Promise<IosSnapshotWire> {
    const snapshot = decodeIosSnapshot(JSON.stringify(await this.transport.readSnapshot()));
    const validate = snapshot.generation < this.#generation
      ? () => failError('stale snapshot generation ' + snapshot.generation + ' < current ' + this.#generation)
      : () => undefined;
    validate();
    this.#generation = snapshot.generation;
    return snapshot;
  }

  async openDataStream(request: DataStreamRequest): Promise<DataStreamHandle> {
    return this.transport.openDataStream
      ? this.transport.openDataStream(request)
      : failError('iOS data stream transport is not configured: ' + request.channelId);
  }

  async acceptEvent(value: string): Promise<unknown> {
    const event = decodeIosEvent(value);
    const validate = event.generation < this.#generation
      ? () => failError('stale generation ' + event.generation + ' < current ' + this.#generation)
      : () => undefined;
    validate();
    this.#generation = event.generation;
    Array.from(this.#listeners).forEach((listener) => listener(event));
    return event.payload;
  }

  currentGeneration(): number {
    return this.#generation;
  }
}
