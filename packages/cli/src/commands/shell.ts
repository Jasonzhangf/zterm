// @policy-table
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
    for (const __policyCond1 of [(args[i] === flag)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      const next = args[i + 1];
      for (let __policyOnce1 = (!next || next.startsWith('--')) ? 1 : 0; __policyOnce1-- > 0;) {
        return { error: `${flag} 需要一个值。` };
      }
      value = next;
      i += 1;
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
      rest.push(args[i]!);
    } }
  }
  return { value, rest };
}

export async function runShellCommand(args: string[], context: MainContext): Promise<number> {
return (args.length === 0 || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') ? (() => {
    write(context.stdout, SHELL_HELP);
    return 0;
  })() : (() => {
const [subcommand, ...rest] = args;
return (hasHelp(rest)) ? (() => {
    write(context.stdout, SHELL_HELP);
    return 0;
  })() : (() => {
__policySw1: {
const __policyDisc1 = (subcommand);
let __policyActive1 = false;
__policyActive1 = __policyActive1 || __policyDisc1 === ('list');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('ls');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return runSession(['list', ...rest], context);
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('close');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('rm');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('kill');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return runSession(['delete', ...rest], context);
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('exec');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return runExec(rest, context);
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('init');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      const parsedSession = extractFlag(rest, '--session');
      for (let __policyOnce2 = ('error' in parsedSession) ? 1 : 0; __policyOnce2-- > 0;) { return usage(context.stderr, (parsedSession as { error: string }).error); }
      const parsedOk = parsedSession as { value?: string; rest: string[] };
      const sessionName = parsedOk.value ?? 'main';
      return runExec([...parsedOk.rest, '--session', sessionName, '--', 'pwd'], context);
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('cd');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
{
      const parsedJson = rest.filter((a) => a !== '--json');
      const hasJson = parsedJson.length !== rest.length;
      const targetPath = parsedJson[parsedJson.length - 1];
      for (let __policyOnce3 = (!targetPath || targetPath.startsWith('-')) ? 1 : 0; __policyOnce3-- > 0;) {
        return usage(context.stderr, 'zterm shell cd <slot|--device <nameOrId>> [--session <name>] <path> [--json]');
      }
      const prefix = parsedJson.slice(0, -1);
      return runExec(
        [...prefix, '--cwd', targetPath, ...(hasJson ? ['--json'] : []), '--', 'pwd'],
        context,
      );
    }
}
__policyActive1 = __policyActive1 || __policyDisc1 === ('pwd');
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return runExec([...rest, '--', 'pwd'], context);
}
__policyActive1 = __policyActive1 || true;
for (let __policyRun1 = __policyActive1 ? 1 : 0; __policyRun1-- > 0;) {
return usage(context.stderr, `未知 shell 子命令：${subcommand}`);
}
return 0;
}
})();
})();
}
