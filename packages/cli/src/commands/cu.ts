import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { resolveRemoteTarget } from './remote-ops.js';
import { hasHelp, writeLine, type MainContext } from './cli-context.js';

export const CU_HELP = `用法：
  zterm cu status <slot|--device <nameOrId>> [--json]
  zterm cu targets <slot|--device <nameOrId>> [--json]
  zterm cu screenshot <slot|--device <nameOrId>> [--display <id>] [--window <id>] [--pid <pid>] [--max-edge <px>] [--quality <20-100>] [--format jpeg|png] [--with-tree] [--out <path>] [--json]
  zterm cu tree <slot|--device <nameOrId>> [--pid <pid>] [--window <id>] [--max-depth <n>] [--max-nodes <n>] [--json]
  zterm cu claim <slot|--device <nameOrId>> [--mode control|read-only] [--requester <name>] [--reason <text>] [--scope <text>] [--ttl <ms>] [--json]
  zterm cu act <slot|--device <nameOrId>> <action|batch> [选项] [--lease <id>] [--epoch <n>] [--json]
  zterm cu handoff <slot|--device <nameOrId>> [--reason <text>] [--json]
  zterm cu release <slot|--device <nameOrId>> [--json]
  zterm cu stop <slot|--device <nameOrId>> [--reason <text>] [--json]
  zterm cu config <slot|--device <nameOrId>> [--enable|--disable] [--unattended allow_silent|allow_read_only|require_prompt|deny] [--idle-threshold <secs>] [--prompt-timeout <secs>] [--json]

说明：
  - status / targets / screenshot / tree 属于非侵入只读观察，不弹审批窗、不抢焦点、不触发隐私屏。
  - claim / act 属于远端操作：若目标机 30 分钟内有真实人类鼠标或键盘操作（或存在活跃人类串流），强制在目标机弹窗确认；否则按目标机默认 unattendedPolicy 处理。
  - 随时可通过目标机真实键鼠移动/点击/按键、状态浮条按钮或 zterm cu stop --device <host> 强制终止接管。
`;

export interface StoredCuLease {
  readonly leaseId: string;
  readonly epoch: number;
  readonly mode: string;
  readonly grantedVia?: string;
  readonly expiresAtMs?: number;
}

type CuLeaseMap = Record<string, StoredCuLease>;

export function defaultCuLeaseFilePath(): string {
  return join(homedir(), '.zterm', 'cu-leases.json');
}

function readLeaseMap(filePath: string): CuLeaseMap {
  try {
    const raw = readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as CuLeaseMap) : {};
  } catch {
    return {};
  }
}

function writeLeaseMap(filePath: string, map: CuLeaseMap): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(map, null, 2)}\n`, { mode: 0o600 });
}

export function loadStoredLease(deviceKey: string, filePath = defaultCuLeaseFilePath()): StoredCuLease | undefined {
  return readLeaseMap(filePath)[deviceKey];
}

export function saveStoredLease(
  deviceKey: string,
  lease: StoredCuLease,
  filePath = defaultCuLeaseFilePath(),
): void {
  const map = readLeaseMap(filePath);
  map[deviceKey] = lease;
  writeLeaseMap(filePath, map);
}

export function clearStoredLease(deviceKey: string, filePath = defaultCuLeaseFilePath()): void {
  const map = readLeaseMap(filePath);
  delete map[deviceKey];
  writeLeaseMap(filePath, map);
}

interface ParsedCuArgs {
  readonly subcommand: string;
  readonly slot?: number;
  readonly device?: string;
  readonly json: boolean;
  readonly flags: Map<string, string | boolean>;
  readonly positionals: string[];
}

const VALUE_FLAGS = new Set([
  '--device',
  '--display',
  '--window',
  '--pid',
  '--max-edge',
  '--quality',
  '--format',
  '--max-depth',
  '--max-nodes',
  '--out',
  '--mode',
  '--requester',
  '--reason',
  '--scope',
  '--ttl',
  '--lease',
  '--epoch',
  '--batch',
  '--action',
  '--kind',
  '--ref',
  '--snapshot-rev',
  '--value',
  '--x',
  '--y',
  '--to-x',
  '--to-y',
  '--space',
  '--logical-x',
  '--logical-y',
  '--logical-w',
  '--logical-h',
  '--image-w',
  '--image-h',
  '--button',
  '--dx',
  '--dy',
  '--unit',
  '--text',
  '--code',
  '--key',
  '--ms',
  '--unattended',
  '--idle-threshold',
  '--prompt-timeout',
]);

export function parseCuArgs(rawArgs: readonly string[]): ParsedCuArgs | { error: string } {
  const subcommand = rawArgs[0] ?? '';
  if (!subcommand) {
    return { error: '请指定 cu 子命令（status / targets / screenshot / tree / claim / act / handoff / release / stop / config）。' };
  }
  const flags = new Map<string, string | boolean>();
  const positionals: string[] = [];
  let device: string | undefined;
  let slot: number | undefined;
  let json = false;

  for (let i = 1; i < rawArgs.length; i += 1) {
    const token = rawArgs[i]!;
    if (token === '--json') {
      json = true;
      continue;
    }
    if (token === '--device') {
      const val = rawArgs[i + 1];
      if (!val || val.startsWith('--')) return { error: '--device 需要提供设备名或 deviceId。' };
      device = val;
      i += 1;
      continue;
    }
    if (VALUE_FLAGS.has(token)) {
      const val = rawArgs[i + 1];
      if (val === undefined) return { error: `${token} 需要提供参数值。` };
      flags.set(token, val);
      i += 1;
      continue;
    }
    if (token.startsWith('--')) {
      flags.set(token, true);
      continue;
    }
    if (slot === undefined && device === undefined && /^\d+$/.test(token)) {
      slot = Number(token);
      continue;
    }
    positionals.push(token);
  }
  return { subcommand, slot, device, json, flags, positionals };
}

function getNumFlag(flags: Map<string, string | boolean>, name: string): number | undefined {
  const raw = flags.get(name);
  if (typeof raw !== 'string') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function getStrFlag(flags: Map<string, string | boolean>, name: string): string | undefined {
  const raw = flags.get(name);
  return typeof raw === 'string' ? raw : undefined;
}

function emitOutput(context: MainContext, jsonMode: boolean, payload: unknown, humanText?: string): void {
  if (jsonMode) {
    writeLine(context.stdout, JSON.stringify(payload, null, 2));
    return;
  }
  writeLine(context.stdout, humanText ?? JSON.stringify(payload, null, 2));
}

export interface MediaTargetMessage {
  type: string;
  requestId?: string;
  payload?: Record<string, unknown>;
}

interface CuConnectionLike {
  onEvent(listener: (event: { type: string; requestId?: string; message?: unknown }) => void): () => void;
  sendTargetMessage(message: unknown, requestId?: string): void;
  close(): void;
}

export async function sendMediaRequest(
  connection: CuConnectionLike,
  msgType: string,
  payload: Record<string, unknown>,
  expectedReplyTypes: readonly string[],
  timeoutMs: number,
  signal: AbortSignal,
): Promise<MediaTargetMessage> {
  const requestId = `cu-${randomUUID()}`;
  const fullPayload = { ...payload, requestId };
  return new Promise<MediaTargetMessage>((resolvePromise, rejectPromise) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsubscribe();
      signal.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => finish(() => rejectPromise(new Error('操作已取消')));
    const timer = setTimeout(() => {
      finish(() => rejectPromise(new Error(`远端请求超时（${msgType}, ${timeoutMs}ms）`)));
    }, timeoutMs);
    const unsubscribe = connection.onEvent((event) => {
      if (event.type !== 'target-message' || !event.message || typeof event.message !== 'object') {
        return;
      }
      const msg = event.message as MediaTargetMessage;
      const msgReqId =
        event.requestId
        || msg.requestId
        || (typeof msg.payload?.requestId === 'string' ? msg.payload.requestId : undefined);
      if (msgReqId && msgReqId !== requestId) {
        return;
      }
      if (msg.type === 'remote-window-error' || msg.type === 'error') {
        finish(() => resolvePromise(msg));
        return;
      }
      if (expectedReplyTypes.includes(msg.type)) {
        finish(() => resolvePromise(msg));
      }
    });
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      connection.sendTargetMessage({ type: msgType, requestId, payload: fullPayload }, requestId);
    } catch (error) {
      finish(() => rejectPromise(error instanceof Error ? error : new Error(String(error))));
    }
  });
}

function buildActionStep(parsed: ParsedCuArgs): Record<string, unknown> | { error: string } {
  const kind = (getStrFlag(parsed.flags, '--kind') || getStrFlag(parsed.flags, '--action') || parsed.positionals[0] || '').toLowerCase();
  if (!kind) {
    return { error: '请指定动作类型（press / set-value / show-menu / focus / raise / confirm / click / double-click / right-click / move / drag / scroll / type / key / hotkey / sleep / batch）。' };
  }
  const space = getStrFlag(parsed.flags, '--space') ?? 'screen';
  const coordBase: Record<string, unknown> = {
    space,
    ...(getNumFlag(parsed.flags, '--logical-x') !== undefined ? { logicalX: getNumFlag(parsed.flags, '--logical-x') } : {}),
    ...(getNumFlag(parsed.flags, '--logical-y') !== undefined ? { logicalY: getNumFlag(parsed.flags, '--logical-y') } : {}),
    ...(getNumFlag(parsed.flags, '--logical-w') !== undefined ? { logicalWidth: getNumFlag(parsed.flags, '--logical-w') } : {}),
    ...(getNumFlag(parsed.flags, '--logical-h') !== undefined ? { logicalHeight: getNumFlag(parsed.flags, '--logical-h') } : {}),
    ...(getNumFlag(parsed.flags, '--image-w') !== undefined ? { imageWidth: getNumFlag(parsed.flags, '--image-w') } : {}),
    ...(getNumFlag(parsed.flags, '--image-h') !== undefined ? { imageHeight: getNumFlag(parsed.flags, '--image-h') } : {}),
  };
  if (kind === 'drag') {
    return {
      kind,
      from: { ...coordBase, x: getNumFlag(parsed.flags, '--x') ?? 0, y: getNumFlag(parsed.flags, '--y') ?? 0 },
      to: { ...coordBase, x: getNumFlag(parsed.flags, '--to-x') ?? 0, y: getNumFlag(parsed.flags, '--to-y') ?? 0 },
    };
  }
  return {
    kind,
    ...coordBase,
    ...(getStrFlag(parsed.flags, '--ref') !== undefined ? { ref: getStrFlag(parsed.flags, '--ref') } : {}),
    ...(getNumFlag(parsed.flags, '--snapshot-rev') !== undefined ? { snapshotRev: getNumFlag(parsed.flags, '--snapshot-rev') } : {}),
    ...(getStrFlag(parsed.flags, '--value') !== undefined ? { value: getStrFlag(parsed.flags, '--value') } : {}),
    ...(getNumFlag(parsed.flags, '--x') !== undefined ? { x: getNumFlag(parsed.flags, '--x') } : {}),
    ...(getNumFlag(parsed.flags, '--y') !== undefined ? { y: getNumFlag(parsed.flags, '--y') } : {}),
    ...(getStrFlag(parsed.flags, '--button') !== undefined ? { button: getStrFlag(parsed.flags, '--button') } : {}),
    ...(getNumFlag(parsed.flags, '--dx') !== undefined ? { deltaX: getNumFlag(parsed.flags, '--dx') } : {}),
    ...(getNumFlag(parsed.flags, '--dy') !== undefined ? { deltaY: getNumFlag(parsed.flags, '--dy') } : {}),
    ...(getStrFlag(parsed.flags, '--unit') !== undefined ? { unit: getStrFlag(parsed.flags, '--unit') } : {}),
    ...(getStrFlag(parsed.flags, '--text') !== undefined ? { text: getStrFlag(parsed.flags, '--text') } : {}),
    ...(getStrFlag(parsed.flags, '--code') !== undefined ? { code: getStrFlag(parsed.flags, '--code') } : {}),
    ...(getStrFlag(parsed.flags, '--key') !== undefined ? { key: getStrFlag(parsed.flags, '--key') } : {}),
    ...(parsed.flags.has('--shift') ? { shift: true } : {}),
    ...(parsed.flags.has('--alt') ? { alt: true } : {}),
    ...(parsed.flags.has('--ctrl') ? { ctrl: true } : {}),
    ...(parsed.flags.has('--meta') ? { meta: true } : {}),
    ...(getNumFlag(parsed.flags, '--ms') !== undefined ? { ms: getNumFlag(parsed.flags, '--ms') } : {}),
  };
}

export async function runCuCommand(args: string[], context: MainContext): Promise<number> {
  if (hasHelp(args) || args.length === 0) {
    writeLine(context.stdout, CU_HELP);
    return 0;
  }
  const parsed = parseCuArgs(args);
  if ('error' in parsed) {
    writeLine(context.stderr, parsed.error);
    return 2;
  }
  const resolved = await resolveRemoteTarget({ slot: parsed.slot, device: parsed.device }, context);
  if ('errorExitCode' in resolved) {
    return resolved.errorExitCode;
  }
  const deviceKey = `${resolved.server.deviceId}:${resolved.server.daemonHostId}`;
  const connection = (await context.connectionFactory(
    resolved.account,
    { deviceId: resolved.server.deviceId, daemonHostId: resolved.server.daemonHostId },
    context.signal,
  )) as unknown as CuConnectionLike;

  try {
    const sub = parsed.subcommand;
    if (sub === 'status') {
      const resp = await sendMediaRequest(connection, 'remote-cu-status-request', {}, ['remote-cu-status-response'], 15_000, context.signal);
      emitOutput(context, parsed.json, resp.payload ?? resp);
      return resp.payload?.ok === true ? 0 : 1;
    }
    if (sub === 'targets') {
      const resp = await sendMediaRequest(connection, 'remote-window-targets-request', {}, ['remote-window-targets-response'], 15_000, context.signal);
      emitOutput(context, parsed.json, resp.payload ?? resp);
      return resp.type === 'remote-window-targets-response' ? 0 : 1;
    }
    if (sub === 'tree') {
      const resp = await sendMediaRequest(
        connection,
        'remote-cu-tree-request',
        {
          ...(getNumFlag(parsed.flags, '--pid') !== undefined ? { pid: getNumFlag(parsed.flags, '--pid') } : {}),
          ...(getNumFlag(parsed.flags, '--window') !== undefined ? { windowId: getNumFlag(parsed.flags, '--window') } : {}),
          ...(getNumFlag(parsed.flags, '--max-depth') !== undefined ? { maxDepth: getNumFlag(parsed.flags, '--max-depth') } : {}),
          ...(getNumFlag(parsed.flags, '--max-nodes') !== undefined ? { maxNodes: getNumFlag(parsed.flags, '--max-nodes') } : {}),
        },
        ['remote-cu-tree-response'],
        20_000,
        context.signal,
      );
      emitOutput(context, parsed.json, resp.payload ?? resp);
      return resp.payload?.ok === true ? 0 : 1;
    }
    if (sub === 'screenshot') {
      const format = getStrFlag(parsed.flags, '--format') ?? 'jpeg';
      const resp = await sendMediaRequest(
        connection,
        'remote-cu-screenshot-request',
        {
          displayId: getNumFlag(parsed.flags, '--display') ?? 0,
          windowId: getNumFlag(parsed.flags, '--window') ?? 0,
          ...(getNumFlag(parsed.flags, '--pid') !== undefined ? { pid: getNumFlag(parsed.flags, '--pid') } : {}),
          maxEdge: getNumFlag(parsed.flags, '--max-edge') ?? 1280,
          quality: getNumFlag(parsed.flags, '--quality') ?? 80,
          format,
          withTree: Boolean(parsed.flags.get('--with-tree')),
          ...(getNumFlag(parsed.flags, '--max-depth') !== undefined ? { maxDepth: getNumFlag(parsed.flags, '--max-depth') } : {}),
          ...(getNumFlag(parsed.flags, '--max-nodes') !== undefined ? { maxNodes: getNumFlag(parsed.flags, '--max-nodes') } : {}),
        },
        ['remote-cu-screenshot-response'],
        30_000,
        context.signal,
      );
      const data = (resp.payload ?? {}) as Record<string, unknown>;
      if (data.ok !== true || typeof data.base64 !== 'string') {
        emitOutput(context, parsed.json, data);
        return 1;
      }
      const ext = data.format === 'png' ? 'png' : 'jpg';
      const rawOut = getStrFlag(parsed.flags, '--out');
      const outPath = rawOut ? resolve(rawOut) : join(tmpdir(), `zterm-cu-${Date.now()}.${ext}`);
      mkdirSync(dirname(outPath), { recursive: true });
      const buf = Buffer.from(data.base64, 'base64');
      writeFileSync(outPath, buf);
      const { base64: _dropped, ...meta } = data;
      const outPayload = { ...meta, outPath, byteLength: buf.byteLength };
      emitOutput(context, parsed.json, outPayload, `${outPath} (${String(meta.imageWidth)}x${String(meta.imageHeight)}, ${buf.byteLength} bytes)`);
      return 0;
    }
    if (sub === 'claim') {
      const promptWaitMs = Math.max(70_000, (getNumFlag(parsed.flags, '--ttl') ?? 120_000));
      const resp = await sendMediaRequest(
        connection,
        'remote-cu-claim-request',
        {
          mode: getStrFlag(parsed.flags, '--mode') ?? 'control',
          requester: getStrFlag(parsed.flags, '--requester') ?? 'zterm-cli',
          reason: getStrFlag(parsed.flags, '--reason') ?? '远程协助操作 macOS',
          scope: getStrFlag(parsed.flags, '--scope') ?? 'macOS Desktop',
          ...(getNumFlag(parsed.flags, '--ttl') !== undefined ? { ttlMs: getNumFlag(parsed.flags, '--ttl') } : {}),
        },
        ['remote-cu-claim-result'],
        promptWaitMs,
        context.signal,
      );
      const data = (resp.payload ?? {}) as Record<string, unknown>;
      if (data.ok === true && data.lease && typeof data.lease === 'object') {
        const l = data.lease as Record<string, unknown>;
        saveStoredLease(deviceKey, {
          leaseId: String(l.leaseId ?? ''),
          epoch: Number(l.epoch ?? 0),
          mode: String(l.mode ?? 'control'),
          grantedVia: typeof l.grantedVia === 'string' ? l.grantedVia : undefined,
          expiresAtMs: typeof l.expiresAtMs === 'number' ? l.expiresAtMs : undefined,
        });
      }
      emitOutput(context, parsed.json, data);
      return data.ok === true ? 0 : 1;
    }
    if (sub === 'act') {
      const stored = loadStoredLease(deviceKey);
      const leaseId = getStrFlag(parsed.flags, '--lease') ?? stored?.leaseId ?? '';
      const epoch = getNumFlag(parsed.flags, '--epoch') ?? stored?.epoch ?? 0;
      if (!leaseId || epoch <= 0) {
        emitOutput(context, parsed.json, { ok: false, error: 'missing_lease', hint: '请先运行 zterm cu claim --device <host>' });
        return 1;
      }
      let actions: Array<Record<string, unknown>>;
      const batchRaw = getStrFlag(parsed.flags, '--batch');
      if (batchRaw) {
        const parsedBatch = JSON.parse(batchRaw);
        actions = Array.isArray(parsedBatch) ? (parsedBatch as Array<Record<string, unknown>>) : [parsedBatch as Record<string, unknown>];
      } else {
        const step = buildActionStep(parsed);
        if ('error' in step && typeof step.error === 'string') {
          writeLine(context.stderr, step.error);
          return 2;
        }
        actions = [step];
      }
      const resp = await sendMediaRequest(
        connection,
        'remote-cu-act-request',
        { leaseId, epoch, actions },
        ['remote-cu-act-response'],
        30_000,
        context.signal,
      );
      const data = (resp.payload ?? {}) as Record<string, unknown>;
      if (data.error === 'human_reclaimed' || data.error === 'lease_expired' || data.error === 'invalid_lease') {
        clearStoredLease(deviceKey);
      }
      emitOutput(context, parsed.json, data);
      return data.ok === true ? 0 : 1;
    }
    if (sub === 'handoff') {
      const resp = await sendMediaRequest(
        connection,
        'remote-cu-handoff-request',
        { reason: getStrFlag(parsed.flags, '--reason') ?? '等待用户处理' },
        ['remote-cu-handoff-result'],
        15_000,
        context.signal,
      );
      clearStoredLease(deviceKey);
      emitOutput(context, parsed.json, resp.payload ?? resp);
      return resp.payload?.ok === true ? 0 : 1;
    }
    if (sub === 'release') {
      const resp = await sendMediaRequest(connection, 'remote-cu-release-request', {}, ['remote-cu-release-result'], 15_000, context.signal);
      clearStoredLease(deviceKey);
      emitOutput(context, parsed.json, resp.payload ?? resp);
      return resp.payload?.ok === true ? 0 : 1;
    }
    if (sub === 'stop') {
      const resp = await sendMediaRequest(
        connection,
        'remote-cu-abort-request',
        { reason: getStrFlag(parsed.flags, '--reason') ?? 'remote_stop' },
        ['remote-cu-abort-result'],
        15_000,
        context.signal,
      );
      clearStoredLease(deviceKey);
      emitOutput(context, parsed.json, resp.payload ?? resp);
      return resp.payload?.ok === true ? 0 : 1;
    }
    if (sub === 'config') {
      const cfgPayload: Record<string, unknown> = {};
      if (parsed.flags.has('--enable')) cfgPayload.enabled = true;
      if (parsed.flags.has('--disable')) cfgPayload.enabled = false;
      const unattended = getStrFlag(parsed.flags, '--unattended');
      if (unattended) cfgPayload.unattendedPolicy = unattended;
      const idle = getNumFlag(parsed.flags, '--idle-threshold');
      if (idle !== undefined) cfgPayload.humanIdleThresholdSecs = idle;
      const timeout = getNumFlag(parsed.flags, '--prompt-timeout');
      if (timeout !== undefined) cfgPayload.promptTimeoutSecs = timeout;
      const resp = await sendMediaRequest(connection, 'remote-cu-config-set', cfgPayload, ['remote-cu-config-result'], 15_000, context.signal);
      emitOutput(context, parsed.json, resp.payload ?? resp);
      return resp.payload?.ok === true ? 0 : 1;
    }
    writeLine(context.stderr, `未知 cu 子命令：${sub}\n${CU_HELP}`);
    return 2;
  } finally {
    connection.close();
  }
}
