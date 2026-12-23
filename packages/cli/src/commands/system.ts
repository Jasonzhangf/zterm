// @policy-table
import {
  BUNDLED_SKILL_NAMES,
  installSkill,
  readBundledSkill,
  type BundledSkillName,
  type SkillInstallTarget,
} from './skill.js';
import { ensureStoredCliAuth, readStoredCliAuth } from './auth.js';
import {
  evaluateCliSubcommandTable,
  isUsageError,
  optionValue,
  refreshAuthenticatedAccount,
  usage,
  write,
  writeLine,
  type CliSubcommandRow,
  type MainContext,
} from './cli-context.js';

export const SKILL_HELP = `用法：
  zterm skill install [--target all|agents|gemini|codex|project] [--dir <path>]
  zterm skill show [zterm-cli|zterm-file-hub]

安装或查看随 @jsonstudio/zterm-cli 自带的 Agent Skills（zterm-cli 与 zterm-file-hub）。
默认 --target all 会写入 ~/.agents/skills/、~/.gemini/config/skills/ 与 ~/.codex/skills/。
`;

const SKILL_ALLOWED_TARGETS = new Set<SkillInstallTarget>(['all', 'agents', 'gemini', 'codex', 'project']);

type UpgradeResult = Awaited<ReturnType<MainContext['upgrade']>>;

const UPGRADE_INSTALLATION_STATE_TABLE: Readonly<
  Partial<Record<UpgradeResult['installationState'], (result: UpgradeResult) => string>>
> = {
  updated: (r) => `CLI 已升级：${r.beforeVersion} -> ${r.observedVersion ?? r.requestedVersion}`,
  unchanged: (r) => `CLI 已是版本 ${r.beforeVersion}。`,
};

export async function runUpgrade(args: string[], context: MainContext): Promise<number> {
const registry = optionValue(args, '--registry');
return (isUsageError(registry)) ? (() => { return usage(context.stderr, registry.usageMessage); })() : (args.length !== (registry === undefined ? 0 : 2)) ? (() => {
    return usage(context.stderr, 'zterm upgrade [--registry <url>]');
  })() : (async () => {
const hadStoredAuth = Boolean(
    await readStoredCliAuth(context.store, context.signal).catch(() => undefined),
  );
const result = await context.upgrade({
    ...(registry === undefined ? {} : { registry }),
    signal: context.signal,
  });
const formatSuccess = UPGRADE_INSTALLATION_STATE_TABLE[result.installationState];
return (formatSuccess) ? (async () => {
    writeLine(context.stdout, formatSuccess(result));
    const ensuredAuth = await ensureStoredCliAuth({
      store: context.store,
      accountClient: context.accountClient,
      signal: context.signal,
    }).catch(() => undefined);
    for (let __policyOnce1 = (ensuredAuth) ? 1 : 0; __policyOnce1-- > 0;) {
      await refreshAuthenticatedAccount(
        ensuredAuth!,
        context.accountClient,
        context.signal,
        { store: context.store, forceRefresh: true },
      ).catch(() => undefined);
      ((!hadStoredAuth) ? (() => {
        writeLine(context.stdout, '已自动补齐并保持本机 CLI 登录态。');
      })() : undefined);
    }
    return 0;
  })() : (async () => {
writeLine(context.stderr, result.error?.message ?? 'CLI 升级后的安装状态未验证。');
writeLine(context.stderr, '未自动回滚；请检查当前 npm 全局安装入口。');
return 1;
})();
})();
}

async function runDaemonQuery(
  name: 'status' | 'config',
  rest: string[],
  context: MainContext,
): Promise<number> {
return (rest.length !== 0) ? (() => { return usage(context.stderr, `zterm daemon ${name}`); })() : (async () => {
const fn = name === 'status' ? context.daemonStatus : context.daemonConfig;
const result = await fn({ signal: context.signal });
((result.stdout) ? (() => { write(context.stdout, result.stdout); })() : undefined);
((result.stderr) ? (() => { write(context.stderr, result.stderr); })() : undefined);
return result.exitCode ?? (result.signal || result.error ? 1 : 0);
})();
}

export const DAEMON_SUBCOMMAND_TABLE: readonly CliSubcommandRow<MainContext>[] = [
  {
    name: 'install',
    run: async (installArgs, context) => {
const registry = optionValue(installArgs, '--registry');
return (isUsageError(registry)) ? (() => { return usage(context.stderr, registry.usageMessage); })() : (async () => {
const version = optionValue(installArgs, '--version');
return (isUsageError(version)) ? (() => { return usage(context.stderr, version.usageMessage); })() : (installArgs.includes('--no-start')) ? (() => {
        return usage(
          context.stderr,
          '--no-start 已移除：daemon install 现在只安装和验证，不执行服务激活。',
        );
      })() : (async () => {
const expectedLength = (registry === undefined ? 0 : 2) + (version === undefined ? 0 : 2);
return (installArgs.length !== expectedLength) ? (() => {
        return usage(context.stderr, 'zterm daemon install [--version <version>] [--registry <url>]');
      })() : (async () => {
const result = await context.daemonInstall({
        ...(registry === undefined ? {} : { registry }),
        ...(version === undefined ? {} : { version }),
        signal: context.signal,
      });
return (result.error) ? (() => {
        writeLine(context.stderr, result.error.message);
        return 1;
      })() : (async () => {
writeLine(
        context.stdout,
        `daemon 安装完成${result.installedVersion ? `：${result.installedVersion}` : ''}`,
      );
writeLine(context.stdout, '安装命令未执行服务激活；现有服务状态保持不变。');
return 0;
})();
})();
})();
})();
},
  },
  { name: 'status', run: (rest, ctx) => runDaemonQuery('status', rest, ctx) },
  { name: 'config', run: (rest, ctx) => runDaemonQuery('config', rest, ctx) },
];

export async function runDaemon(args: string[], context: MainContext): Promise<number> {
  return evaluateCliSubcommandTable(DAEMON_SUBCOMMAND_TABLE, args, context, {
    onUnknown: () => usage(context.stderr, 'zterm daemon install|status|config'),
  });
}

export const SKILL_SUBCOMMAND_TABLE: readonly CliSubcommandRow<MainContext>[] = [
  {
    name: 'show',
    run: (rest, context) => {
return (rest.length > 1) ? (() => { return usage(context.stderr, 'zterm skill show [zterm-cli|zterm-file-hub]'); })() : (() => {
const requested = rest[0] ?? 'zterm-cli';
return (!BUNDLED_SKILL_NAMES.includes(requested as BundledSkillName)) ? (() => {
        return usage(context.stderr, `未知内置 skill：${requested}（可选：zterm-cli | zterm-file-hub）`);
      })() : (() => {
write(context.stdout, readBundledSkill(requested as BundledSkillName));
return 0;
})();
})();
},
  },
  {
    name: 'install',
    helpText: SKILL_HELP,
    run: (rest, context) => {
const targetValue = optionValue(rest, '--target');
return (isUsageError(targetValue)) ? (() => { return usage(context.stderr, targetValue.usageMessage); })() : (targetValue !== undefined && !SKILL_ALLOWED_TARGETS.has(targetValue as SkillInstallTarget)) ? (() => {
        return usage(context.stderr, '--target 仅支持 all|agents|gemini|codex|project。');
      })() : (() => {
const dirValue = optionValue(rest, '--dir');
return (isUsageError(dirValue)) ? (() => { return usage(context.stderr, dirValue.usageMessage); })() : (() => {
const expectedLen = (targetValue === undefined ? 0 : 2) + (dirValue === undefined ? 0 : 2);
return (rest.length !== expectedLen) ? (() => {
        return usage(context.stderr, 'zterm skill install [--target all|agents|gemini|codex|project] [--dir <path>]');
      })() : (() => {
const result = installSkill({
        ...(targetValue === undefined ? {} : { target: targetValue as SkillInstallTarget }),
        ...(dirValue === undefined ? {} : { projectDir: dirValue }),
      });
for (const entry of result.installedEntries) {
        writeLine(context.stdout, `已安装 ${entry.skillName} skill：${entry.path}`);
      }
for (const path of result.skippedSymlinks) {
        writeLine(context.stdout, `已跳过符号链接目录（与主目录共用）：${path}`);
      }
return 0;
})();
})();
})();
},
  },
];

export async function runSkill(args: string[], context: MainContext): Promise<number> {
  return evaluateCliSubcommandTable(SKILL_SUBCOMMAND_TABLE, args, context, {
    onHelp: () => {
      write(context.stdout, SKILL_HELP);
      return 0;
    },
    writeSubcommandHelp: (text, ctx) => {
      write(ctx.stdout, text);
      return 0;
    },
    onUnknown: () => usage(context.stderr, 'zterm skill install|show'),
  });
}
