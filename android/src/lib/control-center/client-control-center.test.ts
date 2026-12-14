import { describe, expect, it, vi } from 'vitest';
import {
  createControlCommand,
  type ControlCommand,
  type ControlOutcome,
} from '@zterm/shared/terminal/control-contract';
import {
  authorizeControlCapability,
  ClientControlCenter,
  CONTROL_COMMAND_ADMISSION_ROWS,
  CONTROL_PERMISSION_ROWS,
  decideControlAdmission,
  type ClientControlCommandOwner,
  type ClientControlExecutionRequest,
} from './client-control-center';

class RecordingOwner implements ClientControlCommandOwner<unknown, unknown> {
  readonly executions: unknown[] = [];

  constructor(
    private readonly handler: (
      params: unknown,
    ) => ControlOutcome<unknown, unknown> | Promise<ControlOutcome<unknown, unknown>>,
  ) {}

  readonly ownerId = 'recording-owner';

  async execute(
    command: Readonly<ControlCommand<unknown>>,
  ): Promise<ControlOutcome<unknown, unknown>> {
    this.executions.push(command.params);
    return this.handler(command.params);
  }
}

class NeverOwner implements ClientControlCommandOwner<unknown, unknown> {
  readonly ownerId = 'never-owner';

  execute(): Promise<ControlOutcome<unknown, unknown>> {
    return new Promise(() => {});
  }
}

function request(
  commandType: string,
  params: unknown,
  capabilities: readonly string[] = [],
  idempotencyKey?: string,
): ClientControlExecutionRequest<unknown> {
  return {
    command: createControlCommand(commandType, `command-${commandType}`, `correlation-${commandType}`, params),
    subject: 'app-shell',
    capabilities,
    idempotencyKey,
  };
}

describe('client control center', () => {
  it('routes one command to exactly one owner and records an audit entry', async () => {
    const center = new ClientControlCenter();
    const owner = new RecordingOwner((params) => ({
      ok: true,
      value: { applied: (params as { value: number }).value },
    }));
    center.register('test.command', owner);

    const result = await center.execute(
      request('test.command', { value: 42 }),
    );

    expect(result).toEqual({ ok: true, value: { applied: 42 } });
    expect(owner.executions).toHaveLength(1);
    expect(center.getAuditEntries()).toMatchObject([
      {
        commandType: 'test.command',
        subject: 'app-shell',
        result: 'ok',
      },
    ]);
  });

  it('fails explicitly for unknown commands and duplicate registrations', async () => {
    const center = new ClientControlCenter();

    const unknown = await center.execute(request('missing', {}));
    expect(unknown).toEqual({
      ok: false,
      error: { code: 'unknown_command', commandType: 'missing' },
    });
    expect(center.getAuditEntries()[0]?.result).toBe('unknown');

    const owner = new RecordingOwner(() => ({ ok: true, value: undefined }));
    center.register('test.command', owner);
    expect(() => center.register('test.command', owner)).toThrow(
      /duplicate command owner/,
    );
  });

  it('denies capability-gated commands before the owner runs', async () => {
    const center = new ClientControlCenter();
    const owner = new RecordingOwner(() => ({ ok: true, value: undefined }));
    center.register('test.command', owner, 'test:capability');

    const result = await center.execute(request('test.command', {}, []));

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'capability_denied',
        commandType: 'test.command',
        requiredCapability: 'test:capability',
      },
    });
    expect(owner.executions).toHaveLength(0);
    expect(center.getAuditEntries()[0]?.result).toBe('denied');
  });

  it('routes through a passing dagpipe gate before the owner runs', async () => {
    const gate = vi.fn(async (_request: unknown) => ({ ok: true }));
    const center = new ClientControlCenter({
      dagpipeGate: async (gateRequest) => {
        await gate(gateRequest);
        return { ok: true };
      },
    });
    const owner = new RecordingOwner(() => ({ ok: true, value: { gated: true } }));
    center.register('test.command', owner);

    const result = await center.execute(request('test.command', { value: 1 }));

    expect(result).toEqual({ ok: true, value: { gated: true } });
    expect(owner.executions).toHaveLength(1);
    expect(gate).toHaveBeenCalledWith(expect.objectContaining({
      commandId: 'command-test.command',
      commandType: 'test.command',
      owner: 'recording-owner',
    }));
  });

  it('denies commands rejected by the dagpipe gate before the owner runs', async () => {
    const center = new ClientControlCenter({
      dagpipeGate: async () => ({ ok: false, error: 'dagpipe denied' }),
    });
    const owner = new RecordingOwner(() => ({ ok: true, value: undefined }));
    center.register('test.command', owner);

    const result = await center.execute(request('test.command', {}));

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'capability_denied',
        commandType: 'test.command',
        requiredCapability: 'dagpipe',
        message: 'dagpipe denied',
      },
    });
    expect(owner.executions).toHaveLength(0);
    expect(center.getAuditEntries()[0]?.result).toBe('denied');
  });

  it('projects a throwing dagpipe gate into an explicit gate_failed outcome', async () => {
    const center = new ClientControlCenter({
      dagpipeGate: async () => {
        throw new Error('native gate rejected');
      },
    });
    const owner = new RecordingOwner(() => ({ ok: true, value: undefined }));
    center.register('test.command', owner);

    const result = await center.execute(request('test.command', {}));

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'gate_failed',
        commandType: 'test.command',
        message: 'native gate rejected',
        chain: [{
          code: 'gate_failed',
          message: 'native gate rejected',
          source: 'client.control_center',
        }],
      },
    });
    expect(owner.executions).toHaveLength(0);
    expect(center.getAuditEntries()[0]?.result).toBe('error');
  });

  it('returns the first outcome for an idempotency key and never re-runs the owner', async () => {
    const center = new ClientControlCenter();
    const owner = new RecordingOwner(() => ({ ok: true, value: { first: true } }));
    center.register('test.command', owner);
    const idempotencyKey = 'test.command:1';

    const first = await center.execute(
      request('test.command', { value: 1 }, [], idempotencyKey),
    );
    const second = await center.execute(
      request('test.command', { value: 2 }, [], idempotencyKey),
    );

    expect(first).toEqual({ ok: true, value: { first: true } });
    expect(second).toEqual(first);
    expect(owner.executions).toHaveLength(1);
    expect(center.getAuditEntries().filter((entry) => entry.result === 'duplicate')).toHaveLength(1);
  });

  it('returns an explicit deadline error without waiting forever', async () => {
    const center = new ClientControlCenter();
    center.register('test.slow', new NeverOwner());

    const result = await center.execute({
      ...request('test.slow', {}),
      deadlineMs: 5,
    });

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'deadline_exceeded',
        commandType: 'test.slow',
        deadlineMs: 5,
        chain: [{
          code: 'deadline_exceeded',
          message: 'control deadline exceeded: test.slow',
          source: 'client.control_center',
        }],
      },
    });
    expect(center.getAuditEntries()[0]?.result).toBe('timeout');
  });

  it('projects owner throws into the explicit error chain', async () => {
    const center = new ClientControlCenter();
    center.register('test.throw', {
      ownerId: 'throw-owner',
      async execute() {
        throw new Error('owner exploded');
      },
    });

    await expect(center.execute(request('test.throw', {}))).resolves.toEqual({
      ok: false,
      error: {
        code: 'handler_failed',
        commandType: 'test.throw',
        message: 'owner exploded',
        chain: [{
          code: 'handler_failed',
          message: 'owner exploded',
          source: 'client.control_center',
        }],
      },
    });
  });

  it('coalesces concurrent idempotent commands and preserves one lifecycle execution', async () => {
    const center = new ClientControlCenter();
    let resolveOwner!: (outcome: ControlOutcome<unknown, unknown>) => void;
    const owner = new RecordingOwner(
      () => new Promise((resolve) => { resolveOwner = resolve; }),
    );
    center.register('test.concurrent', owner);
    const first = center.execute(request('test.concurrent', {}, [], 'same-key'));
    const second = center.execute(request('test.concurrent', { changed: true }, [], 'same-key'));
    expect(owner.executions).toHaveLength(1);
    resolveOwner({ ok: true, value: { committed: true } });
    await expect(Promise.all([first, second])).resolves.toEqual([
      { ok: true, value: { committed: true } },
      { ok: true, value: { committed: true } },
    ]);
  });

  it('rejects invalid deadlines before owner lifecycle starts', async () => {
    const center = new ClientControlCenter();
    const owner = new RecordingOwner(() => ({ ok: true, value: true }));
    center.register('test.deadline', owner);
    const result = await center.execute({
      ...request('test.deadline', {}),
      deadlineMs: -1,
    });
    expect(result.ok).toBe(false);
    expect(owner.executions).toHaveLength(0);
    if (!result.ok) {
      expect((result.error as { chain?: readonly { code: string }[] }).chain?.[0]?.code)
        .toBe('invalid_deadline');
    }
  });

  it('rejects malformed control identity before routing', async () => {
    const center = new ClientControlCenter();
    const owner = new RecordingOwner(() => ({ ok: true, value: undefined }));
    center.register('test.command', owner);

    const result = await center.execute({
      command: createControlCommand('test.command', ' ', 'correlation', {}),
      subject: 'app-shell',
      capabilities: [],
    });

    expect(result).toEqual({
      ok: false,
      error: {
        code: 'invalid_command',
        commandType: 'test.command',
        message: 'command id, correlation id, command type, and subject are required',
      },
    });
    expect(owner.executions).toHaveLength(0);
    expect(center.getAuditEntries()[0]?.result).toBe('error');
  });

  it('keeps the audit ledger bounded', async () => {
    const center = new ClientControlCenter({ maxAuditEntries: 2 });

    await center.execute(request('one', {}));
    await center.execute(request('two', {}));
    await center.execute(request('three', {}));

    expect(center.getAuditEntries()).toHaveLength(2);
    expect(center.getAuditEntries()[0]?.commandType).toBe('two');
    expect(center.getAuditEntries()[1]?.commandType).toBe('three');
  });

  it('evaluates @table:permissions and @table:decisions via shared appsdk-table-engine WASM and rejects ambiguous rows', () => {
    expect(authorizeControlCapability('', [])).toBe(true);
    expect(authorizeControlCapability('admin', ['admin'])).toBe(true);
    expect(authorizeControlCapability('admin', [])).toBe(false);

    expect(() =>
      authorizeControlCapability('admin', ['admin'], [
        ...CONTROL_PERMISSION_ROWS,
        CONTROL_PERMISSION_ROWS[1]!,
      ]),
    ).toThrow('TABLE_RULE_AMBIGUOUS');

    expect(() =>
      decideControlAdmission(
        {
          identityValid: true,
          ownerRegistered: true,
          dagpipeAllowed: true,
          capabilityAllowed: true,
          isDuplicate: false,
          deadlineValid: true,
        },
        [
          ...CONTROL_COMMAND_ADMISSION_ROWS,
          { state: 'ingress', fact: 'admitted', op: 'reject_unknown_command' },
        ],
      ),
    ).toThrow('TABLE_RULE_AMBIGUOUS');

    expect(() =>
      decideControlAdmission(
        {
          identityValid: true,
          ownerRegistered: true,
          dagpipeAllowed: true,
          capabilityAllowed: true,
          isDuplicate: false,
          deadlineValid: true,
        },
        [],
      ),
    ).toThrow('TABLE_NO_MATCH');
  });
});
