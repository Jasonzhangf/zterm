// @policy-table
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { DEFAULT_REMOTE_INBOX_DIR, uploadRemoteFile } from '../remote-transfer.js';
import { appendTransferLog } from '../transfer-log.js';
import { parseSlot, type MainContext } from './cli-context.js';
import { resolveRemoteTarget } from './remote-ops.js';

const execFileAsync = promisify(execFile);

export interface DeliverCommandContext {
  stdout: { write: (chunk: string) => unknown };
  stderr: { write: (chunk: string) => unknown };
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  store?: MainContext['store'];
  accountClient?: MainContext['accountClient'];
  connectionFactory?: MainContext['connectionFactory'];
}

const DELIVER_HELP = `用法：
  zterm deliver --file <path> [--to <device1,device2|all>] [--message <text>] [--sender <name>] [--session <name>] [--request-id <id>] [--daemon-url <url>] [--json]
  zterm deliver --file <path> --device <nameOrId> [--dir <remoteDir>] [--agent <@agentId>] [--message <text>] [--json]
  zterm deliver list [--daemon-url <url>] [--json]
  zterm deliver status <attachmentId> [--daemon-url <url>] [--json]

向一个或多个已配对终端（手机 / Mac / PC）投递文件或图片：
  - 本机/推送模式：如果目标设备（如手机）当前离线，daemon 会持久化存入离线队列（保留 48 小时）；设备上线后自动断点拉取至 Download/zterm 并弹出系统通知。
  - 跨机直传模式（--device / --slot）：通过分片断点续传直投至目标机器 ~/Downloads/zterm/；指定 --agent <@agentId> 时，额外通过 Agent Comm (acomm) 通知对应 Agent 取件。
`;

interface LocalDaemonConnection {
  baseUrl: string;
  token: string;
  isLocal: boolean;
}

async function resolveLocalDaemon(explicitUrl?: string, env?: NodeJS.ProcessEnv): Promise<LocalDaemonConnection> {
  const ztermDir = env?.ZTERM_HOME || join(homedir(), '.zterm');
  let port = 3333;
  let token = env?.ZTERM_AUTH_TOKEN || '';

  try {
    const rawCfg = await readFile(join(ztermDir, 'config.json'), 'utf8');
    const cfg = JSON.parse(rawCfg) as { port?: number; authToken?: string };
    ((typeof cfg.port === 'number' && cfg.port > 0) ? (() => { port = cfg.port; })() : undefined);
    ((!token && typeof cfg.authToken === 'string') ? (() => { token = cfg.authToken; })() : undefined);
  } catch {
    // ignore missing config.json
  }

  let baseUrl = explicitUrl?.trim() || `http://127.0.0.1:${port}`;
  for (let __policyOnce1 = (!explicitUrl) ? 1 : 0; __policyOnce1-- > 0;) {
    try {
      const rawRt = await readFile(join(ztermDir, 'daemon-runtime.json'), 'utf8');
      const rt = JSON.parse(rawRt) as { baseUrl?: string };
      ((typeof rt.baseUrl === 'string' && rt.baseUrl.trim()) ? (() => { baseUrl = rt.baseUrl.trim(); })() : undefined);
    } catch {
      // fallback to 127.0.0.1:port
    }
  }

  baseUrl = baseUrl.replace(/\/+$/, '');
  const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(baseUrl);
  return { baseUrl, token, isLocal };
}

function writeOut(stream: { write: (chunk: string) => unknown }, text: string) {
  stream.write(text.endsWith('\n') ? text : `${text}\n`);
}

function parseTargets(values: string[]): string[] {
  const out: string[] = [];
  for (const val of values) {
    __policyT1: for (const part of val.split(',')) {
      const trimmed = part.trim();
      for (let __policyOnce4 = (!trimmed) ? 1 : 0; __policyOnce4-- > 0;) { continue __policyT1; }
      for (let __policyOnce5 = (trimmed.toLowerCase() === 'all' || trimmed === '*') ? 1 : 0; __policyOnce5-- > 0;) { return ['*']; }
      ((!out.includes(trimmed)) ? (() => { out.push(trimmed); })() : undefined);
    }
  }
  return out.length > 0 ? out : ['*'];
}

type DeliverSubcommandId = 'send' | 'list' | 'status';

interface DeliverParsedState {
  filePath: string;
  targetValues: string[];
  device: string;
  slot?: number;
  remoteDir: string;
  agentId: string;
  message: string;
  senderName: string;
  sourceSession: string;
  clientRequestId: string;
  daemonUrl: string;
  jsonOutput: boolean;
  positionalId: string;
}

const DELIVER_VALUE_FLAG_TABLE: ReadonlyArray<{
  readonly flags: readonly string[];
  readonly apply: (state: DeliverParsedState, value: string) => void;
}> = [
  { flags: ['--file', '-f'], apply: (s, v) => { s.filePath = v; } },
  { flags: ['--to', '--target', '--target-device', '-t'], apply: (s, v) => { s.targetValues.push(v); } },
  { flags: ['--device', '-d'], apply: (s, v) => { s.device = v; } },
  { flags: ['--slot'], apply: (s, v) => { s.slot = parseSlot(v); } },
  { flags: ['--dir'], apply: (s, v) => { s.remoteDir = v; } },
  { flags: ['--agent', '-a'], apply: (s, v) => { s.agentId = v; } },
  { flags: ['--message', '-m'], apply: (s, v) => { s.message = v; } },
  { flags: ['--sender'], apply: (s, v) => { s.senderName = v; } },
  { flags: ['--session'], apply: (s, v) => { s.sourceSession = v; } },
  { flags: ['--request-id', '--client-request-id'], apply: (s, v) => { s.clientRequestId = v; } },
  { flags: ['--daemon-url'], apply: (s, v) => { s.daemonUrl = v; } },
];

const DELIVER_INITIAL_SUBCOMMAND_TABLE: Readonly<Record<string, DeliverSubcommandId>> = {
  list: 'list',
  ls: 'list',
  status: 'status',
};

interface DeliverActionContext {
  readonly state: DeliverParsedState;
  readonly daemon: LocalDaemonConnection;
  readonly headers: Record<string, string>;
  readonly context: DeliverCommandContext;
}

export const DELIVER_SUBCOMMAND_TABLE: Readonly<
  Record<DeliverSubcommandId, (ctx: DeliverActionContext) => Promise<number>>
> = {
  list: async ({ state, daemon, headers, context }) => {
const resp = await fetch(`${daemon.baseUrl}/api/v1/deliveries`, { headers });
const body = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` })) as {
      ok?: boolean;
      message?: string;
      onlineClients?: number;
      deliveries?: Array<{
        attachmentId: string;
        fileName: string;
        bytes: number;
        status: string;
        targetDeviceIds: string[];
        ackedDevices: string[];
        createdAt: string;
      }>;
    };
return (!resp.ok || !body.ok) ? (() => {
      writeOut(context.stderr, `查询投递队列失败：${body.message || `HTTP ${resp.status}`}`);
      return 1;
    })() : (state.jsonOutput) ? (() => {
      writeOut(context.stdout, JSON.stringify(body, null, 2));
      return 0;
    })() : (async () => {
const items = body.deliveries || [];
writeOut(context.stdout, `在线客户端：${body.onlineClients ?? 0} · 队列记录：${items.length}`);
for (const item of items) {
      const ackInfo = item.ackedDevices.length > 0 ? `已签收(${item.ackedDevices.join(',')})` : '待上线投递';
      writeOut(
        context.stdout,
        `- ${item.attachmentId}  [${item.status}/${ackInfo}]  ${item.fileName} (${item.bytes} B) -> ${item.targetDeviceIds.join(',')}  ${item.createdAt}`,
      );
    }
return 0;
})();
},
  status: async ({ state, daemon, headers, context }) => {
return (!state.positionalId) ? (() => {
      writeOut(context.stderr, `用法错误：请提供 attachmentId\n${DELIVER_HELP}`);
      return 2;
    })() : (async () => {
const resp = await fetch(`${daemon.baseUrl}/api/v1/deliveries/${encodeURIComponent(state.positionalId)}`, { headers });
const body = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` })) as Record<string, unknown>;
return (!resp.ok || !body.ok) ? (() => {
      writeOut(context.stderr, `查询投递状态失败：${String(body.message || `HTTP ${resp.status}`)}`);
      return 1;
    })() : (async () => {
writeOut(context.stdout, JSON.stringify(body, null, 2));
return 0;
})();
})();
},
  send: async ({ state, daemon, headers, context }) => {
const effectivePath = state.filePath || state.positionalId;
return (!effectivePath) ? (() => {
      writeOut(context.stderr, `用法错误：缺少 --file <path>\n${DELIVER_HELP}`);
      return 2;
    })() : (async () => {
const absPath = resolve(effectivePath);
const info = await stat(absPath).catch(() => null);
return (!info || !info.isFile()) ? (() => {
      writeOut(context.stderr, `文件不存在或不是普通文件：${absPath}`);
      return 1;
    })() : (info.size <= 0) ? (() => {
      writeOut(context.stderr, `无法投递空文件（0 字节）：${absPath}`);
      return 1;
    })() : (state.device || state.slot !== undefined) ? (async () => {
return (!context.store || !context.accountClient || !context.connectionFactory) ? (() => {
        writeOut(context.stderr, '缺少 ZTerm 连接上下文，无法跨机投递。');
        return 1;
      })() : (async () => {
const resolved = await resolveRemoteTarget(
        state.slot !== undefined ? { slot: state.slot } : { device: state.device },
        context as MainContext,
      );
return ('errorExitCode' in resolved) ? (() => { return resolved.errorExitCode; })() : (async () => {
const conn = await context.connectionFactory!(
        resolved.account,
        {
          deviceId: resolved.server.deviceId,
          daemonHostId: resolved.server.daemonHostId,
        },
        context.signal,
      );
let uploaded;
try {
        uploaded = await uploadRemoteFile({
          connection: conn,
          localPath: absPath,
          remoteDir: state.remoteDir || DEFAULT_REMOTE_INBOX_DIR,
          fileName: basename(absPath),
          resume: true,
          logContext: { op: 'deliver', target: resolved.server.deviceId, env: context.env },
          signal: context.signal,
        });
      } finally {
        conn.close('deliver-upload-complete');
      }
let agentNotified = false;
let agentNotice = '';
for (let __policyOnce7 = (state.agentId) ? 1 : 0; __policyOnce7-- > 0;) {
        const targetAgent = state.agentId.startsWith('@') ? state.agentId : `@${state.agentId}`;
        const noteText = state.message
          ? `${state.message}\n文件已投递到：${uploaded.remotePath} (${uploaded.bytes} B, sha256:${uploaded.sha256})`
          : `收到投递文件：${uploaded.remotePath} (${uploaded.bytes} B, sha256:${uploaded.sha256})`;
        try {
          await execFileAsync('acomm', [
            'send',
            '--to',
            targetAgent,
            '--file-path',
            uploaded.remotePath,
            '--file-name',
            basename(absPath),
            '--content',
            noteText,
          ]);
          agentNotified = true;
        } catch (err) {
          agentNotice = err instanceof Error ? err.message : String(err);
        }
        await appendTransferLog({
          op: 'deliver',
          status: agentNotified ? 'completed' : 'failed',
          target: resolved.server.deviceId,
          requestId: uploaded.requestId,
          localPath: absPath,
          remotePath: uploaded.remotePath,
          bytes: uploaded.bytes,
          resumedBytes: uploaded.resumedBytes,
          transferredBytes: uploaded.transferredBytes,
          sha256: uploaded.sha256,
          elapsedMs: uploaded.elapsedMs,
          agent: state.agentId,
          agentNotified,
          ...(agentNotice ? { error: agentNotice } : {}),
        }, context.env);
      }
return (state.jsonOutput) ? (() => {
        writeOut(context.stdout, JSON.stringify({
          ok: true,
          mode: state.agentId ? 'agent' : 'file',
          device: resolved.server.deviceId,
          ...uploaded,
          ...(state.agentId ? { agent: state.agentId, agentNotified, ...(agentNotice ? { agentNotice } : {}) } : {}),
        }, null, 2));
        return 0;
      })() : (async () => {
const agentLine = state.agentId
        ? `\nAgent 投递：${state.agentId} (${agentNotified ? '已通过 acomm 通知' : `acomm 通知失败: ${agentNotice}`})`
        : '';
writeOut(
        context.stdout,
        `跨机投递完成：${uploaded.remotePath} (${uploaded.bytes} B，续传 ${uploaded.resumedBytes} B)${agentLine}`,
      );
return 0;
})();
})();
})();
})() : (async () => {
const targets = parseTargets(state.targetValues);
const payload: Record<string, unknown> = {
      fileName: basename(absPath),
      targetDeviceIds: targets,
      senderAgentId: 'zterm-cli',
      senderName: state.senderName || 'zterm CLI',
      ...(state.sourceSession ? { sourceSession: state.sourceSession } : {}),
      ...(state.message ? { message: state.message } : {}),
      ...(state.clientRequestId ? { clientRequestId: state.clientRequestId } : {}),
    };
for (const __policyCond8 of [(daemon.isLocal)]) { for (let __policyOnce8 = __policyCond8 ? 1 : 0; __policyOnce8-- > 0;) {
      payload.filePath = absPath;
    } for (let __policyElse8 = __policyCond8 ? 0 : 1; __policyElse8-- > 0;) {
      payload.dataBase64 = (await readFile(absPath)).toString('base64');
    } }
const resp = await fetch(`${daemon.baseUrl}/api/v1/deliveries`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
const body = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` })) as {
      ok?: boolean;
      message?: string;
      attachmentId?: string;
      onlineClients?: number;
      delivery?: { fileName: string; bytes: number; targetDeviceIds: string[] };
    };
return (!resp.ok || !body.ok) ? (() => {
      writeOut(context.stderr, `投递失败：${body.message || `HTTP ${resp.status}`}`);
      return 1;
    })() : (state.jsonOutput) ? (() => {
      writeOut(context.stdout, JSON.stringify(body, null, 2));
      return 0;
    })() : (async () => {
const onlineCount = body.onlineClients ?? 0;
const deliveryState = onlineCount > 0
      ? `已入队并向 ${onlineCount} 个在线端触发推送`
      : '目标当前离线，已写入 daemon 持久化队列（48h 有效，上线后自动发送并通知）';
writeOut(
      context.stdout,
      `投递成功：${body.attachmentId}\n文件：${body.delivery?.fileName ?? basename(absPath)} (${body.delivery?.bytes ?? info.size} B)\n目标：${(body.delivery?.targetDeviceIds ?? targets).join(', ')}\n状态：${deliveryState}`,
    );
return 0;
})();
})();
})();
},
};

export async function runDeliverCommand(
  args: readonly string[],
  context: DeliverCommandContext,
): Promise<number> {
return (args.length === 0 || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') ? (() => {
    writeOut(context.stdout, DELIVER_HELP);
    return 0;
  })() : (async () => {
const mappedSub = DELIVER_INITIAL_SUBCOMMAND_TABLE[args[0]!];
const subcommand: DeliverSubcommandId = mappedSub ?? 'send';
const startIdx = mappedSub ? 1 : 0;
const state: DeliverParsedState = {
    filePath: '',
    targetValues: [],
    device: '',
    remoteDir: '',
    agentId: '',
    message: '',
    senderName: '',
    sourceSession: '',
    clientRequestId: '',
    daemonUrl: '',
    jsonOutput: false,
    positionalId: '',
  };
__policyT2: for (let i = startIdx; i < args.length; i += 1) {
    const arg = args[i]!;
    for (let __policyOnce9 = (arg === '--help' || arg === '-h') ? 1 : 0; __policyOnce9-- > 0;) {
      writeOut(context.stdout, DELIVER_HELP);
      return 0;
    }
    for (let __policyOnce10 = (arg === '--json') ? 1 : 0; __policyOnce10-- > 0;) {
      state.jsonOutput = true;
      continue __policyT2;
    }
    const valueSpec = DELIVER_VALUE_FLAG_TABLE.find((row) => row.flags.includes(arg));
    for (let __policyOnce11 = (valueSpec && i + 1 < args.length) ? 1 : 0; __policyOnce11-- > 0;) {
      valueSpec!.apply(state, args[++i]!);
      continue __policyT2;
    }
    for (let __policyOnce12 = (!arg.startsWith('-') && !state.positionalId) ? 1 : 0; __policyOnce12-- > 0;) {
      state.positionalId = arg;
      continue __policyT2;
    }
    writeOut(context.stderr, `未知参数：${arg}\n${DELIVER_HELP}`);
    return 2;
  }
const daemon = await resolveLocalDaemon(state.daemonUrl || undefined, context.env);
const headers: Record<string, string> = daemon.token ? { Authorization: `Bearer ${daemon.token}` } : {};
return DELIVER_SUBCOMMAND_TABLE[subcommand]({ state, daemon, headers, context });
})();
}
