import { stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import {
  DEFAULT_REMOTE_INBOX_DIR,
  downloadRemoteFile,
  uploadRemoteFile,
} from '../remote-transfer.js';
import {
  parseSlot,
  usage,
  write,
  writeLine,
  type MainContext,
} from './cli-context.js';
import { resolveRemoteTarget } from './remote-ops.js';

export const CP_HELP = `用法：
  zterm cp <localFile> <target>[:<remoteDir>] [--bandwidth-kbps <kbps>] [--no-resume] [--json]
  zterm cp <target>:<remoteFile> <localPath> [--bandwidth-kbps <kbps>] [--no-resume] [--json]

在本地与远端机器之间点对点传输文件（默认开启分片断点续传与 SHA-256 校验）。
  - <target> 可为槽位编号（如 3）或设备名/ID（如 coder2）
  - 省略冒号右侧目录时（如 coder2:），默认投递到 ~/Downloads/zterm
`;

interface ParsedEndpoint {
  kind: 'local' | 'remote';
  target?: { slot?: number; device?: string };
  path: string;
}

export function parseCpEndpoint(raw: string): ParsedEndpoint {
  // Windows drive paths like C:\foo or C:/foo are local paths, not remote targets.
  if (/^[a-zA-Z]:[\\/]/.test(raw)) {
    return { kind: 'local', path: raw };
  }
  const colonIdx = raw.indexOf(':');
  if (colonIdx <= 0) {
    return { kind: 'local', path: raw };
  }
  const hostPart = raw.slice(0, colonIdx).trim();
  const pathPart = raw.slice(colonIdx + 1).trim();
  const slot = parseSlot(hostPart);
  return {
    kind: 'remote',
    target: slot !== undefined ? { slot } : { device: hostPart },
    path: pathPart || DEFAULT_REMOTE_INBOX_DIR,
  };
}

export async function runCpCommand(args: string[], context: MainContext): Promise<number> {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    write(context.stdout, CP_HELP);
    return 0;
  }

  let resume = true;
  let jsonOutput = false;
  let bandwidthKbps: number | undefined;
  const positional: string[] = [];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === '--no-resume') {
      resume = false;
      continue;
    }
    if (arg === '--json') {
      jsonOutput = true;
      continue;
    }
    if (arg === '--bandwidth-kbps') {
      const next = Number(args[i + 1]);
      if (!Number.isFinite(next) || next <= 0) {
        return usage(context.stderr, '--bandwidth-kbps 必须是正数。');
      }
      bandwidthKbps = next;
      i += 1;
      continue;
    }
    if (arg.startsWith('-')) {
      return usage(context.stderr, `未知选项：${arg}`);
    }
    positional.push(arg);
  }

  if (positional.length !== 2) {
    return usage(context.stderr, 'zterm cp <src> <dst>');
  }

  const src = parseCpEndpoint(positional[0]!);
  const dst = parseCpEndpoint(positional[1]!);
  if (src.kind === dst.kind) {
    return usage(context.stderr, 'zterm cp 需要一端为本地路径，另一端为 <target>:<path>。');
  }

  const remoteTarget = src.kind === 'remote' ? src.target! : dst.target!;
  const resolved = await resolveRemoteTarget(remoteTarget, context);
  if ('errorExitCode' in resolved) return resolved.errorExitCode;

  const conn = await context.connectionFactory(
    resolved.account,
    {
      deviceId: resolved.server.deviceId,
      daemonHostId: resolved.server.daemonHostId,
    },
    context.signal,
  );

  try {
    if (src.kind === 'local') {
      const localPath = resolve(src.path);
      const res = await uploadRemoteFile({
        connection: conn,
        localPath,
        remoteDir: dst.path,
        fileName: basename(localPath),
        resume,
        bandwidthKbps,
        logContext: { op: 'cp-upload', target: resolved.server.deviceId },
        signal: context.signal,
      });
      if (jsonOutput) {
        writeLine(context.stdout, JSON.stringify({ ok: true, direction: 'upload', ...res }, null, 2));
      } else {
        writeLine(
          context.stdout,
          `上传完成：${res.remotePath} (${res.bytes} B，续传 ${res.resumedBytes} B，sha256:${res.sha256.slice(0, 12)})`,
        );
      }
      return 0;
    }

    let localDest = resolve(dst.path);
    const dstInfo = await stat(localDest).catch(() => null);
    if (dstInfo?.isDirectory() || dst.path.endsWith('/')) {
      localDest = join(localDest, basename(src.path));
    }
    const res = await downloadRemoteFile({
      connection: conn,
      remotePath: src.path,
      localPath: localDest,
      resume,
      bandwidthKbps,
      logContext: { op: 'cp-download', target: resolved.server.deviceId },
      signal: context.signal,
    });
    if (jsonOutput) {
      writeLine(context.stdout, JSON.stringify({ ok: true, direction: 'download', ...res }, null, 2));
    } else {
      writeLine(
        context.stdout,
        `下载完成：${res.localPath} (${res.bytes} B，续传 ${res.resumedBytes} B，sha256:${res.sha256.slice(0, 12)})`,
      );
    }
    return 0;
  } catch (err) {
    writeLine(context.stderr, err instanceof Error ? err.message : String(err));
    return 1;
  } finally {
    conn.close('cp-complete');
  }
}
