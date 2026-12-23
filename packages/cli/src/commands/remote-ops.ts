// @policy-table
import { Writable } from 'node:stream';
import type { AuthenticatedAccount } from '../account-client.js';
import { ensureStoredCliAuth } from './auth.js';
import {
  CLI_EXEC_SESSION_SELECT_CHIPS,
  CLI_EXEC_SESSION_SELECT_TABLE,
} from '../operators/cli-exec-session-chips.js';
import {
  matchServerChoice,
  matchSessionChoice,
  resolveSlotCommand,
  serverChoices,
  sessionChoices,
  type SlotServerChoice,
  type SlotSessionTarget,
} from './slots.js';
import { SlotStore, type CliSlotBinding } from '../slot-store.js';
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
  zterm exec <slot> [--session <name>] [--cwd <path>] [--ttl <30m|2h|0>] [--timeout <ms|60s|2m>] [--json] [--] <command...>
  zterm exec --device <nameOrId> [--session <name>] [--cwd <path>] [--ttl <30m|2h|0>] [--timeout <ms|60s|2m>] [--json] [--] <command...>

非交互式在远端会话执行命令，输出 stdout 并返回命令真实退出码（默认超时 30000ms，返回 124 并发送中断信号）：
  - 指定 --session <name> 且远端不存在时自动创建隔离会话（默认 30m 闲置回收）。
  - 指定 --cwd <path> 会切换该会话的工作目录，后续同会话命令持续生效，无需重复传 --cwd。
`;

export const SESSION_HELP = `用法：
  zterm session list <slot|--device <nameOrId>> [--json]
  zterm session create <slot|--device <nameOrId>> <sessionName> [--cwd <path>] [--ttl <30m|2h|0>]
  zterm session ttl <slot|--device <nameOrId>> <sessionName> [<30m|2h|0|touch>]
  zterm session prune <slot|--device <nameOrId>> [--keep <name>]
  zterm session rename <slot|--device <nameOrId>> <sessionName> <nextSessionName>
  zterm session delete <slot|--device <nameOrId>> <sessionName>

在远端机器上查看、创建、续期、清理、重命名或删除 session（默认新建 30 分钟后自动回收，--ttl 0 表示常驻）。
`;

function parseDurationUnitMs(raw: string, defaultUnit: 'ms' | 'm'): number | undefined {
const match = /^(\d+)(ms|s|m|h|d)?$/.exec(raw.trim().toLowerCase());
return (!match) ? (() => { return undefined; })() : (() => {
const value = Number(match[1]);
const unit = (match[2] as 'ms' | 's' | 'm' | 'h' | 'd' | undefined) ?? defaultUnit;
const mult =
    unit === 'ms' ? 1 :
    unit === 's' ? 1000 :
    unit === 'm' ? 60_000 :
    unit === 'h' ? 3_600_000 :
    86_400_000;
return value * mult;
})();
}

export function parseTtlDurationMs(raw: string): number | undefined {
const trimmed = raw.trim().toLowerCase();
return (!trimmed || trimmed === 'touch' || trimmed === 'renew') ? (() => { return undefined; })() : (trimmed === '0' || trimmed === 'none' || trimmed === 'never' || trimmed === 'persistent') ? (() => {
    return 0;
  })() : (() => {
const parsed = parseDurationUnitMs(trimmed, 'm');
return (parsed === undefined) ? (() => {
    throw new Error(`无效的 TTL 时长 "${raw}"（示例：30m、2h、1d、600s、0）`);
  })() : (() => {
return parsed;
})();
})();
}

export function parseTimeoutDurationMs(raw: string): number | undefined {
const parsed = parseDurationUnitMs(raw, 'ms');
return (parsed === undefined || !Number.isInteger(parsed) || parsed <= 0) ? (() => {
    return undefined;
  })() : (() => {
return parsed;
})();
}

export async function resolveRemoteTarget(
  target: { slot?: number; device?: string },
  context: MainContext,
): Promise<{
  account: AuthenticatedAccount;
  server: SlotServerChoice;
  boundBinding?: CliSlotBinding;
  boundSlot?: number;
} | { errorExitCode: number }> {
let boundBinding: CliSlotBinding | undefined;
let boundSlot: number | undefined;
for (let __policyOnce1 = (target.slot !== undefined) ? 1 : 0; __policyOnce1-- > 0;) {
    const resolved = await resolveSlotCommand({
      store: context.store,
      slot: target.slot!,
      signal: context.signal,
    });
    for (let __policyOnce1 = (resolved.kind !== 'ok') ? 1 : 0; __policyOnce1-- > 0;) {
      for (let __policyOnce1 = (resolved.kind === 'cancelled') ? 1 : 0; __policyOnce1-- > 0;) {
        writeLine(context.stderr, '读取槽位已取消。');
        return { errorExitCode: 130 };
      }
      printCommandFailure(resolved as unknown as { stage: string; error: { code: string; message: string; action?: string } }, context.stderr);
      return { errorExitCode: commandExitCode(resolved) };
    }
    const okResolved = resolved as unknown as { value: { binding: CliSlotBinding; slot: number } };
    boundBinding = okResolved.value.binding;
    boundSlot = okResolved.value.slot;
  }
const auth = await ensureStoredCliAuth({
    store: context.store,
    accountClient: context.accountClient,
    signal: context.signal,
  });
return (!auth) ? (() => {
    writeLine(context.stderr, '尚未登录或本机登录态缺少服务器配置。');
    writeLine(context.stderr, '请先运行 zterm login（若本机已配置 daemon Relay 凭据，也可运行 zterm login --from-daemon；若已配置 loginInput，可运行 zterm login --from-config）。');
    return { errorExitCode: 1 };
  })() : (async () => {
let account = await refreshAuthenticatedAccount(auth, context.accountClient, context.signal, {
    store: context.store,
  });
let servers = serverChoices(account.directory);
return (target.device !== undefined) ? (async () => {
let matched = matchServerChoice(servers, target.device!);
for (let __policyOnce2 = (matched.kind === 'error') ? 1 : 0; __policyOnce2-- > 0;) {
      try {
        account = await refreshAuthenticatedAccount(auth, context.accountClient, context.signal, {
          store: context.store,
          forceRefresh: true,
        });
        servers = serverChoices(account.directory);
        matched = matchServerChoice(servers, target.device!);
      } catch {
        // Keep the initial match error if forced refresh is also unreachable.
      }
    }
return (matched.kind === 'error') ? (() => {
      writeLine(context.stderr, matched.message);
      writeLine(context.stderr, '请运行 zterm list 查看可用设备名称或 deviceId。');
      return { errorExitCode: 1 };
    })() : (async () => {
return { account, server: matched.server, boundBinding, boundSlot };
})();
})() : (boundBinding) ? (() => {
const matchedById = servers.find(
      (s) =>
        s.deviceId === boundBinding.server.deviceId
        && s.daemonHostId === boundBinding.server.daemonHostId,
    );
return (!matchedById) ? (() => {
      writeLine(context.stderr, '槽位绑定的服务器已变化或当前不可从账号访问。');
      writeLine(context.stderr, '请运行 zterm list 或重新运行 zterm slot set <slot>。');
      return { errorExitCode: 1 };
    })() : (() => {
return { account, server: matchedById, boundBinding, boundSlot };
})();
})() : (async () => {
writeLine(context.stderr, '请指定 <slot> 或 --device <nameOrId>。');
return { errorExitCode: 2 };
})();
})();
}

export function splitTargetArgs(
  args: readonly string[],
  usageText: string,
): { slot?: number; device?: string; rest: string[] } | UsageError {
return (args.length === 0) ? (() => { return usageFailure(usageText); })() : (args[0] === '--device') ? (() => {
return (!args[1] || args[1].startsWith('--')) ? (() => { return usageFailure(usageText); })() : (() => {
return { device: args[1], rest: args.slice(2) };
})();
})() : (() => {
const slot = parseSlot(args[0]);
return (slot === undefined) ? (() => { return usageFailure(usageText); })() : (() => {
return { slot, rest: args.slice(1) };
})();
})();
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
return (!sessionName || sessionName.startsWith('--')) ? (() => { return usageFailure(fullUsage); })() : (() => {
const cwd = optionValue(rest.slice(1), '--cwd');
return (isUsageError(cwd)) ? (() => { return cwd; })() : (rest.slice(1).length !== (cwd === undefined ? 0 : 2)) ? (() => { return usageFailure(fullUsage); })() : (() => {
return { sessionName, cwd };
})();
})();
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
return (!sessionName
        || sessionName.startsWith('--')
        || !nextSessionName
        || nextSessionName.startsWith('--')
        || rest.length !== 2) ? (() => {
        return usageFailure('zterm session rename <slot|--device <nameOrId>> <sessionName> <nextSessionName>');
      })() : (() => {
return { sessionName, nextSessionName };
})();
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
return (args.length === 0 || args[0] === '--help' || args[0] === '-h') ? (() => {
    write(context.stdout, SESSION_HELP);
    return 0;
  })() : (async () => {
const [subcommand, ...rest] = args;
const action = subcommand === 'rm' || subcommand === 'kill' ? 'delete' : subcommand;
return (action !== 'list'
    && action !== 'create'
    && action !== 'ttl'
    && action !== 'prune'
    && action !== 'rename'
    && action !== 'delete') ? (() => {
    return usage(context.stderr, 'zterm session list|create|ttl|prune|rename|delete ...');
  })() : (hasHelp(rest)) ? (() => {
    write(context.stdout, SESSION_HELP);
    return 0;
  })() : (async () => {
const parsedTarget = splitTargetArgs(
    rest,
    `zterm session ${action} <slot|--device <nameOrId>>${
      action === 'list'
        ? ''
        : action === 'prune'
          ? ' [--keep <name>]'
          : action === 'ttl'
            ? ' <sessionName> [<duration|touch>]'
            : action === 'rename'
              ? ' <sessionName> <nextSessionName>'
              : ' <sessionName>'
    }`,
  );
return (isUsageError(parsedTarget)) ? (() => { return usage(context.stderr, parsedTarget.usageMessage); })() : (async () => {
let sessionName: string | undefined;
let nextSessionName: string | undefined;
let cwd: string | undefined;
let ttlMs: number | undefined;
let keepSession = 'main';
let jsonOutput = false;
for (const __policyCond1 of [(action === 'list')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
    const rest = parsedTarget.rest.filter((a) => {
return (a === '--json') ? (() => {
        jsonOutput = true;
        return false;
      })() : (() => {
return true;
})();
});
    for (let __policyOnce3 = (rest.length !== 0) ? 1 : 0; __policyOnce3-- > 0;) {
      return usage(context.stderr, 'zterm session list <slot|--device <nameOrId>> [--json]');
    }
  } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond1 of [(action === 'prune')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
    const keepOpt = optionValue(parsedTarget.rest, '--keep');
    for (let __policyOnce4 = (isUsageError(keepOpt)) ? 1 : 0; __policyOnce4-- > 0;) { return usage(context.stderr, (keepOpt as UsageError).usageMessage); }
    ((keepOpt !== undefined) ? (() => { keepSession = keepOpt as string; })() : undefined);
    for (let __policyOnce6 = (parsedTarget.rest.length !== (keepOpt === undefined ? 0 : 2)) ? 1 : 0; __policyOnce6-- > 0;) {
      return usage(context.stderr, 'zterm session prune <slot|--device <nameOrId>> [--keep <name>]');
    }
  } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond1 of [(action === 'create')]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
    sessionName = parsedTarget.rest[0];
    for (let __policyOnce7 = (!sessionName || sessionName.startsWith('--')) ? 1 : 0; __policyOnce7-- > 0;) {
      return usage(context.stderr, 'zterm session create <slot|--device <nameOrId>> <sessionName> [--cwd <path>] [--ttl <duration>]');
    }
    const createOpts = parsedTarget.rest.slice(1);
    const cwdOption = optionValue(createOpts, '--cwd');
    for (let __policyOnce8 = (isUsageError(cwdOption)) ? 1 : 0; __policyOnce8-- > 0;) { return usage(context.stderr, (cwdOption as UsageError).usageMessage); }
    cwd = cwdOption as string | undefined;
    const ttlOption = optionValue(createOpts, '--ttl');
    for (let __policyOnce9 = (isUsageError(ttlOption)) ? 1 : 0; __policyOnce9-- > 0;) { return usage(context.stderr, (ttlOption as UsageError).usageMessage); }
    for (let __policyOnce10 = (ttlOption !== undefined) ? 1 : 0; __policyOnce10-- > 0;) {
      try {
        ttlMs = parseTtlDurationMs(ttlOption as string);
      } catch (err) {
        writeLine(context.stderr, err instanceof Error ? err.message : String(err));
        return 2;
      }
    }
    const expectedOptLen = (cwd === undefined ? 0 : 2) + (ttlOption === undefined ? 0 : 2);
    for (let __policyOnce11 = (createOpts.length !== expectedOptLen) ? 1 : 0; __policyOnce11-- > 0;) {
      return usage(context.stderr, 'zterm session create <slot|--device <nameOrId>> <sessionName> [--cwd <path>] [--ttl <duration>]');
    }
  } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) { for (const __policyCond2 of [(action === 'ttl')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
    sessionName = parsedTarget.rest[0];
    const ttlRaw = parsedTarget.rest[1] ?? 'touch';
    for (let __policyOnce12 = (!sessionName || sessionName.startsWith('--') || parsedTarget.rest.length > 2) ? 1 : 0; __policyOnce12-- > 0;) {
      return usage(context.stderr, 'zterm session ttl <slot|--device <nameOrId>> <sessionName> [<duration|touch>]');
    }
    try {
      ttlMs = parseTtlDurationMs(ttlRaw);
    } catch (err) {
      writeLine(context.stderr, err instanceof Error ? err.message : String(err));
      return 2;
    }
  } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond2 of [(action === 'rename')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
    sessionName = parsedTarget.rest[0];
    nextSessionName = parsedTarget.rest[1];
    for (let __policyOnce13 = (!sessionName
      || sessionName.startsWith('--')
      || !nextSessionName
      || nextSessionName.startsWith('--')
      || parsedTarget.rest.length !== 2) ? 1 : 0; __policyOnce13-- > 0;) {
      return usage(
        context.stderr,
        'zterm session rename <slot|--device <nameOrId>> <sessionName> <nextSessionName>',
      );
    }
  } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) {
    sessionName = parsedTarget.rest[0];
    for (let __policyOnce14 = (!sessionName || sessionName.startsWith('--') || parsedTarget.rest.length !== 1) ? 1 : 0; __policyOnce14-- > 0;) {
      return usage(context.stderr, 'zterm session delete <slot|--device <nameOrId>> <sessionName>');
    }
  } } } } } } } } } }
const resolved = await resolveRemoteTarget(parsedTarget, context);
return ('errorExitCode' in resolved) ? (() => { return resolved.errorExitCode; })() : (async () => {
const connection = await context.connectionFactory(
    resolved.account,
    { deviceId: resolved.server.deviceId, daemonHostId: resolved.server.daemonHostId },
    context.signal,
  );
try {
    let result = undefined as unknown as Awaited<ReturnType<typeof connection.listSessions>>;
    for (const __policyCond2 of [(action === 'list')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      result = await connection.listSessions({}, context.signal);
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond2 of [(action === 'create')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      result = await connection.createSession(
        {
          sessionName: sessionName!,
          ...(cwd ? { cwd } : {}),
          ...(ttlMs !== undefined ? { ttlMs } : {}),
        },
        context.signal,
      );
      writeLine(context.stdout, `已创建 session：${sessionName}`);
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) { for (const __policyCond3 of [(action === 'ttl')]) { for (let __policyOnce3 = __policyCond3 ? 1 : 0; __policyOnce3-- > 0;) {
      result = await connection.updateSessionTtl(
        {
          sessionName: sessionName!,
          ...(ttlMs !== undefined ? { ttlMs } : {}),
        },
        context.signal,
      );
      writeLine(
        context.stdout,
        ttlMs === 0
          ? `已将 session ${sessionName} 设为常驻（不自动回收）`
          : ttlMs !== undefined
            ? `已更新 session ${sessionName} 回收时间为 ${ttlMs}ms`
            : `已续期 session ${sessionName}`,
      );
    } for (let __policyElse3 = __policyCond3 ? 0 : 1; __policyElse3-- > 0;) { for (const __policyCond3 of [(action === 'prune')]) { for (let __policyOnce3 = __policyCond3 ? 1 : 0; __policyOnce3-- > 0;) {
      const listed = await connection.listSessions({}, context.signal);
      const targets = sessionChoices(sessionCatalog(listed)).filter((s) => s.name !== keepSession);
      result = listed;
      for (const s of targets) {
        result = await connection.killSession({ sessionName: s.name }, context.signal);
        writeLine(context.stdout, `已回收 session：${s.name}`);
      }
      ((targets.length === 0) ? (() => {
        writeLine(context.stdout, `无需回收（仅存在保留 session: ${keepSession}）`);
      })() : undefined);
    } for (let __policyElse3 = __policyCond3 ? 0 : 1; __policyElse3-- > 0;) { for (const __policyCond16 of [(action === 'rename')]) { for (let __policyOnce16 = __policyCond16 ? 1 : 0; __policyOnce16-- > 0;) {
      result = await connection.renameSession(
        { sessionName: sessionName!, nextSessionName: nextSessionName! },
        context.signal,
      );
      writeLine(context.stdout, `已重命名 session：${sessionName} -> ${nextSessionName}`);
    } for (let __policyElse16 = __policyCond16 ? 0 : 1; __policyElse16-- > 0;) {
      result = await connection.killSession({ sessionName: sessionName! }, context.signal);
      writeLine(context.stdout, `已删除 session：${sessionName}`);
    } } } } } } } } } }
    const catalog = sessionChoices(sessionCatalog(result));
    for (let __policyOnce17 = (action === 'list' && jsonOutput) ? 1 : 0; __policyOnce17-- > 0;) {
      writeLine(
        context.stdout,
        JSON.stringify(
          {
            ok: true,
            device: resolved.server.displayName,
            deviceId: resolved.server.deviceId,
            sessions: catalog.length > 0
              ? catalog.map((s) => ({ name: s.name, backend: s.backend, stableId: s.stableId }))
              : result.sessions.map((name) => ({ name })),
          },
          null,
          2,
        ),
      );
      return 0;
    }
    ((catalog.length === 0) ? (() => {
      ((result.sessions.length === 0) ? (() => {
        writeLine(context.stdout, '（无活跃 session）');
      })() : (() => {
        for (const name of result.sessions) writeLine(context.stdout, `  - ${name}`);
      })());
    })() : (() => {
      for (const session of catalog) {
        writeLine(context.stdout, `  - ${session.name} (${session.backend}, ${session.stableId})`);
      }
    })());
    return 0;
  } finally {
    try {
      await connection.close('session-command-complete');
    } catch {
      // Best-effort close.
    }
  }
})();
})();
})();
})();
}

function wrapCommandWithCwd(command: string, cwd: string, shell: ReturnType<typeof detectExecShell>): string {
return (shell === 'powershell') ? (() => {
    const escaped = cwd.replace(/'/g, "''");
    return `Set-Location -LiteralPath '${escaped}'; if ($?) { ${command} }`;
  })() : (() => {
const escaped = cwd.replace(/'/g, `'\\''`);
return `cd '${escaped}' && ${command}`;
})();
}

export async function runExec(args: string[], context: MainContext): Promise<number> {
return (args.length === 0 || hasHelp(args)) ? (() => {
    write(context.stdout, EXEC_HELP);
    return 0;
  })() : (async () => {
let slot: number | undefined;
let device: string | undefined;
let sessionQuery: string | undefined;
let cwd: string | undefined;
let ttlMs: number | undefined;
let timeoutMs: number | undefined;
let jsonOutput = false;
const commandParts: string[] = [];
let i = 0;
__policyT1: while (i < args.length) {
    const arg = args[i]!;
    for (let __policyOnce19 = (arg === '--') ? 1 : 0; __policyOnce19-- > 0;) {
      commandParts.push(...args.slice(i + 1));
      break __policyT1;
    }
    for (let __policyOnce20 = (arg === '--json') ? 1 : 0; __policyOnce20-- > 0;) {
      jsonOutput = true;
      i += 1;
      continue __policyT1;
    }
    for (let __policyOnce5 = (arg === '--device') ? 1 : 0; __policyOnce5-- > 0;) {
      const next = args[i + 1];
      for (let __policyOnce21 = (!next) ? 1 : 0; __policyOnce21-- > 0;) { return usage(context.stderr, 'zterm exec --device <nameOrId> ...'); }
      device = next;
      i += 2;
      continue __policyT1;
    }
    for (let __policyOnce6 = (arg === '--session') ? 1 : 0; __policyOnce6-- > 0;) {
      const next = args[i + 1];
      for (let __policyOnce22 = (!next) ? 1 : 0; __policyOnce22-- > 0;) { return usage(context.stderr, 'zterm exec ... --session <name> ...'); }
      sessionQuery = next;
      i += 2;
      continue __policyT1;
    }
    for (let __policyOnce7 = (arg === '--cwd') ? 1 : 0; __policyOnce7-- > 0;) {
      const next = args[i + 1];
      for (let __policyOnce23 = (!next) ? 1 : 0; __policyOnce23-- > 0;) { return usage(context.stderr, 'zterm exec ... --cwd <path> ...'); }
      cwd = next;
      i += 2;
      continue __policyT1;
    }
    for (let __policyOnce8 = (arg === '--ttl') ? 1 : 0; __policyOnce8-- > 0;) {
      const next = args[i + 1];
      for (let __policyOnce24 = (!next) ? 1 : 0; __policyOnce24-- > 0;) { return usage(context.stderr, 'zterm exec ... --ttl <30m|2h|0> ...'); }
      try {
        ttlMs = parseTtlDurationMs(next);
      } catch (err) {
        writeLine(context.stderr, err instanceof Error ? err.message : String(err));
        return 2;
      }
      i += 2;
      continue __policyT1;
    }
    for (let __policyOnce9 = (arg === '--timeout') ? 1 : 0; __policyOnce9-- > 0;) {
      const next = args[i + 1];
      const parsed = next ? parseTimeoutDurationMs(next) : undefined;
      for (let __policyOnce25 = (parsed === undefined) ? 1 : 0; __policyOnce25-- > 0;) {
        return usage(context.stderr, '--timeout 必须是正数时长（默认毫秒，支持 60s / 2m）。');
      }
      timeoutMs = parsed;
      i += 2;
      continue __policyT1;
    }
    for (let __policyOnce26 = (arg.startsWith('--')) ? 1 : 0; __policyOnce26-- > 0;) {
      return usage(context.stderr, `未知选项：${arg}`);
    }
    for (let __policyOnce10 = (slot === undefined && device === undefined && /^\d+$/.test(arg)) ? 1 : 0; __policyOnce10-- > 0;) {
      const parsedSlot = parseSlot(arg);
      for (let __policyOnce27 = (parsedSlot === undefined) ? 1 : 0; __policyOnce27-- > 0;) {
        return usage(context.stderr, '槽位编号必须是大于等于 1 的整数。');
      }
      slot = parsedSlot;
      i += 1;
      continue __policyT1;
    }
    commandParts.push(...args.slice(i));
    break __policyT1;
  }
const command = commandParts.join(' ').trim();
return ((slot === undefined && device === undefined) || !command) ? (() => {
    return usage(
      context.stderr,
      'zterm exec <slot|--device <nameOrId>> [--session <name>] [--timeout <ms>] [--] <command...>',
    );
  })() : (async () => {
const resolved = await resolveRemoteTarget({ slot, device }, context);
return ('errorExitCode' in resolved) ? (() => { return resolved.errorExitCode; })() : (async () => {
const connection = await context.connectionFactory(
    resolved.account,
    {
      deviceId: resolved.server.deviceId,
      daemonHostId: resolved.server.daemonHostId,
    },
    context.signal,
  );
let sessions: SlotSessionTarget[];
try {
    sessions = sessionChoices(sessionCatalog(await connection.listSessions({}, context.signal)));
  } catch (error) {
    try {
      await connection.close('exec-list-failed');
    } catch {}
    throw error;
  }
const boundBinding = resolved.boundBinding;
const targetKind = sessionQuery !== undefined
    ? 'explicit-session'
    : boundBinding !== undefined
      ? 'bound-slot'
      : 'device-default';
const explicitMatches = sessionQuery !== undefined
    ? sessions.filter((s) => s.name === sessionQuery || s.stableId === sessionQuery)
    : [];
const boundExactMatch = boundBinding !== undefined
    ? sessions.find((s) => s.stableId === boundBinding.session.stableId)
    : undefined;
const boundNameMatches = boundBinding !== undefined
    ? sessions.filter((s) => s.name === boundBinding.session.name)
    : [];
const mainSession = sessions.find((s) => s.name === 'main');
const selection = CLI_EXEC_SESSION_SELECT_CHIPS.run(
    CLI_EXEC_SESSION_SELECT_TABLE,
    {
      targetKind,
      explicitMatchCount: explicitMatches.length,
      hasBoundExactMatch: Boolean(boundExactMatch),
      boundNameMatchCount: boundNameMatches.length,
      sessionCount: sessions.length,
      hasMainSession: Boolean(mainSession),
    },
  );
let selectedSession!: CliSlotBinding['session'];
let createdFreshWithCwd = false;
let shouldRefreshSlotBinding = false;
const createAndMatch = async (name: string, closeReason: string): Promise<SlotSessionTarget | undefined> => {
    try {
      const created = await connection.createSession(
        {
          sessionName: name,
          ...(cwd ? { cwd } : {}),
          ...(ttlMs !== undefined ? { ttlMs } : {}),
        },
        context.signal,
      );
      sessions = sessionChoices(sessionCatalog(created));
      createdFreshWithCwd = Boolean(cwd);
      const matched = matchSessionChoice(sessions, name);
      for (let __policyOnce28 = (matched.kind === 'error') ? 1 : 0; __policyOnce28-- > 0;) {
        try {
          await connection.close('exec-session-not-found');
        } catch {}
        writeLine(context.stderr, (matched as { message: string }).message);
        return undefined;
      }
      return (matched as { session: SlotSessionTarget }).session;
    } catch (error) {
      try {
        await connection.close(closeReason);
      } catch {}
      throw error;
    }
  };
__policyT2: __policySw1: {
const __policyDisc1 = (selection.action);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('use-matched-explicit');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      selectedSession = explicitMatches[0]!;
      break __policyT2;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('reject-explicit-ambiguous');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      try {
        await connection.close('exec-session-ambiguous');
      } catch {}
      const matched = matchSessionChoice(sessions, sessionQuery!);
      writeLine(context.stderr, matched.kind === 'error' ? matched.message : '匹配到多个同名 session。');
      return 1;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('create-explicit-session');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      const created = await createAndMatch(sessionQuery!, 'exec-create-session-failed');
      for (let __policyOnce29 = (!created) ? 1 : 0; __policyOnce29-- > 0;) { return 1; }
      selectedSession = created!;
      break __policyT2;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('use-bound-exact');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      selectedSession = boundExactMatch!;
      break __policyT2;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('rebind-bound-by-name');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      selectedSession = boundNameMatches[0]!;
      shouldRefreshSlotBinding = true;
      break __policyT2;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('create-bound-session');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      const created = await createAndMatch(boundBinding!.session.name, 'exec-create-bound-failed');
      for (let __policyOnce30 = (!created) ? 1 : 0; __policyOnce30-- > 0;) { return 1; }
      selectedSession = created!;
      shouldRefreshSlotBinding = true;
      break __policyT2;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('create-main');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      const created = await createAndMatch('main', 'exec-create-main-failed');
      for (let __policyOnce31 = (!created) ? 1 : 0; __policyOnce31-- > 0;) { return 1; }
      selectedSession = created!;
      break __policyT2;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('use-single');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      selectedSession = sessions[0]!;
      break __policyT2;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('use-main');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      selectedSession = mainSession!;
      break __policyT2;
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('reject-multiple-ambiguous');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      try {
        await connection.close('exec-session-ambiguous');
      } catch {}
      writeLine(
        context.stderr,
        `目标机器存在多个 session（${sessions.map((s) => s.name).join(', ')}），请使用 --session <name> 指定。`,
      );
      return 2;
    }
}
}
for (let __policyOnce32 = (shouldRefreshSlotBinding
    && resolved.boundSlot !== undefined
    && boundBinding !== undefined
    && sessionQuery === undefined
    && selectedSession.stableId !== boundBinding.session.stableId) ? 1 : 0; __policyOnce32-- > 0;) {
    try {
      await new SlotStore(context.store).saveIfUnchanged({
        slot: resolved.boundSlot!,
        expected: boundBinding,
        binding: { ...boundBinding!, session: selectedSession },
        signal: context.signal,
      });
    } catch {
      // Best-effort local slot refresh must never block remote command execution.
    }
  }
for (let __policyOnce33 = (!createdFreshWithCwd && ttlMs !== undefined && typeof connection.updateSessionTtl === 'function') ? 1 : 0; __policyOnce33-- > 0;) {
    await connection.updateSessionTtl({ sessionName: selectedSession.name, ttlMs }, context.signal).catch(() => undefined);
  }
const shellKind = detectExecShell(resolved.server.displayName, resolved.server.platform);
const effectiveCommand = cwd && !createdFreshWithCwd
    ? wrapCommandWithCwd(command, cwd, shellKind)
    : command;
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
let capturedStdout = '';
let capturedStderr = '';
const stdoutTarget = jsonOutput
    ? new Writable({
        write(chunk, _enc, cb) {
          capturedStdout += String(chunk);
          cb();
        },
      })
    : context.stdout;
const stderrTarget = jsonOutput
    ? new Writable({
        write(chunk, _enc, cb) {
          capturedStderr += String(chunk);
          cb();
        },
      })
    : context.stderr;
const result = await context.runExec({
    binding: execBinding,
    connection,
    command: effectiveCommand,
    shell: shellKind,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    stdout: stdoutTarget,
    stderr: stderrTarget,
    signal: context.signal,
  });
return (jsonOutput) ? (() => {
    writeLine(
      context.stdout,
      JSON.stringify(
        {
          ok: result.exitCode === 0,
          device: resolved.server.displayName,
          deviceId: resolved.server.deviceId,
          session: selectedSession.name,
          ...(cwd ? { cwd } : {}),
          exitCode: result.exitCode,
          timedOut: result.exitCode === 124,
          stdout: capturedStdout,
          ...(capturedStderr ? { stderr: capturedStderr } : {}),
          ...(result.message ? { message: result.message } : {}),
        },
        null,
        2,
      ),
    );
    return result.exitCode;
  })() : (async () => {
((result.message) ? (() => {
    writeLine(context.stderr, result.message);
  })() : undefined);
return result.exitCode;
})();
})();
})();
})();
}
