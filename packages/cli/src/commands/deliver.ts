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
      if (typeof rt.baseUrl === 'string' && rt.baseUrl.trim()) {
        baseUrl = rt.baseUrl.trim();
      }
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
      if (trimmed.toLowerCase() === 'all' || trimmed === '*') {
        return ['*'];
      }
      if (!out.includes(trimmed)) {
        out.push(trimmed);
      }
    }
  }
  return out.length > 0 ? out : ['*'];
}

export async function runDeliverCommand(
  args: readonly string[],
  context: DeliverCommandContext,
): Promise<number> {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
    writeOut(context.stdout, DELIVER_HELP);
    return 0;
  }

  let subcommand: 'send' | 'list' | 'status' = 'send';
  let startIdx = 0;
  if (args[0] === 'list' || args[0] === 'ls') {
    subcommand = 'list';
    startIdx = 1;
  } else if (args[0] === 'status') {
    subcommand = 'status';
    startIdx = 1;
  }

  let filePath = '';
  const targetValues: string[] = [];
  let message = '';
  let senderName = '';
  let sourceSession = '';
  let clientRequestId = '';
  let daemonUrl = '';
  let jsonOutput = false;
  let positionalId = '';

  for (let i = startIdx; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') {
      writeOut(context.stdout, DELIVER_HELP);
      return 0;
    }
    if (arg === '--json') {
      jsonOutput = true;
      continue;
    }
    if ((arg === '--file' || arg === '-f') && i + 1 < args.length) {
      filePath = args[++i];
      continue;
    }
    if ((arg === '--to' || arg === '--target' || arg === '--target-device' || arg === '-t') && i + 1 < args.length) {
      targetValues.push(args[++i]);
      continue;
    }
    if ((arg === '--message' || arg === '-m') && i + 1 < args.length) {
      message = args[++i];
      continue;
    }
    if (arg === '--sender' && i + 1 < args.length) {
      senderName = args[++i];
      continue;
    }
    if (arg === '--session' && i + 1 < args.length) {
      sourceSession = args[++i];
      continue;
    }
    if ((arg === '--request-id' || arg === '--client-request-id') && i + 1 < args.length) {
      clientRequestId = args[++i];
      continue;
    }
    if (arg === '--daemon-url' && i + 1 < args.length) {
      daemonUrl = args[++i];
      continue;
    }
    if (!arg.startsWith('-') && !positionalId) {
      positionalId = arg;
      continue;
    }
    writeOut(context.stderr, `未知参数：${arg}\n${DELIVER_HELP}`);
    return 2;
  }

  const daemon = await resolveLocalDaemon(daemonUrl || undefined, context.env);
  const headers: Record<string, string> = {};
  if (daemon.token) {
    headers.Authorization = `Bearer ${daemon.token}`;
  }

  if (subcommand === 'list') {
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
    if (jsonOutput) {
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
  }

  if (subcommand === 'status') {
    if (!positionalId) {
      writeOut(context.stderr, `用法错误：请提供 attachmentId\n${DELIVER_HELP}`);
      return 2;
    }
    const resp = await fetch(`${daemon.baseUrl}/api/v1/deliveries/${encodeURIComponent(positionalId)}`, { headers });
    const body = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` })) as Record<string, unknown>;
    if (!resp.ok || !body.ok) {
      writeOut(context.stderr, `查询投递状态失败：${String(body.message || `HTTP ${resp.status}`)}`);
      return 1;
    }
    writeOut(context.stdout, JSON.stringify(body, null, 2));
    return 0;
  }

  // subcommand === 'send'
  const effectivePath = filePath || positionalId;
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

  const targets = parseTargets(targetValues);
  const payload: Record<string, unknown> = {
    fileName: basename(absPath),
    targetDeviceIds: targets,
    senderAgentId: 'zterm-cli',
    senderName: senderName || 'zterm CLI',
    ...(sourceSession ? { sourceSession } : {}),
    ...(message ? { message } : {}),
    ...(clientRequestId ? { clientRequestId } : {}),
  };

  if (daemon.isLocal) {
    payload.filePath = absPath;
  } else {
    const buf = await readFile(absPath);
    payload.dataBase64 = buf.toString('base64');
  }

  const resp = await fetch(`${daemon.baseUrl}/api/v1/deliveries`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const body = await resp.json().catch(() => ({ ok: false, message: `HTTP ${resp.status}` })) as {
    ok?: boolean;
    message?: string;
    attachmentId?: string;
    status?: string;
    onlineClients?: number;
    delivery?: {
      fileName: string;
      bytes: number;
      targetDeviceIds: string[];
      expiresAt: string;
    };
  };
  if (!resp.ok || !body.ok) {
    writeOut(context.stderr, `投递失败：${body.message || `HTTP ${resp.status}`}`);
    return 1;
  }

  if (jsonOutput) {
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
}
