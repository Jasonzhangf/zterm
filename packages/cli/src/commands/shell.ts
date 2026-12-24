// @policy-pep: CLI command orchestration/IO only; decisions come from shared chips/tables.
import { hasHelp, usage, write, type MainContext } from './cli-context.js';
import { runExec, runSession } from './remote-ops.js';

export const SHELL_HELP = `用法：
  zterm shell init <slot|--device <nameOrId>> [--session <name>] [--cwd <path>] [--ttl <30m|2h|0>] [--json]
  zterm shell list <slot|--device <nameOrId>> [--json]
  zterm shell exec <slot|--device <nameOrId>> [--session <name>] [--cwd <path>] [--ttl <30m|2h|0>] [--timeout <ms|60s|2m>] [--json] [--] <command...>
  zterm shell cd <slot|--device <nameOrId>> [--session <name>] <path> [--json]
  zterm shell pwd <slot|--device <nameOrId>> [--session <name>] [--json]
  zterm shell close <slot|--device <nameOrId>> <sessionName>

面向 Agent 的有状态远端 Shell 封装：
  - 每个 --session <name> 在宿主机上对应彼此隔离的独立 session（默认 30m 闲置自动回收，--ttl 0 表示常驻）。
  - init 或 cd 设置好 CWD 后，后续同 --session 的 exec 会持续在该目录下执行，无需每次重复传路径。
`;

function extractFlag(args: string[], flag: string): { value?: string; rest: string[] } | { error: string } {
  const rest: string[] = [];
  let value: string | undefined;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === flag) {
      const next = args[i + 1];
      if (!next || next.startsWith('--')) {
        return { error: `${flag} 需要一个值。` };
      }
      value = next;
      i += 1;
    } else {
      rest.push(args[i]!);
    }
  }
  return { value, rest };
}

export async function runShellCommand(args: string[], context: MainContext): Promise<number> {
  if (args.length === 0 || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
    write(context.stdout, SHELL_HELP);
    return 0;
  }

  const [subcommand, ...rest] = args;
  if (hasHelp(rest)) {
    write(context.stdout, SHELL_HELP);
    return 0;
  }

  switch (subcommand) {
    case 'list':
    case 'ls':
      return runSession(['list', ...rest], context);

    case 'close':
    case 'rm':
    case 'kill':
      return runSession(['delete', ...rest], context);

    case 'exec':
      return runExec(rest, context);

    case 'init': {
      const parsedSession = extractFlag(rest, '--session');
      if ('error' in parsedSession) return usage(context.stderr, parsedSession.error);
      const sessionName = parsedSession.value ?? 'main';
      return runExec([...parsedSession.rest, '--session', sessionName, '--', 'pwd'], context);
    }

    case 'cd': {
      const parsedJson = rest.filter((a) => a !== '--json');
      const hasJson = parsedJson.length !== rest.length;
      const targetPath = parsedJson[parsedJson.length - 1];
      if (!targetPath || targetPath.startsWith('-')) {
        return usage(context.stderr, 'zterm shell cd <slot|--device <nameOrId>> [--session <name>] <path> [--json]');
      }
      const prefix = parsedJson.slice(0, -1);
      return runExec(
        [...prefix, '--cwd', targetPath, ...(hasJson ? ['--json'] : []), '--', 'pwd'],
        context,
      );
    }

    case 'pwd':
      return runExec([...rest, '--', 'pwd'], context);

    default:
      return usage(context.stderr, `未知 shell 子命令：${subcommand}`);
  }
}
