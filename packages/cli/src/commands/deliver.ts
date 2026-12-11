import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

export interface DeliverCommandContext {
  stdout: { write: (chunk: string) => unknown };
  stderr: { write: (chunk: string) => unknown };
  env?: NodeJS.ProcessEnv;
}

const DELIVER_HELP = `用法：
  zterm deliver --file <path> [--to <device1,device2|all>] [--message <text>] [--sender <name>] [--session <name>] [--request-id <id>] [--daemon-url <url>] [--json]
  zterm deliver list [--daemon-url <url>] [--json]
  zterm deliver status <attachmentId> [--daemon-url <url>] [--json]

向一个或多个已配对终端（手机 / Mac / PC）投递文件或图片。
如果目标设备当前离线，daemon 会持久化存入离线队列（保留 48 小时）；设备上线后自动推送、同步并弹出系统通知。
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
    if (typeof cfg.port === 'number' && cfg.port > 0) port = cfg.port;
    if (!token && typeof cfg.authToken === 'string') token = cfg.authToken;
  } catch {
    // ignore missing config.json
  }

  let baseUrl = explicitUrl?.trim() || `http://127.0.0.1:${port}`;
  if (!explicitUrl) {
    try {
      const rawRt = await readFile(join(ztermDir, 'daemon-runtime.json'), 'utf8');
      const rt = JSON.parse(rawRt) as { baseUrl?: string };
      if (typeof rt.baseUrl === 'string' && rt.baseUrl.trim()) baseUrl = rt.baseUrl.trim();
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
    for (const part of val.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      if (trimmed.toLowerCase() === 'all' || trimmed === '*') return ['*'];
      if (!out.includes(trimmed)) out.push(trimmed);
    }
  }
  return out.length > 0 ? out : ['*'];
}

type DeliverSubcommandId = 'send' | 'list' | 'status';

interface DeliverParsedState {
  filePath: string;
  targetValues: string[];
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
    if (!resp.ok || !body.ok) {
      writeOut(context.stderr, `查询投递队列失败：${body.message || `HTTP ${resp.status}`}`);
      return 1;
    }
    if (state.jsonOutput) {
      writeOut(context.stdout, JSON.stringify(body, null, 2));
      return 0;
    }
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
  },
  status: async ({ state, daemon, headers, context }) => {
    if (!state.positionalId) {
      writeOut(context.stderr, `用法错误：请提供 attachmentId\n${DELIVER_HELP}`);
      return 2;
    }
    const resp = await fetch(`${daemon.baseUrl}/api/v1/deliveries/${encodeURIComponent(state.positionalId)}`, { headers });
    const body = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` })) as Record<string, unknown>;
    if (!resp.ok || !body.ok) {
      writeOut(context.stderr, `查询投递状态失败：${String(body.message || `HTTP ${resp.status}`)}`);
      return 1;
    }
    writeOut(context.stdout, JSON.stringify(body, null, 2));
    return 0;
  },
  send: async ({ state, daemon, headers, context }) => {
    const effectivePath = state.filePath || state.positionalId;
    if (!effectivePath) {
      writeOut(context.stderr, `用法错误：缺少 --file <path>\n${DELIVER_HELP}`);
      return 2;
    }
    const absPath = resolve(effectivePath);
    const info = await stat(absPath).catch(() => null);
    if (!info || !info.isFile()) {
      writeOut(context.stderr, `文件不存在或不是普通文件：${absPath}`);
      return 1;
    }
    if (info.size <= 0) {
      writeOut(context.stderr, `无法投递空文件（0 字节）：${absPath}`);
      return 1;
    }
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
    if (daemon.isLocal) {
      payload.filePath = absPath;
    } else {
      payload.dataBase64 = (await readFile(absPath)).toString('base64');
    }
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
    if (!resp.ok || !body.ok) {
      writeOut(context.stderr, `投递失败：${body.message || `HTTP ${resp.status}`}`);
      return 1;
    }
    if (state.jsonOutput) {
      writeOut(context.stdout, JSON.stringify(body, null, 2));
      return 0;
    }
    const onlineCount = body.onlineClients ?? 0;
    const deliveryState = onlineCount > 0
      ? `已入队并向 ${onlineCount} 个在线端触发推送`
      : '目标当前离线，已写入 daemon 持久化队列（48h 有效，上线后自动发送并通知）';
    writeOut(
      context.stdout,
      `投递成功：${body.attachmentId}\n文件：${body.delivery?.fileName ?? basename(absPath)} (${body.delivery?.bytes ?? info.size} B)\n目标：${(body.delivery?.targetDeviceIds ?? targets).join(', ')}\n状态：${deliveryState}`,
    );
    return 0;
  },
};

export async function runDeliverCommand(
  args: readonly string[],
  context: DeliverCommandContext,
): Promise<number> {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
    writeOut(context.stdout, DELIVER_HELP);
    return 0;
  }

  const mappedSub = DELIVER_INITIAL_SUBCOMMAND_TABLE[args[0]!];
  const subcommand: DeliverSubcommandId = mappedSub ?? 'send';
  const startIdx = mappedSub ? 1 : 0;

  const state: DeliverParsedState = {
    filePath: '',
    targetValues: [],
    message: '',
    senderName: '',
    sourceSession: '',
    clientRequestId: '',
    daemonUrl: '',
    jsonOutput: false,
    positionalId: '',
  };

  for (let i = startIdx; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--help' || arg === '-h') {
      writeOut(context.stdout, DELIVER_HELP);
      return 0;
    }
    if (arg === '--json') {
      state.jsonOutput = true;
      continue;
    }
    const valueSpec = DELIVER_VALUE_FLAG_TABLE.find((row) => row.flags.includes(arg));
    if (valueSpec && i + 1 < args.length) {
      valueSpec.apply(state, args[++i]!);
      continue;
    }
    if (!arg.startsWith('-') && !state.positionalId) {
      state.positionalId = arg;
      continue;
    }
    writeOut(context.stderr, `未知参数：${arg}\n${DELIVER_HELP}`);
    return 2;
  }

  const daemon = await resolveLocalDaemon(state.daemonUrl || undefined, context.env);
  const headers: Record<string, string> = daemon.token ? { Authorization: `Bearer ${daemon.token}` } : {};
  return DELIVER_SUBCOMMAND_TABLE[subcommand]({ state, daemon, headers, context });
}
