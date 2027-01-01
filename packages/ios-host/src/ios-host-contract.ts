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
import { evalV3ChipCold } from '@zterm/shared/chips/v3-chip-wasm';
import { IOS_CONTROL_PAYLOAD_CHIP } from './operators/host-validation-chips.ts';

export const IOS_COMMAND_CHANNEL = 'zterm:ios:command' as const;
export const IOS_EVENT_CHANNEL = 'zterm:ios:event' as const;
export const IOS_SNAPSHOT_CHANNEL = 'zterm:ios:snapshot' as const;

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

interface IosOpenDataStreamFn {
  (request: DataStreamRequest): Promise<DataStreamHandle>;
}

interface IosEventListenerFn {
  (event: RuntimeEvent): void;
}

export interface IosHostTransport {
  execute(wire: IosCommandWire): Promise<IosCommandResultWire>;
  readSnapshot(): Promise<IosSnapshotWire>;
  openDataStream?: IosOpenDataStreamFn;
}

function evalHostPolicy<TRes>(req: Record<string, unknown>): TRes {
  return evalV3ChipCold<Record<string, unknown>, TRes>('ios_win_policy_eval', req);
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

function checkControlPayload(value: unknown, field: string) {
  const validation = IOS_CONTROL_PAYLOAD_CHIP.run({ payload: value });
  const offendingField = (validation.offendingPath && field + '.' + validation.offendingPath) || field;
  return {
    hasControlKey: !validation.ok,
    message: offendingField + ' contains control field: ' + validation.offendingKey,
  };
}

function parseJson(value: string, field: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    throw new TypeError(field + ' must be valid JSON');
  }
  const ok = isRecord(parsed);
  const bad = !ok && failType(field + ' must be an object');
  void bad;
  return parsed as Record<string, unknown>;
}

function asTrimmedString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return (typeof value === 'string' && value.trim()) || '';
}

function asRawString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  return (typeof value === 'string' && value) || '';
}

function asGeneration(record: Record<string, unknown>): number {
  const generation = record.generation;
  const box = { value: -1 };
  const set = Number.isSafeInteger(generation) && Object.assign(box, { value: generation });
  void set;
  return box.value;
}

function checkHostPolicy(
  req: Record<string, unknown>,
  messages: Record<string, string>,
  fallback: string,
): void {
  const out = evalHostPolicy<{ verdict: string }>(req);
  const bad = out.verdict !== 'admitted' && failType(messages[out.verdict] || fallback);
  void bad;
}

function decodeCommandObject(record: Record<string, unknown>): IosCommandWire {
  const hasParams = Object.prototype.hasOwnProperty.call(record, 'params');
  const control = (hasParams && checkControlPayload(record.params, 'command.params')) || { hasControlKey: false, message: '' };
  const commandType = asRawString(record, 'commandType');
  checkHostPolicy(
    {
      op: 'validate-host-command',
      commandType: asTrimmedString(record, 'commandType'),
      commandId: asTrimmedString(record, 'commandId'),
      correlationId: asTrimmedString(record, 'correlationId'),
      hasParams,
      hasControlKey: control.hasControlKey,
      generation: asGeneration(record),
    },
    {
      'empty-command-type': 'command.commandType must be non-empty',
      'unknown-command': 'unknown command: ' + commandType,
      'empty-command-id': 'command.commandId must be non-empty',
      'empty-correlation-id': 'command.correlationId must be non-empty',
      'missing-params': 'command.params is required',
      'control-field-rejected': control.message,
      'invalid-generation': 'command.generation must be a positive integer',
    },
    'invalid command',
  );
  return {
    commandType,
    commandId: asRawString(record, 'commandId'),
    correlationId: asRawString(record, 'correlationId'),
    params: record.params,
    generation: record.generation as number,
  };
}

export function decodeIosCommand(value: string): IosCommandWire {
  return decodeCommandObject(parseJson(value, 'command'));
}

export function encodeIosCommand(command: IosCommandWire): string {
  const record: Record<string, unknown> = {
    commandType: command.commandType,
    commandId: command.commandId,
    correlationId: command.correlationId,
    params: command.params,
    generation: command.generation,
  };
  return JSON.stringify(decodeCommandObject(record));
}

export function decodeIosEvent(value: string): IosEventWire {
  const record = parseJson(value, 'event');
  const hasPayload = Object.prototype.hasOwnProperty.call(record, 'payload');
  const control = (hasPayload && checkControlPayload(record.payload, 'event.payload')) || { hasControlKey: false, message: '' };
  const correlationId = record.correlationId;
  checkHostPolicy(
    {
      op: 'validate-host-event',
      eventType: asTrimmedString(record, 'eventType'),
      hasPayload,
      hasControlKey: control.hasControlKey,
      correlationIdValid: correlationId === undefined || typeof correlationId === 'string',
      generation: asGeneration(record),
    },
    {
      'empty-event-type': 'event.eventType must be non-empty',
      'missing-payload': 'event.payload is required',
      'control-field-rejected': control.message,
      'invalid-correlation-id': 'event.correlationId must be a string',
      'invalid-generation': 'event.generation must be a positive integer',
    },
    'invalid event',
  );
  return {
    eventType: asRawString(record, 'eventType'),
    correlationId: correlationId as string | undefined,
    payload: record.payload,
    generation: record.generation as number,
  };
}

export function decodeIosSnapshot(value: string): IosSnapshotWire {
  const record = parseJson(value, 'snapshot');
  const hasObjectData = Object.prototype.hasOwnProperty.call(record, 'data') && isRecord(record.data);
  const control = (hasObjectData && checkControlPayload(record.data, 'snapshot.data')) || { hasControlKey: false, message: '' };
  const req: Record<string, unknown> = {
    op: 'validate-host-snapshot',
    revision: -1,
    hasObjectData,
    hasControlKey: control.hasControlKey,
    generation: asGeneration(record),
  };
  const setRev = Number.isSafeInteger(record.revision) && Object.assign(req, { revision: record.revision });
  void setRev;
  checkHostPolicy(
    req,
    {
      'invalid-revision': 'snapshot.revision must be non-negative',
      'invalid-data': 'snapshot.data must be an object',
      'control-field-rejected': control.message,
      'invalid-generation': 'snapshot.generation must be a positive integer',
    },
    'invalid snapshot',
  );
  return {
    revision: record.revision as number,
    generation: record.generation as number,
    data: record.data as Record<string, unknown>,
  };
}

export type IosLifecycleSignal = 'foreground-resume' | 'background-entered';

export function isIosLifecycleSignal(value: unknown): value is IosLifecycleSignal {
  const out = evalHostPolicy<{ isSignal: boolean }>({
    op: 'is-host-lifecycle-signal',
    value: (typeof value === 'string' && value) || '',
  });
  return out.isSignal;
}

function enforceGeneration(
  verdict: string,
  incomingGeneration: number,
  currentGeneration: number,
  staleLabel: string,
): void {
  const stale = verdict === 'stale-generation' && failError(staleLabel + ' ' + incomingGeneration + ' < current ' + currentGeneration);
  const mismatch = verdict === 'identity-mismatch' && failError('command result identity mismatch');
  void stale;
  void mismatch;
}

export class IosHostGateway implements RuntimeGateway {
  #generation = 0;
  readonly #listeners = new Set<IosEventListenerFn>();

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
    const out = evalHostPolicy<{ verdict: string }>({
      op: 'check-host-generation',
      currentGeneration: this.#generation,
      expectedGeneration: generation,
      incomingGeneration: result.generation,
      commandIdMatches: result.commandId === command.commandId,
      requireExactMatch: true,
    });
    enforceGeneration(out.verdict, result.generation, this.#generation, 'stale generation');
    this.#generation = result.generation;
    return result.outcome as ControlOutcome<R>;
  }

  subscribe(listener: IosEventListenerFn): Disposable {
    this.#listeners.add(listener);
    const listeners = this.#listeners;
    function dispose() {
      listeners.delete(listener);
    }
    return { dispose };
  }

  async readSnapshot(): Promise<IosSnapshotWire> {
    const snapshot = decodeIosSnapshot(JSON.stringify(await this.transport.readSnapshot()));
    const out = evalHostPolicy<{ verdict: string }>({
      op: 'check-host-generation',
      currentGeneration: this.#generation,
      expectedGeneration: snapshot.generation,
      incomingGeneration: snapshot.generation,
      commandIdMatches: true,
      requireExactMatch: false,
    });
    enforceGeneration(out.verdict, snapshot.generation, this.#generation, 'stale snapshot generation');
    this.#generation = snapshot.generation;
    return snapshot;
  }

  async openDataStream(request: DataStreamRequest): Promise<DataStreamHandle> {
    const fn = this.transport.openDataStream;
    const missing = !fn && failError('iOS data stream transport is not configured: ' + request.channelId);
    void missing;
    return fn!(request);
  }

  async acceptEvent(value: string): Promise<unknown> {
    const event = decodeIosEvent(value);
    const out = evalHostPolicy<{ verdict: string }>({
      op: 'check-host-generation',
      currentGeneration: this.#generation,
      expectedGeneration: event.generation,
      incomingGeneration: event.generation,
      commandIdMatches: true,
      requireExactMatch: false,
    });
    enforceGeneration(out.verdict, event.generation, this.#generation, 'stale generation');
    this.#generation = event.generation;
    function notifyListener(listener: IosEventListenerFn) {
      listener(event);
    }
    Array.from(this.#listeners).forEach(notifyListener);
    return event.payload;
  }

  currentGeneration(): number {
    return this.#generation;
  }
}
