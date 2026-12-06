import { basename } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { once } from 'node:events';
import { AccountClient, type AuthenticatedAccount } from './account-client.js';
import { createApplicationConnection } from './application-connection.js';
import type { SessionConnection } from './connection.js';
import { createAnsiProjection } from './ansi-projection.js';
import {
  loginCommand,
  logoutCommand,
  readStoredCliAuth,
  type CommandError,
  type StoredCliAuth,
} from './commands/auth.js';
import {
  matchServerChoice,
  matchSessionChoice,
  resolveSlotCommand,
  selectSlotCommand,
  serverChoices,
  sessionChoices,
  slotDisplayLabel,
  slotListCommand,
  slotRenameCommand,
  slotSetCommand,
  type SlotConnection,
  type SlotConnectionFactory,
  type SlotPreviewRenderer,
  type SlotServerChoice,
  type SlotSessionTarget,
} from './commands/slots.js';
import {
  slotSyncCommand,
  type SlotSyncCommandResult,
} from './commands/slot-sync.js';
import { runDeliverCommand } from './commands/deliver.js';
import {
  getDaemonConfig,
  getDaemonStatus,
  installDaemon,
} from './daemon-management.js';
import { createNodePrompts } from './prompts.js';
import { createRendererWindow } from './renderer-window.js';
import { runExecSession } from './exec-session.js';
import { readBundledApiDoc } from './commands/api-doc.js';
import { upgradeCli } from './release.js';
import { APP_HELP, runAppCommand } from './commands/app-messaging.js';
import {
  authSession,
  cleanupFailure,
  commandExitCode,
  hasHelp,
  isUsageError,
  MainCommandError,
  optionValue,
  parseSlot,
  printCommandFailure,
  printMappedError,
  refreshAuthenticatedAccount,
  sessionCatalog,
  usage,
  usageFailure,
  write,
  writeLine,
  type MainAccountClient,
  type MainContext,
  type MainOptions,
  type UsageError,
} from './commands/cli-context.js';
import { runDaemon, runSkill, runUpgrade } from './commands/system.js';
import { runExec, runSession } from './commands/remote-ops.js';
import type {
  CliSlotBinding,
  SlotListEntry,
  SlotSyncScope,
} from './slot-store.js';
import { runTerminalSession } from './terminal-session.js';
import type {
  RelayAccountDirectory,
  RelayEndpointCandidate,
} from '../../shared/src/connection/relay-directory.js';
import type { TerminalSnapshotResultPayload } from '../../shared/src/connection/protocol.js';
import { normalizeWireLines } from '../../shared/src/connection/terminal-buffer.js';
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
  zterm exec <slot|--device <nameOrId>> [--session <name>] [--timeout <ms>] [--] <command...>
  zterm session list <slot|--device <nameOrId>>
  zterm session create <slot|--device <nameOrId>> <sessionName> [--cwd <path>]
  zterm session rename <slot|--device <nameOrId>> <sessionName> <nextSessionName>
  zterm session delete <slot|--device <nameOrId>> <sessionName>
  zterm skill install [--target all|agents|gemini|codex|project] [--dir <path>]
  zterm skill show
  zterm login [--from-config]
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
  zterm deliver --file <path> [--to <device1,device2|all>] [--message <text>] [--json]
  zterm deliver list|status [<attachmentId>] [--json]
  zterm app stream|send|send-file|status|ack|consume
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

const SLOT_HELP = `用法：
  zterm slot list
  zterm slot rename <slot> <name>
  zterm slot pull <slot>
  zterm slot pull --all
  zterm slot push <slot>
  zterm slot push --all
  zterm slot set <slot> [--device <nameOrId>] [--session <name>] [--alias <name>] [--width-mode adaptive-phone|mirror-fixed]
  zterm slot --help
`;


const SLOT_LIST_HELP = `用法：
  zterm list
  zterm slot list

列出本地已配置的槽位（slot >= 1，无上限）；已登录时同时显示 Relay 上所有设备的在线状态、IP/endpoint、session 以及槽位绑定关系。
可用 zterm slot rename <slot> <name> 为槽位设置或修改本地别名。
`;

const SLOT_RENAME_HELP = `用法：
  zterm slot rename <slot> <name>

只修改本地槽位别名，不修改绑定的机器或 session，也不需要登录。
名称包含空格时请使用引号，例如：zterm slot rename 1 "工作台"。
`;

const SLOT_PULL_HELP = `用法：
  zterm slot pull <slot>
  zterm slot pull --all

pull <slot>  用云端槽位 N 替换本地槽位 N。
pull --all   用当前账号的云端配置替换该账号的本地槽位；
             删除该账号在云端不存在的本地槽位。
             已配置的空云端列表会清空该账号的本地槽位。
尚未配置云端列表时，pull 不修改本地配置。
同步只复制别名、绑定和宽度设置，不复制登录信息，也不连接或创建 session。
`;

const SLOT_PUSH_HELP = `用法：
  zterm slot push <slot>
  zterm slot push --all

push <slot>  用本地槽位 N 替换当前账号的云端槽位 N，保留其他云端槽位。
push --all   用当前账号的本地槽位替换该账号全部云端槽位；
             空本地列表会清空该账号的云端槽位。
同步只复制别名、绑定和宽度设置，不复制登录信息，也不连接或创建 session。
`;

type CloudSlotAccountClient = Pick<
  AccountClient,
  'readSlotConfig' | 'replaceSlotConfig' | 'replaceSlot'
>;

function exactServer(
  account: AuthenticatedAccount,
  server: { deviceId: string; daemonHostId: string },
) {
  const matches = account.directory.devices.filter(
    (device) => device.deviceId === server.deviceId,
  );
  const device = matches.length === 1 ? matches[0] : undefined;
  if (!device?.daemon || device.daemon.hostId !== server.daemonHostId) {
    throw new MainCommandError(
      'server_identity_changed',
      '槽位绑定的服务器已变化或不再可从当前账号访问。',
      '请重新运行 zterm slot set <slot>。',
    );
  }
  return device;
}

function validateBinding(binding: CliSlotBinding) {
  if (
    !binding.account.relayBaseUrl
    || !binding.account.userId
    || !binding.server.deviceId
    || !binding.server.daemonHostId
    || !binding.session.stableId
    || !binding.session.name
    || (binding.session.backend !== 'tmux' && binding.session.backend !== 'herdr')
    || (binding.widthMode !== 'adaptive-phone' && binding.widthMode !== 'mirror-fixed')
  ) {
    throw new MainCommandError(
      'slot_invalid',
      '槽位绑定缺少完整的账号、服务器或 session 身份。',
      '请重新运行 zterm slot set <slot>。',
    );
  }
}

async function prepareSlotAccount(
  auth: StoredCliAuth,
  binding: CliSlotBinding,
  accountClient: Pick<AccountClient, 'me' | 'directory'>,
  signal: AbortSignal,
) {
  if (
    auth.relayBaseUrl !== binding.account.relayBaseUrl
    || auth.userId !== binding.account.userId
  ) {
    throw new MainCommandError(
      'slot_auth_mismatch',
      '槽位绑定的账号与当前登录态不一致。',
      '请重新登录或重新配置该槽位。',
    );
  }
  const account = await refreshAuthenticatedAccount(auth, accountClient, signal);
  exactServer(account, binding.server);
  return account;
}

function slotConnection(
  connection: SessionConnection,
): SlotConnection {
  return {
    listSessions: async () => sessionCatalog(await connection.listSessions()),
    readSnapshot: (target: SlotSessionTarget, maxLines: number) =>
      connection.readSnapshot({
        backend: target.backend,
        stableId: target.stableId,
        maxLines,
      }),
    close: async (reason: string) => {
      connection.close(reason);
    },
  };
}

function createSlotConnectionFactory(
  accountClient: Pick<AccountClient, 'me' | 'directory'>,
  connectionFactory: typeof createApplicationConnection,
): SlotConnectionFactory {
  return async (options) => {
    const account = await refreshAuthenticatedAccount(
      options.account,
      accountClient,
      options.signal ?? new AbortController().signal,
    );
    exactServer(account, options.server);
    const connection = await connectionFactory(
      account,
      {
        deviceId: options.server.deviceId,
        daemonHostId: options.server.daemonHostId,
      },
      options.signal,
    );
    return slotConnection(connection);
  };
}

async function renderSnapshotPreview(
  snapshot: TerminalSnapshotResultPayload,
  target: SlotSessionTarget,
  stdout: Writable,
): Promise<void> {
  if (snapshot.status === 'failed') {
    writeLine(stdout, `无法预览 ${target.name}：${snapshot.code}`);
    return;
  }
  if (snapshot.status === 'unavailable') {
    writeLine(stdout, `无法预览 ${target.name}：${snapshot.reason}`);
    return;
  }

  const { body } = snapshot;
  const normalized = normalizeWireLines(body.lines, body.cols);
  const lines = new Map<number, readonly (typeof normalized)[number]['cells'][number][]>();
  for (const line of normalized) {
    lines.set(line.index, line.cells);
  }
  const renderer = createRendererWindow({
    visibleRows: body.rows,
    visibleCols: body.cols,
  });
  const renderSnapshot = renderer.commit({
    revision: body.revision,
    latestEndIndex: snapshot.head.latestEndIndex,
    availableStartIndex: snapshot.head.availableStartIndex ?? 0,
    availableEndIndex: snapshot.head.availableEndIndex ?? snapshot.head.latestEndIndex,
    startIndex: body.startIndex,
    endIndex: body.endIndex,
    cols: body.cols,
    rows: body.rows,
    lines,
    cursor: body.cursor ?? null,
  });
  const projection = createAnsiProjection({
    write: (data) => stdout.write(data),
  });
  const commit = projection.commit(renderSnapshot);
  if (commit.blocked) await once(stdout, 'drain');
  if (!stdout.write('\x1b[0m\x1b[?25h')) await once(stdout, 'drain');
  writeLine(stdout, `\n预览：${target.name} · ${target.backend}`);
}

async function launchBinding(
  binding: CliSlotBinding,
  context: MainContext,
): Promise<number> {
  validateBinding(binding);
  const auth = await readStoredCliAuth(context.store, context.signal);
  if (!auth) {
    writeLine(context.stderr, '尚未登录或本机登录态缺少服务器配置。');
    writeLine(context.stderr, '请先运行 zterm login。');
    return 1;
  }

  let connection: SessionConnection | undefined;
  try {
    const account = await prepareSlotAccount(
      auth,
      binding,
      context.accountClient,
      context.signal,
    );
    connection = await context.connectionFactory(
      account,
      {
        deviceId: binding.server.deviceId,
        daemonHostId: binding.server.daemonHostId,
      },
      context.signal,
    );
    const result = await context.runTerminal({
      store: context.store,
      binding,
      connection,
      signal: context.signal,
    });
    if (result.message) {
      writeLine(result.exitCode === 0 ? context.stdout : context.stderr, result.message);
    }
    return result.exitCode;
  } catch (error) {
    if (context.signal.aborted) {
      writeLine(context.stderr, '操作已取消。');
      return 130;
    }
    printMappedError(error, context.stderr, '无法连接槽位绑定的 session。');
    return 1;
  } finally {
    if (connection) {
      connection.close('main-terminal-complete');
    }
  }
}

async function runLogin(args: string[], context: MainContext): Promise<number> {
  if (args.length > 1 || (args.length === 1 && args[0] !== '--from-config')) {
    return usage(context.stderr, 'zterm login [--from-config]');
  }
  const result = await loginCommand({
    store: context.store,
    account: context.accountClient,
    prompts: context.prompts,
    fromConfig: args[0] === '--from-config',
    signal: context.signal,
  });
  if (result.kind === 'ok') {
    writeLine(
      context.stdout,
      `登录成功：${result.value.username} @ ${result.value.relayBaseUrl}`,
    );
    return 0;
  }
  if (result.kind === 'cancelled') {
    writeLine(context.stderr, '登录已取消。');
    return 130;
  }
  printCommandFailure(result, context.stderr);
  return commandExitCode(result);
}

async function runLogout(args: string[], context: MainContext): Promise<number> {
  if (args.length > 0) return usage(context.stderr, 'zterm logout');
  const result = await logoutCommand({
    store: context.store,
    signal: context.signal,
  });
  if (result.kind === 'ok') {
    writeLine(context.stdout, result.value.message);
    return 0;
  }
  if (result.kind === 'cancelled') {
    writeLine(context.stderr, '登出已取消。');
    return 130;
  }
  printCommandFailure(result, context.stderr);
  return commandExitCode(result);
}

function formatDeviceEndpoints(endpoints: readonly RelayEndpointCandidate[]): string {
  const formatted: string[] = [];
  const seen = new Set<string>();
  for (const endpoint of endpoints) {
    let label: string = endpoint.kind;
    if (endpoint.host) {
      label = `${endpoint.kind}:${endpoint.host}${endpoint.port ? `:${endpoint.port}` : ''}`;
    } else if (endpoint.wsUrl) {
      label = `${endpoint.kind}:${endpoint.wsUrl}`;
    }
    if (!seen.has(label)) {
      seen.add(label);
      formatted.push(label);
    }
  }
  return formatted.length > 0 ? formatted.join(', ') : '-';
}

async function loadBestEffortDirectory(
  context: MainContext,
): Promise<RelayAccountDirectory | undefined> {
  try {
    const auth = await readStoredCliAuth(context.store, context.signal);
    if (!auth) return undefined;
    return await context.accountClient.directory(
      { relayBaseUrl: auth.relayBaseUrl, accessToken: auth.accessToken },
      context.signal,
    );
  } catch {
    return undefined;
  }
}

function findDeviceForSlot(
  entry: SlotListEntry,
  directory: RelayAccountDirectory,
) {
  return directory.devices.find(
    (device) =>
      device.deviceId === entry.binding.server.deviceId ||
      (device.daemon !== null &&
        device.daemon.hostId === entry.binding.server.daemonHostId),
  );
}

function printSlotList(
  slots: readonly SlotListEntry[],
  stdout: Writable,
  directory?: RelayAccountDirectory,
) {
  if (!directory) {
    if (slots.length === 0) {
      writeLine(stdout, '没有已配置的槽位。');
      writeLine(stdout, '请运行 zterm slot set <slot> 配置槽位。');
      return;
    }
    for (const entry of slots) {
      writeLine(stdout, slotDisplayLabel(entry));
    }
    return;
  }

  writeLine(stdout, '已配置槽位：');
  if (slots.length === 0) {
    writeLine(stdout, '  （无，可运行 zterm slot set <slot> 配置槽位）');
  } else {
    for (const entry of slots) {
      const device = findDeviceForSlot(entry, directory);
      if (!device) {
        writeLine(stdout, `  ${slotDisplayLabel(entry)} [未在 Relay 目录中找到]`);
        continue;
      }
      const status = device.daemon
        ? (device.daemon.presence.connected ? 'online' : 'offline')
        : 'no-daemon';
      const ips = device.daemon ? formatDeviceEndpoints(device.daemon.endpoints) : '-';
      writeLine(stdout, `  ${slotDisplayLabel(entry)} [${status} | ${ips}]`);
    }
  }

  writeLine(stdout, '');
  writeLine(stdout, `Relay 设备 (${directory.user.username})：`);
  if (directory.devices.length === 0) {
    writeLine(stdout, '  （暂无已注册设备）');
    return;
  }
  for (const device of directory.devices) {
    const daemonStatus = device.daemon
      ? (device.daemon.presence.connected ? 'daemon:online' : 'daemon:offline')
      : 'daemon:none';
    const clientStatus = device.client.connected ? 'client:online' : 'client:offline';
    const ips = device.daemon ? formatDeviceEndpoints(device.daemon.endpoints) : '-';
    const boundSlots = slots.filter(
      (entry) =>
        entry.binding.server.deviceId === device.deviceId ||
        (device.daemon !== null &&
          entry.binding.server.daemonHostId === device.daemon.hostId),
    );
    const slotSummary = boundSlots.length > 0
      ? boundSlots
          .map((entry) =>
            entry.binding.alias ? `${entry.slot}(${entry.binding.alias})` : `${entry.slot}`,
          )
          .join(', ')
      : '未绑定';
    const sessions =
      device.daemon && device.daemon.sessions.length > 0
        ? device.daemon.sessions.map((session) => session.name).join(', ')
        : '-';
    writeLine(
      stdout,
      `  - ${device.deviceName} (${device.deviceId}) | ${daemonStatus}, ${clientStatus} | ip: ${ips} | slots: ${slotSummary} | sessions: ${sessions}`,
    );
  }
}

function syncScopeFromArgs(
  direction: 'pull' | 'push',
  args: readonly string[],
): SlotSyncScope | UsageError {
  const usageMessage = direction === 'pull'
    ? 'zterm slot pull <slot> 或 zterm slot pull --all'
    : 'zterm slot push <slot> 或 zterm slot push --all';
  if (args.length === 1 && args[0] === '--all') return { kind: 'all' };
  if (args.length !== 1) return usageFailure(usageMessage);
  const slot = parseSlot(args[0]);
  if (slot === undefined || slot < 1) {
    return usageFailure('槽位编号必须是大于等于 1 的整数。');
  }
  return { kind: 'one', slot };
}

function cloudSlotAccount(
  accountClient: MainAccountClient,
): CloudSlotAccountClient {
  if (
    typeof accountClient.readSlotConfig !== 'function'
    || typeof accountClient.replaceSlotConfig !== 'function'
    || typeof accountClient.replaceSlot !== 'function'
  ) {
    throw new MainCommandError(
      'cloud_sync_unsupported',
      '当前 CLI 账号客户端不支持云端槽位同步。',
      '请升级 zterm 或使用完整安装版本后重试。',
    );
  }
  const client = accountClient as CloudSlotAccountClient;
  return {
    readSlotConfig: (auth, signal) => client.readSlotConfig(auth, signal),
    replaceSlotConfig: (auth, slots, signal) =>
      client.replaceSlotConfig(auth, slots, signal),
    replaceSlot: (auth, slot, binding, signal) =>
      client.replaceSlot(auth, slot, binding, signal),
  };
}

function slotSyncSuccessMessage(
  result: Extract<SlotSyncCommandResult, { kind: 'ok' }>,
): string {
  const { direction, scope, count } = result;
  if (scope.kind === 'one') {
    return direction === 'pull'
      ? `已用云端槽位 ${scope.slot} 覆盖本地槽位 ${scope.slot}。`
      : `已用本地槽位 ${scope.slot} 覆盖当前账号的云端槽位 ${scope.slot}。`;
  }
  if (direction === 'pull') {
    return count === 0
      ? '已清空当前账号的本地槽位（共 0 个）：云端配置为空。'
      : `已用当前账号的云端配置覆盖本地槽位：共 ${count} 个。`;
  }
  return count === 0
    ? '已清空当前账号的云端槽位（共 0 个）：本地没有该账号的槽位。'
    : `已用当前账号的本地槽位覆盖云端槽位：共 ${count} 个。`;
}

async function runSlotSync(
  direction: 'pull' | 'push',
  scope: SlotSyncScope,
  context: MainContext,
): Promise<number> {
  const result = await slotSyncCommand({
    store: context.store,
    account: cloudSlotAccount(context.accountClient),
    direction,
    scope,
    signal: context.signal,
  });
  if (result.kind === 'ok') {
    writeLine(context.stdout, slotSyncSuccessMessage(result));
    return 0;
  }
  if (result.kind === 'cancelled') {
    writeLine(
      context.stderr,
      direction === 'pull' ? '槽位拉取已取消。' : '槽位推送已取消。',
    );
    return 130;
  }
  printCommandFailure(result, context.stderr);
  return commandExitCode(result);
}

async function runSlotRename(
  args: readonly string[],
  context: MainContext,
): Promise<number> {
  const slot = parseSlot(args[0]);
  if (slot === undefined || slot < 1) {
    return usage(context.stderr, 'zterm slot rename <slot> <name>');
  }
  if (args.length !== 2) {
    return usage(context.stderr, 'zterm slot rename <slot> <name>');
  }
  const result = await slotRenameCommand({
    store: context.store,
    slot,
    name: args[1]!,
    signal: context.signal,
  });
  if (result.kind === 'ok') {
    writeLine(
      context.stdout,
      `已保存槽位 ${result.value.slot} 的别名：`
        + `${result.value.binding.alias ?? args[1]!}`,
    );
    return 0;
  }
  if (result.kind === 'cancelled') {
    writeLine(context.stderr, '槽位别名保存已取消。');
    return 130;
  }
  printCommandFailure(result, context.stderr);
  return commandExitCode(result);
}

async function runSlotList(
  args: readonly string[],
  context: MainContext,
): Promise<number> {
  if (hasHelp(args)) {
    write(context.stdout, SLOT_LIST_HELP);
    return 0;
  }
  if (args.length !== 0) return usage(context.stderr, 'zterm slot list');
  const result = await slotListCommand({
    store: context.store,
    signal: context.signal,
  });
  if (result.kind === 'ok') {
    const directory = await loadBestEffortDirectory(context);
    printSlotList(result.value.slots, context.stdout, directory);
    return 0;
  }
  if (result.kind === 'cancelled') {
    writeLine(context.stderr, '读取槽位已取消。');
    return 130;
  }
  printCommandFailure(result, context.stderr);
  return commandExitCode(result);
}

async function runSlot(args: string[], context: MainContext): Promise<number> {
  const [subcommand, ...rest] = args;
  if (subcommand === undefined) {
    writeLine(context.stderr, '用法错误：zterm slot list|rename|pull|push|set');
    writeLine(context.stderr, '运行 zterm slot --help 查看槽位命令。');
    return 2;
  }
  if (subcommand === '--help') {
    write(context.stdout, SLOT_HELP);
    return 0;
  }

  if (subcommand === 'list') {
    return runSlotList(rest, context);
  }

  if (subcommand === 'rename') {
    if (hasHelp(rest)) {
      write(context.stdout, SLOT_RENAME_HELP);
      return 0;
    }
    return runSlotRename(rest, context);
  }

  if (subcommand === 'pull' || subcommand === 'push') {
    if (hasHelp(rest)) {
      write(
        context.stdout,
        subcommand === 'pull' ? SLOT_PULL_HELP : SLOT_PUSH_HELP,
      );
      return 0;
    }
    const scope = syncScopeFromArgs(subcommand, rest);
    if (isUsageError(scope)) return usage(context.stderr, scope.usageMessage);
    return runSlotSync(subcommand, scope, context);
  }

  if (subcommand !== 'set') {
    return usage(context.stderr, 'zterm slot list|rename|pull|push|set');
  }
  const slot = parseSlot(rest[0]);
  if (slot === undefined) {
    return usage(context.stderr, '槽位编号必须是大于等于 1 的整数。');
  }
  const optionArgs = rest.slice(1);
  const widthValue = optionValue(optionArgs, '--width-mode');
  if (isUsageError(widthValue)) {
    return usage(context.stderr, widthValue.usageMessage);
  }
  if (
    widthValue !== undefined
    && widthValue !== 'adaptive-phone'
    && widthValue !== 'mirror-fixed'
  ) {
    return usage(context.stderr, '--width-mode 仅支持 adaptive-phone 或 mirror-fixed。');
  }
  const deviceValue = optionValue(optionArgs, '--device');
  if (isUsageError(deviceValue)) {
    return usage(context.stderr, deviceValue.usageMessage);
  }
  const sessionValue = optionValue(optionArgs, '--session');
  if (isUsageError(sessionValue)) {
    return usage(context.stderr, sessionValue.usageMessage);
  }
  const aliasValue = optionValue(optionArgs, '--alias');
  if (isUsageError(aliasValue)) {
    return usage(context.stderr, aliasValue.usageMessage);
  }
  const expectedLength =
    (widthValue === undefined ? 0 : 2)
    + (deviceValue === undefined ? 0 : 2)
    + (sessionValue === undefined ? 0 : 2)
    + (aliasValue === undefined ? 0 : 2);
  if (optionArgs.length !== expectedLength) {
    return usage(
      context.stderr,
      'zterm slot set <slot> [--device <nameOrId>] [--session <name>] [--alias <name>] [--width-mode adaptive-phone|mirror-fixed]',
    );
  }

  const result = await slotSetCommand({
    store: context.store,
    account: context.accountClient,
    prompts: context.prompts,
    connectionFactory: createSlotConnectionFactory(
      context.accountClient,
      context.connectionFactory,
    ),
    renderPreview: (snapshot, target) =>
      renderSnapshotPreview(snapshot, target, context.stdout),
    slot,
    ...(deviceValue === undefined ? {} : { device: deviceValue }),
    ...(sessionValue === undefined ? {} : { session: sessionValue }),
    ...(aliasValue === undefined ? {} : { alias: aliasValue }),
    ...(widthValue === undefined ? {} : { widthMode: widthValue }),
    signal: context.signal,
  });
  cleanupFailure(result.cleanupErrors, context.stderr);
  if (result.kind === 'ok') {
    writeLine(
      context.stdout,
      `已保存槽位 ${result.value.slot}：${result.value.binding.session.name} · `
        + `${result.value.binding.server.displayName}`,
    );
    return 0;
  }
  if (result.kind === 'cancelled') {
    writeLine(context.stderr, '槽位配置已取消，原绑定未改变。');
    return 130;
  }
  printCommandFailure(result, context.stderr);
  return commandExitCode(result);
}

async function dispatch(argv: string[], context: MainContext): Promise<number> {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    write(context.stdout, HELP);
    return 0;
  }
  if (argv.length === 2 && (argv[0] === '--help' || argv[0] === '-h') && argv[1] === 'api') {
    write(context.stdout, readBundledApiDoc());
    return 0;
  }
  if (argv.length === 1 && (argv[0] === '--version' || argv[0] === '-v')) {
    writeLine(context.stdout, `zterm ${CLI_VERSION}`);
    return 0;
  }

  const [command, ...args] = argv;
  if (command === undefined) {
    const selected = await selectSlotCommand({
      store: context.store,
      prompts: context.prompts,
      signal: context.signal,
    });
    if (selected.kind !== 'ok') {
      if (selected.kind === 'cancelled') {
        writeLine(context.stderr, '槽位选择已取消。');
        return 130;
      }
      printCommandFailure(selected, context.stderr);
      return commandExitCode(selected);
    }
    return launchBinding(selected.value.binding, context);
  }

  if (/^\d+$/.test(command)) {
    if (args.length > 0) return usage(context.stderr, 'zterm <slot>');
    const slot = parseSlot(command);
    if (slot === undefined) {
      return usage(context.stderr, '槽位编号必须是大于等于 1 的整数。');
    }
    const resolved = await resolveSlotCommand({
      store: context.store,
      slot,
      signal: context.signal,
    });
    if (resolved.kind !== 'ok') {
      if (resolved.kind === 'cancelled') {
        writeLine(context.stderr, '读取槽位已取消。');
        return 130;
      }
      printCommandFailure(resolved, context.stderr);
      return commandExitCode(resolved);
    }
    return launchBinding(resolved.value.binding, context);
  }

  switch (command) {
    case 'list':
      return runSlotList(args, context);
    case 'exec':
      return runExec(args, context);
    case 'session':
      return runSession(args, context);
    case 'skill':
      return runSkill(args, context);
    case 'login':
      return runLogin(args, context);
    case 'logout':
      return runLogout(args, context);
    case 'slot':
      return runSlot(args, context);
    case 'upgrade':
      return runUpgrade(args, context);
    case 'daemon':
      return runDaemon(args, context);
    case 'deliver':
      return runDeliverCommand(args, context);
    case 'app':
      return runAppCommand(args, context);
    case 'api':
      if (args.length === 0 || (args.length === 1 && (args[0] === '--help' || args[0] === '-h' || args[0] === 'doc' || args[0] === 'help'))) {
        write(context.stdout, readBundledApiDoc());
        return 0;
      }
      return usage(context.stderr, 'zterm api --help');
    case 'help':
      if (args.length === 0) {
        write(context.stdout, HELP);
        return 0;
      }
      if (args.length === 1 && args[0] === 'api') {
        write(context.stdout, readBundledApiDoc());
        return 0;
      }
      return usage(context.stderr, 'zterm help [api]');
    default:
      return usage(context.stderr, `未知命令：${command}`);
  }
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
    if (isUsageError(error)) return usage(stderr, error.usageMessage);
    if (context.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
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

if (isCliEntry()) {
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
}
