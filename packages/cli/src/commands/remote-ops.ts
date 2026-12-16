import type { AuthenticatedAccount } from '../account-client.js';
import { readStoredCliAuth } from './auth.js';
import {
  matchServerChoice,
  matchSessionChoice,
  resolveSlotCommand,
  serverChoices,
  sessionChoices,
  type SlotServerChoice,
  type SlotSessionTarget,
} from './slots.js';
import type { CliSlotBinding } from '../slot-store.js';
import { detectExecShell } from '../exec-session.js';
import {
  commandExitCode,
  hasHelp,
  isUsageError,
  optionValue,
  parseSlot,
  printCommandFailure,
  refreshAuthenticatedAccount,
  sessionCatalog,
  usage,
  usageFailure,
  write,
  writeLine,
  type MainContext,
  type UsageError,
} from './cli-context.js';

export const EXEC_HELP = `用法：
  zterm exec <slot> [--session <name>] [--timeout <ms>] [--] <command...>
  zterm exec --device <nameOrId> [--session <name>] [--timeout <ms>] [--] <command...>

非交互式在远端会话执行命令，输出 stdout 并返回命令真实退出码（超时默认 30000ms，返回 124）。
`;

export const SESSION_HELP = `用法：
  zterm session list <slot|--device <nameOrId>>
  zterm session create <slot|--device <nameOrId>> <sessionName> [--cwd <path>]
  zterm session rename <slot|--device <nameOrId>> <sessionName> <nextSessionName>
  zterm session delete <slot|--device <nameOrId>> <sessionName>

在远端机器上查看、创建、重命名或删除 session（tmux）。
`;

export async function resolveRemoteTarget(
  target: { slot?: number; device?: string },
  context: MainContext,
): Promise<{
  account: AuthenticatedAccount;
  server: SlotServerChoice;
  boundBinding?: CliSlotBinding;
} | { errorExitCode: number }> {
  let boundBinding: CliSlotBinding | undefined;
  if (target.slot !== undefined) {
    const resolved = await resolveSlotCommand({
      store: context.store,
      slot: target.slot,
      signal: context.signal,
    });
    if (resolved.kind !== 'ok') {
      if (resolved.kind === 'cancelled') {
        writeLine(context.stderr, '读取槽位已取消。');
        return { errorExitCode: 130 };
      }
      printCommandFailure(resolved, context.stderr);
      return { errorExitCode: commandExitCode(resolved) };
    }
    boundBinding = resolved.value.binding;
  }

  const auth = await readStoredCliAuth(context.store, context.signal);
  if (!auth) {
    writeLine(context.stderr, '尚未登录或本机登录态缺少服务器配置。');
    writeLine(context.stderr, '请先运行 zterm login。');
    return { errorExitCode: 1 };
  }

  let account = await refreshAuthenticatedAccount(auth, context.accountClient, context.signal, {
    store: context.store,
  });
  let servers = serverChoices(account.directory);

  if (target.device !== undefined) {
    let matched = matchServerChoice(servers, target.device);
    if (matched.kind === 'error') {
      try {
        account = await refreshAuthenticatedAccount(auth, context.accountClient, context.signal, {
          store: context.store,
          forceRefresh: true,
        });
        servers = serverChoices(account.directory);
        matched = matchServerChoice(servers, target.device);
      } catch {
        // Keep the initial match error if forced refresh is also unreachable.
      }
    }
    if (matched.kind === 'error') {
      writeLine(context.stderr, matched.message);
      writeLine(context.stderr, '请运行 zterm list 查看可用设备名称或 deviceId。');
      return { errorExitCode: 1 };
    }
    return { account, server: matched.server, boundBinding };
  }

  if (boundBinding) {
    const matchedById = servers.find(
      (s) =>
        s.deviceId === boundBinding.server.deviceId
        && s.daemonHostId === boundBinding.server.daemonHostId,
    );
    if (!matchedById) {
      writeLine(context.stderr, '槽位绑定的服务器已变化或当前不可从账号访问。');
      writeLine(context.stderr, '请运行 zterm list 或重新运行 zterm slot set <slot>。');
      return { errorExitCode: 1 };
    }
    return { account, server: matchedById, boundBinding };
  }

  writeLine(context.stderr, '请指定 <slot> 或 --device <nameOrId>。');
  return { errorExitCode: 2 };
}

export function splitTargetArgs(
  args: readonly string[],
  usageText: string,
): { slot?: number; device?: string; rest: string[] } | UsageError {
  if (args.length === 0) return usageFailure(usageText);
  if (args[0] === '--device') {
    if (!args[1] || args[1].startsWith('--')) return usageFailure(usageText);
    return { device: args[1], rest: args.slice(2) };
  }
  const slot = parseSlot(args[0]);
  if (slot === undefined) return usageFailure(usageText);
  return { slot, rest: args.slice(1) };
}

interface SessionSubcommandParsed {
  readonly sessionName?: string;
  readonly nextSessionName?: string;
  readonly cwd?: string;
}

type SessionRpcConnection = Awaited<ReturnType<MainContext['connectionFactory']>>;
type SessionRpcResult = Awaited<ReturnType<SessionRpcConnection['listSessions']>>;

interface SessionSubcommandSpecRow {
  readonly name: 'list' | 'create' | 'rename' | 'delete';
  readonly aliases?: readonly string[];
  readonly targetUsage: string;
  readonly parseRest: (rest: string[]) => SessionSubcommandParsed | UsageError;
  readonly execute: (conn: SessionRpcConnection, parsed: SessionSubcommandParsed, signal: AbortSignal) => Promise<SessionRpcResult>;
  readonly formatBanner?: (parsed: SessionSubcommandParsed) => string;
}

export const SESSION_SUBCOMMAND_SPEC_TABLE: readonly SessionSubcommandSpecRow[] = [
  {
    name: 'list',
    targetUsage: 'zterm session list <slot|--device <nameOrId>>',
    parseRest: (rest) => (rest.length === 0 ? {} : usageFailure('zterm session list <slot|--device <nameOrId>>')),
    execute: (conn, _p, signal) => conn.listSessions({}, signal),
  },
  {
    name: 'create',
    targetUsage: 'zterm session create <slot|--device <nameOrId>> <sessionName>',
    parseRest: (rest) => {
      const sessionName = rest[0];
      const fullUsage = 'zterm session create <slot|--device <nameOrId>> <sessionName> [--cwd <path>]';
      if (!sessionName || sessionName.startsWith('--')) return usageFailure(fullUsage);
      const cwd = optionValue(rest.slice(1), '--cwd');
      if (isUsageError(cwd)) return cwd;
      if (rest.slice(1).length !== (cwd === undefined ? 0 : 2)) return usageFailure(fullUsage);
      return { sessionName, cwd };
    },
    execute: (conn, p, signal) =>
      conn.createSession({ sessionName: p.sessionName!, ...(p.cwd ? { cwd: p.cwd } : {}) }, signal),
    formatBanner: (p) => `已创建 session：${p.sessionName}`,
  },
  {
    name: 'rename',
    targetUsage: 'zterm session rename <slot|--device <nameOrId>> <sessionName> <nextSessionName>',
    parseRest: (rest) => {
      const [sessionName, nextSessionName] = rest;
      if (
        !sessionName
        || sessionName.startsWith('--')
        || !nextSessionName
        || nextSessionName.startsWith('--')
        || rest.length !== 2
      ) {
        return usageFailure('zterm session rename <slot|--device <nameOrId>> <sessionName> <nextSessionName>');
      }
      return { sessionName, nextSessionName };
    },
    execute: (conn, p, signal) =>
      conn.renameSession({ sessionName: p.sessionName!, nextSessionName: p.nextSessionName! }, signal),
    formatBanner: (p) => `已重命名 session：${p.sessionName} -> ${p.nextSessionName}`,
  },
  {
    name: 'delete',
    aliases: ['rm', 'kill'],
    targetUsage: 'zterm session delete <slot|--device <nameOrId>> <sessionName>',
    parseRest: (rest) => {
      const sessionName = rest[0];
      return !sessionName || sessionName.startsWith('--') || rest.length !== 1
        ? usageFailure('zterm session delete <slot|--device <nameOrId>> <sessionName>')
        : { sessionName };
    },
    execute: (conn, p, signal) => conn.killSession({ sessionName: p.sessionName! }, signal),
    formatBanner: (p) => `已删除 session：${p.sessionName}`,
  },
];

export async function runSession(args: string[], context: MainContext): Promise<number> {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    write(context.stdout, SESSION_HELP);
    return 0;
  }
  const [subcommand, ...rest] = args;
  const spec = SESSION_SUBCOMMAND_SPEC_TABLE.find(
    (row) => row.name === subcommand || row.aliases?.includes(subcommand!),
  );
  if (!spec) {
    return usage(context.stderr, 'zterm session list|create|rename|delete ...');
  }
  if (hasHelp(rest)) {
    write(context.stdout, SESSION_HELP);
    return 0;
  }

  const parsedTarget = splitTargetArgs(rest, spec.targetUsage);
  if (isUsageError(parsedTarget)) return usage(context.stderr, parsedTarget.usageMessage);
  const parsedArgs = spec.parseRest(parsedTarget.rest);
  if (isUsageError(parsedArgs)) return usage(context.stderr, parsedArgs.usageMessage);

  const resolved = await resolveRemoteTarget(parsedTarget, context);
  if ('errorExitCode' in resolved) return resolved.errorExitCode;

  const connection = await context.connectionFactory(
    resolved.account,
    { deviceId: resolved.server.deviceId, daemonHostId: resolved.server.daemonHostId },
    context.signal,
  );

  try {
    const result = await spec.execute(connection, parsedArgs, context.signal);
    if (spec.formatBanner) {
      writeLine(context.stdout, spec.formatBanner(parsedArgs));
    }
    const catalog = sessionChoices(sessionCatalog(result));
    if (catalog.length === 0) {
      if (result.sessions.length === 0) {
        writeLine(context.stdout, '（无活跃 session）');
      } else {
        for (const name of result.sessions) writeLine(context.stdout, `  - ${name}`);
      }
    } else {
      for (const session of catalog) {
        writeLine(context.stdout, `  - ${session.name} (${session.backend}, ${session.stableId})`);
      }
    }
    return 0;
  } finally {
    try {
      await connection.close('session-command-complete');
    } catch {
      // Best-effort close.
    }
  }
}

export async function runExec(args: string[], context: MainContext): Promise<number> {
  if (args.length === 0 || hasHelp(args)) {
    write(context.stdout, EXEC_HELP);
    return 0;
  }

  let slot: number | undefined;
  let device: string | undefined;
  let sessionQuery: string | undefined;
  let timeoutMs: number | undefined;
  const commandParts: string[] = [];

  let i = 0;
  while (i < args.length) {
    const arg = args[i]!;
    if (arg === '--') {
      commandParts.push(...args.slice(i + 1));
      break;
    }
    if (arg === '--device') {
      const next = args[i + 1];
      if (!next) return usage(context.stderr, 'zterm exec --device <nameOrId> ...');
      device = next;
      i += 2;
      continue;
    }
    if (arg === '--session') {
      const next = args[i + 1];
      if (!next) return usage(context.stderr, 'zterm exec ... --session <name> ...');
      sessionQuery = next;
      i += 2;
      continue;
    }
    if (arg === '--timeout') {
      const next = args[i + 1];
      const parsed = next ? Number(next) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed <= 0) {
        return usage(context.stderr, '--timeout 必须是正整数（毫秒）。');
      }
      timeoutMs = parsed;
      i += 2;
      continue;
    }
    if (arg.startsWith('--')) {
      return usage(context.stderr, `未知选项：${arg}`);
    }
    if (slot === undefined && device === undefined && /^\d+$/.test(arg)) {
      const parsedSlot = parseSlot(arg);
      if (parsedSlot === undefined) {
        return usage(context.stderr, '槽位编号必须是大于等于 1 的整数。');
      }
      slot = parsedSlot;
      i += 1;
      continue;
    }
    commandParts.push(...args.slice(i));
    break;
  }

  const command = commandParts.join(' ').trim();
  if ((slot === undefined && device === undefined) || !command) {
    return usage(
      context.stderr,
      'zterm exec <slot|--device <nameOrId>> [--session <name>] [--timeout <ms>] [--] <command...>',
    );
  }

  const resolved = await resolveRemoteTarget({ slot, device }, context);
  if ('errorExitCode' in resolved) return resolved.errorExitCode;

  const connection = await context.connectionFactory(
    resolved.account,
    {
      deviceId: resolved.server.deviceId,
      daemonHostId: resolved.server.daemonHostId,
    },
    context.signal,
  );

  let selectedSession: CliSlotBinding['session'];
  if (sessionQuery !== undefined || resolved.boundBinding === undefined) {
    let sessions: SlotSessionTarget[];
    try {
      sessions = sessionChoices(sessionCatalog(await connection.listSessions({}, context.signal)));
    } catch (error) {
      try {
        await connection.close('exec-list-failed');
      } catch {}
      throw error;
    }
    if (sessions.length === 0) {
      try {
        await connection.close('exec-no-sessions');
      } catch {}
      writeLine(context.stderr, '目标机器没有可用 session，请先用 zterm session create 创建。');
      return 1;
    }
    if (sessionQuery !== undefined) {
      const matched = matchSessionChoice(sessions, sessionQuery);
      if (matched.kind === 'error') {
        try {
          await connection.close('exec-session-not-found');
        } catch {}
        writeLine(context.stderr, matched.message);
        return 1;
      }
      selectedSession = matched.session;
    } else if (sessions.length === 1) {
      selectedSession = sessions[0]!;
    } else {
      try {
        await connection.close('exec-session-ambiguous');
      } catch {}
      writeLine(
        context.stderr,
        `目标机器存在多个 session（${sessions.map((s) => s.name).join(', ')}），请使用 --session <name> 指定。`,
      );
      return 2;
    }
  } else {
    selectedSession = resolved.boundBinding.session;
  }

  const execBinding: CliSlotBinding = {
    account: {
      relayBaseUrl: resolved.account.relayBaseUrl,
      userId: resolved.account.user.id,
    },
    server: {
      deviceId: resolved.server.deviceId,
      daemonHostId: resolved.server.daemonHostId,
      displayName: resolved.server.displayName,
    },
    session: selectedSession,
    widthMode: 'mirror-fixed',
  };

  const result = await context.runExec({
    binding: execBinding,
    connection,
    command,
    shell: detectExecShell(resolved.server.displayName, resolved.server.platform),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    stdout: context.stdout,
    stderr: context.stderr,
    signal: context.signal,
  });
  if (result.message) {
    writeLine(context.stderr, result.message);
  }
  return result.exitCode;
}
