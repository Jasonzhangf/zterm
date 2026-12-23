// @policy-table
import { basename } from 'node:path';
import { AccountClient } from './account-client.js';
import { createApplicationConnection } from './application-connection.js';
import { loginCommand, loginFromDaemonCommand, logoutCommand } from './commands/auth.js';
import { resolveSlotCommand, selectSlotCommand } from './commands/slots.js';
import { runCpCommand } from './commands/cp.js';
import { runDeliverCommand } from './commands/deliver.js';
import { runHubCommand } from './commands/hub.js';
import { runSyncCommand } from './commands/sync.js';
import {
  getDaemonConfig,
  getDaemonStatus,
  installDaemon,
} from './daemon-management.js';
import { createNodePrompts } from './prompts.js';
import { runExecSession } from './exec-session.js';
import { readBundledApiDoc } from './commands/api-doc.js';
import { upgradeCli } from './release.js';
import { runAppCommand } from './commands/app-messaging.js';
import { runCuCommand } from './commands/cu.js';
import {
  commandExitCode,
  isUsageError,
  parseSlot,
  printCommandFailure,
  printMappedError,
  usage,
  write,
  writeLine,
  type MainAccountClient,
  type MainContext,
  type MainOptions,
} from './commands/cli-context.js';
import { runDaemon, runSkill, runUpgrade } from './commands/system.js';
import { runExec, runSession } from './commands/remote-ops.js';
import { runShellCommand } from './commands/shell.js';
import { launchBinding, runSlot, runSlotList } from './commands/slot-cli.js';
import { runTerminalSession } from './terminal-session.js';
import { SharedConfigStore } from '../../shared/src/node/shared-config.js';

export type { MainAccountClient, MainOptions };


declare const __ZTERM_CLI_VERSION__: string;

const CLI_VERSION = typeof __ZTERM_CLI_VERSION__ === 'string'
  ? __ZTERM_CLI_VERSION__
  : '0.0.0';

const HELP = `用法：
  zterm <slot>
  zterm
  zterm list
  zterm exec <slot|--device <nameOrId>> [--session <name>] [--cwd <path>] [--ttl <30m|2h|0>] [--timeout <ms>] [--json] [--] <command...>
  zterm shell init|list|exec|cd|pwd|close [--help]
  zterm session list <slot|--device <nameOrId>> [--json]
  zterm session create <slot|--device <nameOrId>> <sessionName> [--cwd <path>]
  zterm session rename <slot|--device <nameOrId>> <sessionName> <nextSessionName>
  zterm session delete <slot|--device <nameOrId>> <sessionName>
  zterm skill install [--target all|agents|gemini|codex|project] [--dir <path>]
  zterm skill show
  zterm login [--from-config | --from-daemon]
  zterm logout
  zterm slot list
  zterm slot rename <slot> <name>
  zterm slot pull <slot>
  zterm slot pull --all
  zterm slot push <slot>
  zterm slot push --all
  zterm slot set <slot> [--device <nameOrId>] [--session <name>] [--alias <name>] [--width-mode adaptive-phone|mirror-fixed]
  zterm upgrade [--registry <url>]
  zterm daemon install [--version <version>] [--registry <url>]
  zterm daemon status
  zterm daemon config
  zterm cp <localFile> <target>[:<remoteDir>] [--bandwidth-kbps <kbps>] [--no-resume] [--json]
  zterm cp <target>:<remoteFile> <localPath> [--bandwidth-kbps <kbps>] [--no-resume] [--json]
  zterm deliver --file <path> [--to <device1,device2|all>] [--device <target>] [--agent <@agent>] [--message <text>] [--json]
  zterm deliver list|status [<attachmentId>] [--json]
  zterm hub put|list|get|rm [--help]
  zterm sync publish|pull|schedule|status [--help]
  zterm app stream|send|send-file|status|ack|consume
  zterm cu status|targets|screenshot|tree|claim|act|handoff|release|stop|config [--help]
  zterm api --help
  zterm help [api]
  zterm --help
  zterm --version

公用多应用互联 API（免 CLI，标准 HTTP + SSE）：
  运行期发现：~/.zterm/daemon-runtime.json（权限 0600，含 baseUrl / wsUrl / localToken / deviceId）
  本地接口：  /v1/health · /v1/auth/{status,login,logout} · /v1/apps/{register,heartbeat} · /v1/directory?appId=<id> · /v1/messages/{send,stream,ack,consume,status}
  云端接口：  /api/auth/{login,refresh,logout,me} · /api/directory?appId=<id>
  完整文档与 curl 示例：运行 zterm help api 或 zterm api --help
`;


async function runLogin(args: string[], context: MainContext): Promise<number> {
return (args.length > 1
    || (args.length === 1 && args[0] !== '--from-config' && args[0] !== '--from-daemon')) ? (() => {
    return usage(context.stderr, 'zterm login [--from-config | --from-daemon]');
  })() : (async () => {
const result = args[0] === '--from-daemon'
    ? await loginFromDaemonCommand({
        store: context.store,
        account: context.accountClient,
        signal: context.signal,
      })
    : await loginCommand({
        store: context.store,
        account: context.accountClient,
        prompts: context.prompts,
        fromConfig: args[0] === '--from-config',
        signal: context.signal,
      });
return (result.kind === 'ok') ? (() => {
    writeLine(
      context.stdout,
      `登录成功：${result.value.username} @ ${result.value.relayBaseUrl}`,
    );
    return 0;
  })() : (result.kind === 'cancelled') ? (() => {
    writeLine(context.stderr, '登录已取消。');
    return 130;
  })() : (async () => {
printCommandFailure(result, context.stderr);
return commandExitCode(result);
})();
})();
}

async function runLogout(args: string[], context: MainContext): Promise<number> {
return (args.length > 0) ? (() => { return usage(context.stderr, 'zterm logout'); })() : (async () => {
const result = await logoutCommand({
    store: context.store,
    signal: context.signal,
  });
return (result.kind === 'ok') ? (() => {
    writeLine(context.stdout, result.value.message);
    return 0;
  })() : (result.kind === 'cancelled') ? (() => {
    writeLine(context.stderr, '登出已取消。');
    return 130;
  })() : (async () => {
printCommandFailure(result, context.stderr);
return commandExitCode(result);
})();
})();
}

interface CliGlobalShortcutRow {
  readonly matches: (argv: readonly string[]) => boolean;
  readonly run: (context: MainContext) => number;
}

const CLI_GLOBAL_FLAG_TABLE: readonly CliGlobalShortcutRow[] = [
  { matches: (argv) => argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h'), run: (ctx) => { write(ctx.stdout, HELP); return 0; } },
  { matches: (argv) => argv.length === 2 && (argv[0] === '--help' || argv[0] === '-h') && argv[1] === 'api', run: (ctx) => { write(ctx.stdout, readBundledApiDoc()); return 0; } },
  { matches: (argv) => argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v'), run: (ctx) => { writeLine(ctx.stdout, `zterm ${CLI_VERSION}`); return 0; } },
];

type CliSubcommandHandler = (args: string[], context: MainContext) => Promise<number> | number;

const CLI_COMMAND_SPEC_TABLE: Readonly<Record<string, CliSubcommandHandler>> = {
  list: runSlotList,
  exec: runExec,
  shell: runShellCommand,
  session: runSession,
  skill: runSkill,
  login: runLogin,
  logout: runLogout,
  slot: runSlot,
  upgrade: runUpgrade,
  daemon: runDaemon,
  cp: runCpCommand,
  deliver: runDeliverCommand,
  hub: runHubCommand,
  sync: runSyncCommand,
  app: runAppCommand,
  cu: runCuCommand,
  api: (args, ctx) => {
return (args.length === 0 || (args.length === 1 && (args[0] === '--help' || args[0] === '-h' || args[0] === 'doc' || args[0] === 'help'))) ? (() => {
      write(ctx.stdout, readBundledApiDoc());
      return 0;
    })() : (() => {
return usage(ctx.stderr, 'zterm api --help');
})();
},
  help: (args, ctx) => {
return (args.length === 0) ? (() => { write(ctx.stdout, HELP); return 0; })() : (args.length === 1 && args[0] === 'api') ? (() => { write(ctx.stdout, readBundledApiDoc()); return 0; })() : (() => {
return usage(ctx.stderr, 'zterm help [api]');
})();
},
};

async function dispatch(argv: string[], context: MainContext): Promise<number> {
const globalFlagRow = CLI_GLOBAL_FLAG_TABLE.find((row) => row.matches(argv));
return (globalFlagRow) ? (() => { return globalFlagRow.run(context); })() : (async () => {
const [command, ...args] = argv;
return (command === undefined) ? (async () => {
const selected = await selectSlotCommand({ store: context.store, prompts: context.prompts, signal: context.signal });
return (selected.kind !== 'ok') ? (() => {
return (selected.kind === 'cancelled') ? (() => { writeLine(context.stderr, '槽位选择已取消。'); return 130; })() : (() => {
printCommandFailure(selected, context.stderr);
return commandExitCode(selected);
})();
})() : (async () => {
return launchBinding(selected.value.binding, context);
})();
})() : (/^\d+$/.test(command)) ? (async () => {
return (args.length > 0) ? (() => { return usage(context.stderr, 'zterm <slot>'); })() : (async () => {
const slot = parseSlot(command);
return (slot === undefined) ? (() => { return usage(context.stderr, '槽位编号必须是大于等于 1 的整数。'); })() : (async () => {
const resolved = await resolveSlotCommand({ store: context.store, slot, signal: context.signal });
return (resolved.kind !== 'ok') ? (() => {
return (resolved.kind === 'cancelled') ? (() => { writeLine(context.stderr, '读取槽位已取消。'); return 130; })() : (() => {
printCommandFailure(resolved, context.stderr);
return commandExitCode(resolved);
})();
})() : (async () => {
return launchBinding(resolved.value.binding, context);
})();
})();
})();
})() : (async () => {
const handler = Object.hasOwn(CLI_COMMAND_SPEC_TABLE, command)
    ? CLI_COMMAND_SPEC_TABLE[command]
    : undefined;
return handler ? handler(args, context) : usage(context.stderr, `未知命令：${command}`);
})();
})();
}

export async function runMain(
  argv: readonly string[],
  options: MainOptions = {},
): Promise<number> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const signal = options.signal ?? new AbortController().signal;
  const context: MainContext = {
    store: options.store ?? new SharedConfigStore(),
    accountClient: options.accountClient ?? new AccountClient(),
    prompts: options.prompts ?? createNodePrompts({
      input: options.stdin ?? process.stdin,
      output: stdout,
      signal,
    }),
    stdin: options.stdin ?? process.stdin,
    stdout,
    stderr,
    signal,
    connectionFactory: options.connectionFactory ?? createApplicationConnection,
    upgrade: options.upgrade ?? upgradeCli,
    daemonInstall: options.daemonInstall ?? installDaemon,
    daemonStatus: options.daemonStatus ?? getDaemonStatus,
    daemonConfig: options.daemonConfig ?? getDaemonConfig,
    runTerminal: options.runTerminal ?? runTerminalSession,
    runExec: options.runExec ?? runExecSession,
  };

  try {
    return await dispatch([...argv], context);
  } catch (error) {
    for (let __policyOnce1 = (isUsageError(error)) ? 1 : 0; __policyOnce1-- > 0;) { return usage(stderr, (error as { usageMessage: string }).usageMessage); }
    for (let __policyOnce2 = (context.signal.aborted || (error instanceof Error && error.name === 'AbortError')) ? 1 : 0; __policyOnce2-- > 0;) {
      writeLine(stderr, '操作已取消。');
      return 130;
    }
    printMappedError(error, stderr);
    return 1;
  }
}

function isCliEntry() {
  const name = basename(process.argv[1] ?? '').toLowerCase();
  return name === 'zterm' || name === 'zterm.mjs' || name === 'main.mjs';
}

((isCliEntry()) ? (() => {
  const controller = new AbortController();
  const signals: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  const handlers = signals.map((signal) => {
    const handler = () => controller.abort(new Error(signal));
    process.once(signal, handler);
    return { signal, handler };
  });
  void runMain(process.argv.slice(2), { signal: controller.signal })
    .then((exitCode) => {
      process.exitCode = exitCode;
    })
    .catch(() => {
      process.exitCode = 1;
    })
    .finally(() => {
      for (const { signal, handler } of handlers) {
        process.removeListener(signal, handler);
      }
    });
})() : undefined);
