import {
  installSkill,
  readBundledSkill,
  type SkillInstallTarget,
} from './skill.js';
import {
  hasHelp,
  isUsageError,
  optionValue,
  usage,
  write,
  writeLine,
  type MainContext,
} from './cli-context.js';

export const SKILL_HELP = `用法：
  zterm skill install [--target all|agents|gemini|codex|project] [--dir <path>]
  zterm skill show

安装或查看随 @jsonstudio/zterm-cli 自带的 zterm-cli Agent Skill。
默认 --target all 会写入 ~/.agents/skills/zterm-cli/、~/.gemini/config/skills/zterm-cli/ 与 ~/.codex/skills/zterm-cli/。
`;

export async function runUpgrade(args: string[], context: MainContext): Promise<number> {
  const registry = optionValue(args, '--registry');
  if (isUsageError(registry)) {
    return usage(context.stderr, registry.usageMessage);
  }
  if (args.length !== (registry === undefined ? 0 : 2)) {
    return usage(context.stderr, 'zterm upgrade [--registry <url>]');
  }
  const result = await context.upgrade({
    ...(registry === undefined ? {} : { registry }),
    signal: context.signal,
  });
  if (result.installationState === 'updated') {
    writeLine(
      context.stdout,
      `CLI 已升级：${result.beforeVersion} -> ${result.observedVersion ?? result.requestedVersion}`,
    );
    return 0;
  }
  if (result.installationState === 'unchanged') {
    writeLine(context.stdout, `CLI 已是版本 ${result.beforeVersion}。`);
    return 0;
  }
  writeLine(
    context.stderr,
    result.error?.message ?? 'CLI 升级后的安装状态未验证。',
  );
  writeLine(context.stderr, '未自动回滚；请检查当前 npm 全局安装入口。');
  return 1;
}

export async function runDaemon(args: string[], context: MainContext): Promise<number> {
  if (args[0] === 'install') {
    const registry = optionValue(args.slice(1), '--registry');
    if (isUsageError(registry)) return usage(context.stderr, registry.usageMessage);
    const version = optionValue(args.slice(1), '--version');
    if (isUsageError(version)) return usage(context.stderr, version.usageMessage);
    const installArgs = args.slice(1);
    if (installArgs.includes('--no-start')) {
      return usage(
        context.stderr,
        '--no-start 已移除：daemon install 现在只安装和验证，不执行服务激活。',
      );
    }
    const expectedLength =
      (registry === undefined ? 0 : 2)
      + (version === undefined ? 0 : 2);
    if (installArgs.length !== expectedLength) {
      return usage(
        context.stderr,
        'zterm daemon install [--version <version>] [--registry <url>]',
      );
    }
    const result = await context.daemonInstall({
      ...(registry === undefined ? {} : { registry }),
      ...(version === undefined ? {} : { version }),
      signal: context.signal,
    });
    if (result.error) {
      writeLine(context.stderr, result.error.message);
      return 1;
    }
    writeLine(
      context.stdout,
      `daemon 安装完成${result.installedVersion ? `：${result.installedVersion}` : ''}`,
    );
    writeLine(
      context.stdout,
      '安装命令未执行服务激活；现有服务状态保持不变。',
    );
    return 0;
  }

  if (args[0] === 'status' || args[0] === 'config') {
    if (args.length !== 1) return usage(context.stderr, `zterm daemon ${args[0]}`);
    const result = args[0] === 'status'
      ? await context.daemonStatus({ signal: context.signal })
      : await context.daemonConfig({ signal: context.signal });
    if (result.stdout) write(context.stdout, result.stdout);
    if (result.stderr) write(context.stderr, result.stderr);
    if (result.stdout || result.stderr || result.error) {
      return result.exitCode
        ?? (result.signal || result.error ? 1 : 0);
    }
    return result.exitCode ?? (result.signal || result.error ? 1 : 0);
  }

  return usage(context.stderr, 'zterm daemon install|status|config');
}

export function runSkill(args: string[], context: MainContext): number {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h') {
    write(context.stdout, SKILL_HELP);
    return 0;
  }
  const [subcommand, ...rest] = args;
  if (subcommand === 'show') {
    if (rest.length !== 0) return usage(context.stderr, 'zterm skill show');
    write(context.stdout, readBundledSkill());
    return 0;
  }
  if (subcommand !== 'install') {
    return usage(context.stderr, 'zterm skill install|show');
  }
  if (hasHelp(rest)) {
    write(context.stdout, SKILL_HELP);
    return 0;
  }
  const targetValue = optionValue(rest, '--target');
  if (isUsageError(targetValue)) return usage(context.stderr, targetValue.usageMessage);
  if (
    targetValue !== undefined
    && targetValue !== 'all'
    && targetValue !== 'agents'
    && targetValue !== 'gemini'
    && targetValue !== 'codex'
    && targetValue !== 'project'
  ) {
    return usage(context.stderr, '--target 仅支持 all|agents|gemini|codex|project。');
  }
  const dirValue = optionValue(rest, '--dir');
  if (isUsageError(dirValue)) return usage(context.stderr, dirValue.usageMessage);
  const expectedLen = (targetValue === undefined ? 0 : 2) + (dirValue === undefined ? 0 : 2);
  if (rest.length !== expectedLen) {
    return usage(context.stderr, 'zterm skill install [--target all|agents|gemini|codex|project] [--dir <path>]');
  }

  const result = installSkill({
    ...(targetValue === undefined ? {} : { target: targetValue as SkillInstallTarget }),
    ...(dirValue === undefined ? {} : { projectDir: dirValue }),
  });
  for (const path of result.installedPaths) {
    writeLine(context.stdout, `已安装 zterm-cli skill：${path}`);
  }
  for (const path of result.skippedSymlinks) {
    writeLine(context.stdout, `已跳过符号链接目录（与主目录共用）：${path}`);
  }
  return 0;
}
