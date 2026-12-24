// @policy-pep: CLI command orchestration/IO only; decisions come from shared chips/tables.
import type { Writable } from 'node:stream';
import { once } from 'node:events';
import type { AccountClient, AuthenticatedAccount } from '../account-client.js';
import type { SessionConnection } from '../connection.js';
import { createAnsiProjection } from '../ansi-projection.js';
import {
  ensureStoredCliAuth,
  type StoredCliAuth,
} from './auth.js';
import {
  findDeviceForSlotBinding,
  isValidSlotBackend,
  isValidSlotWidthMode,
  slotDisplayLabel,
  slotListCommand,
  slotRenameCommand,
  slotSetCommand,
  type SlotConnection,
  type SlotConnectionFactory,
  type SlotSessionTarget,
} from './slots.js';
import {
  slotSyncCommand,
  type SlotSyncCommandResult,
} from './slot-sync.js';
import { createRendererWindow } from '../renderer-window.js';
import {
  cleanupFailure,
  commandExitCode,
  evaluateCliSubcommandTable,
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
  type CliSubcommandRow,
  type MainAccountClient,
  type MainContext,
  type UsageError,
} from './cli-context.js';
import {
  CLI_SLOT_BINDING_PREFLIGHT_CHIPS,
  CLI_SLOT_BINDING_PREFLIGHT_TABLE,
  CLI_SLOT_LIST_PROJECTION_CHIPS,
  CLI_SLOT_LIST_PROJECTION_TABLE,
  CLI_SLOT_SET_AND_PREVIEW_CHIPS,
  CLI_SLOT_SET_AND_PREVIEW_TABLE,
  CLI_SLOT_SYNC_SCOPE_CHIPS,
  CLI_SLOT_SYNC_SCOPE_TABLE,
} from '../operators/cli-slot-cli-chips.js';
import type {
  CliSlotBinding,
  SlotListEntry,
  SlotSyncScope,
} from '../slot-store.js';
import type {
  RelayAccountDirectory,
  RelayEndpointCandidate,
} from '../../../shared/src/connection/relay-directory.js';
import type { TerminalSnapshotResultPayload } from '../../../shared/src/connection/protocol.js';
import { normalizeWireLines } from '../../../shared/src/connection/terminal-buffer.js';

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
> & Partial<Pick<AccountClient, 'login'>>;

function exactServer(
  account: AuthenticatedAccount,
  server: { deviceId: string; daemonHostId: string },
) {
  const matches = account.directory.devices.filter(
    (device) => device.deviceId === server.deviceId,
  );
  const device = matches.length === 1 ? matches[0] : undefined;
  const preflight = CLI_SLOT_BINDING_PREFLIGHT_CHIPS.run(
    CLI_SLOT_BINDING_PREFLIGHT_TABLE,
    {
      stage: 'directory-server',
      hasCompleteIdentityStrings: true,
      backendValid: true,
      widthModeValid: true,
      hasStoredAuth: true,
      authMatchesBinding: true,
      matchingDeviceCount: matches.length,
      daemonHostMatches: Boolean(
        device?.daemon && device.daemon.hostId === server.daemonHostId,
      ),
    },
  );
  if (preflight.outcome !== 'admit-stage' || !device) {
    throw new MainCommandError(
      preflight.errorCode ?? 'server_identity_changed',
      '槽位绑定的服务器已变化或不再可从当前账号访问。',
      '请重新运行 zterm slot set <slot>。',
    );
  }
  return device;
}

function validateBinding(binding: CliSlotBinding) {
  const preflight = CLI_SLOT_BINDING_PREFLIGHT_CHIPS.run(
    CLI_SLOT_BINDING_PREFLIGHT_TABLE,
    {
      stage: 'binding-shape',
      hasCompleteIdentityStrings: Boolean(
        binding.account.relayBaseUrl
        && binding.account.userId
        && binding.server.deviceId
        && binding.server.daemonHostId
        && binding.session.stableId
        && binding.session.name,
      ),
      backendValid: isValidSlotBackend(binding.session.backend),
      widthModeValid: isValidSlotWidthMode(binding.widthMode),
      hasStoredAuth: false,
      authMatchesBinding: false,
      matchingDeviceCount: 0,
      daemonHostMatches: false,
    },
  );
  if (preflight.outcome !== 'admit-stage') {
    throw new MainCommandError(
      preflight.errorCode ?? 'slot_invalid',
      '槽位绑定缺少完整的账号、服务器或 session 身份。',
      '请重新运行 zterm slot set <slot>。',
    );
  }
}

async function prepareSlotAccount(
  auth: StoredCliAuth,
  binding: CliSlotBinding,
  accountClient: Pick<AccountClient, 'me' | 'directory'> & Partial<Pick<AccountClient, 'login'>>,
  signal: AbortSignal,
  store?: MainContext['store'],
) {
  const preflight = CLI_SLOT_BINDING_PREFLIGHT_CHIPS.run(
    CLI_SLOT_BINDING_PREFLIGHT_TABLE,
    {
      stage: 'auth-identity',
      hasCompleteIdentityStrings: true,
      backendValid: true,
      widthModeValid: true,
      hasStoredAuth: true,
      authMatchesBinding:
        auth.relayBaseUrl === binding.account.relayBaseUrl
        && auth.userId === binding.account.userId,
      matchingDeviceCount: 0,
      daemonHostMatches: false,
    },
  );
  if (preflight.outcome !== 'admit-stage') {
    throw new MainCommandError(
      preflight.errorCode ?? 'slot_auth_mismatch',
      '槽位绑定的账号与当前登录态不一致。',
      '请重新登录或重新配置该槽位。',
    );
  }
  const account = await refreshAuthenticatedAccount(auth, accountClient, signal, {
    store,
  });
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
  connectionFactory: MainContext['connectionFactory'],
  store: MainContext['store'],
): SlotConnectionFactory {
  return async (options) => {
    const account = await refreshAuthenticatedAccount(
      options.account,
      accountClient,
      options.signal ?? new AbortController().signal,
      { store },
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
  const previewAction = CLI_SLOT_SET_AND_PREVIEW_CHIPS.run(
    CLI_SLOT_SET_AND_PREVIEW_TABLE,
    {
      mode: 'preview-snapshot',
      hasValidSlot: true,
      hasOptionSyntaxError: false,
      widthModeSupported: true,
      optionArgsLength: 0,
      expectedOptionArgsLength: 0,
      snapshotStatus:
        snapshot.status === 'failed'
        || snapshot.status === 'unavailable'
          ? snapshot.status
          : 'available',
    },
  );
  if (previewAction === 'print-preview-failed' && snapshot.status === 'failed') {
    writeLine(stdout, `无法预览 ${target.name}：${snapshot.code}`);
    return;
  }
  if (
    previewAction === 'print-preview-unavailable'
    && snapshot.status === 'unavailable'
  ) {
    writeLine(stdout, `无法预览 ${target.name}：${snapshot.reason}`);
    return;
  }
  if (snapshot.status !== 'available') {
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

export async function launchBinding(
  binding: CliSlotBinding,
  context: MainContext,
): Promise<number> {
  validateBinding(binding);
  const auth = await ensureStoredCliAuth({
    store: context.store,
    accountClient: context.accountClient,
    signal: context.signal,
  });
  const authGate = CLI_SLOT_BINDING_PREFLIGHT_CHIPS.run(
    CLI_SLOT_BINDING_PREFLIGHT_TABLE,
    {
      stage: 'auth-identity',
      hasCompleteIdentityStrings: true,
      backendValid: true,
      widthModeValid: true,
      hasStoredAuth: Boolean(auth),
      authMatchesBinding: Boolean(
        auth
        && auth.relayBaseUrl === binding.account.relayBaseUrl
        && auth.userId === binding.account.userId,
      ),
      matchingDeviceCount: 0,
      daemonHostMatches: false,
    },
  );
  if (authGate.outcome === 'reject-missing-auth' || !auth) {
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
      context.store,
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
  forceRefresh = false,
): Promise<RelayAccountDirectory | undefined> {
  try {
    const auth = await ensureStoredCliAuth({
      store: context.store,
      accountClient: context.accountClient,
      signal: context.signal,
    });
    if (!auth) return undefined;
    const account = await refreshAuthenticatedAccount(auth, context.accountClient, context.signal, {
      store: context.store,
      forceRefresh,
    });
    return account.directory;
  } catch {
    return undefined;
  }
}

function slotMatchesDevice(
  entry: SlotListEntry,
  device: RelayAccountDirectory['devices'][number],
): boolean {
  return (
    entry.binding.server.deviceId === device.deviceId
    || (device.daemon !== null
      && entry.binding.server.daemonHostId === device.daemon.hostId)
  );
}

function printSlotList(
  slots: readonly SlotListEntry[],
  stdout: Writable,
  directory?: RelayAccountDirectory,
) {
  const topMode = CLI_SLOT_LIST_PROJECTION_CHIPS.run(
    CLI_SLOT_LIST_PROJECTION_TABLE,
    {
      hasDirectory: Boolean(directory),
      slotFoundInDirectory: false,
      hasDaemon: false,
      daemonConnected: false,
      clientConnected: false,
    },
  );
  if (topMode.slotRowMode === 'bare-without-directory' || !directory) {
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
      const device = findDeviceForSlotBinding(entry, directory);
      const rowPlan = CLI_SLOT_LIST_PROJECTION_CHIPS.run(
        CLI_SLOT_LIST_PROJECTION_TABLE,
        {
          hasDirectory: true,
          slotFoundInDirectory: Boolean(device),
          hasDaemon: Boolean(device?.daemon),
          daemonConnected: Boolean(device?.daemon?.presence.connected),
          clientConnected: Boolean(device?.client.connected),
        },
      );
      if (rowPlan.slotRowMode === 'missing-from-directory' || !device) {
        writeLine(stdout, `  ${slotDisplayLabel(entry)} [未在 Relay 目录中找到]`);
        continue;
      }
      const ips = device.daemon ? formatDeviceEndpoints(device.daemon.endpoints) : '-';
      writeLine(
        stdout,
        `  ${slotDisplayLabel(entry)} [${rowPlan.slotStatusLabel ?? 'no-daemon'} | ${ips}]`,
      );
    }
  }

  writeLine(stdout, '');
  writeLine(stdout, `Relay 设备 (${directory.user.username})：`);
  if (directory.devices.length === 0) {
    writeLine(stdout, '  （暂无已注册设备）');
    return;
  }
  for (const device of directory.devices) {
    const devicePlan = CLI_SLOT_LIST_PROJECTION_CHIPS.run(
      CLI_SLOT_LIST_PROJECTION_TABLE,
      {
        hasDirectory: true,
        slotFoundInDirectory: true,
        hasDaemon: Boolean(device.daemon),
        daemonConnected: Boolean(device.daemon?.presence.connected),
        clientConnected: device.client.connected,
      },
    );
    const ips = device.daemon ? formatDeviceEndpoints(device.daemon.endpoints) : '-';
    const boundSlots = slots.filter((entry) => slotMatchesDevice(entry, device));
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
      `  - ${device.deviceName} (${device.deviceId}) | ${devicePlan.daemonBadge}, ${devicePlan.clientBadge} | ip: ${ips} | slots: ${slotSummary} | sessions: ${sessions}`,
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
  const slot = args.length === 1 && args[0] !== '--all' ? parseSlot(args[0]) : undefined;
  const plan = CLI_SLOT_SYNC_SCOPE_CHIPS.run(
    CLI_SLOT_SYNC_SCOPE_TABLE,
    {
      direction,
      argCount: args.length,
      firstArgIsAllFlag: args[0] === '--all',
      parsedSlotNumber: slot ?? null,
      syncedCount: 0,
    },
  );
  if (plan.scopeOutcome === 'all') return { kind: 'all' };
  if (plan.scopeOutcome === 'invalid-arity') return usageFailure(usageMessage);
  if (plan.scopeOutcome === 'invalid-slot-number' || slot === undefined) {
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
    ...(typeof client.login === 'function'
      ? { login: (input, signal) => client.login!(input, signal) }
      : {}),
  };
}

function slotSyncSuccessMessage(
  result: Extract<SlotSyncCommandResult, { kind: 'ok' }>,
): string {
  const { direction, scope, count } = result;
  const plan = CLI_SLOT_SYNC_SCOPE_CHIPS.run(
    CLI_SLOT_SYNC_SCOPE_TABLE,
    {
      direction,
      argCount: 1,
      firstArgIsAllFlag: scope.kind === 'all',
      parsedSlotNumber: scope.kind === 'one' ? scope.slot : null,
      syncedCount: count,
    },
  );
  switch (plan.messageTemplate) {
    case 'pull-one':
      return `已用云端槽位 ${scope.kind === 'one' ? scope.slot : 0} 覆盖本地槽位 ${scope.kind === 'one' ? scope.slot : 0}。`;
    case 'push-one':
      return `已用本地槽位 ${scope.kind === 'one' ? scope.slot : 0} 覆盖当前账号的云端槽位 ${scope.kind === 'one' ? scope.slot : 0}。`;
    case 'pull-all-empty':
      return '已清空当前账号的本地槽位（共 0 个）：云端配置为空。';
    case 'pull-all-count':
      return `已用当前账号的云端配置覆盖本地槽位：共 ${count} 个。`;
    case 'push-all-empty':
      return '已清空当前账号的云端槽位（共 0 个）：本地没有该账号的槽位。';
    case 'push-all-count':
    case 'none':
      return `已用当前账号的本地槽位覆盖云端槽位：共 ${count} 个。`;
  }
}

async function runSlotSync(
  direction: 'pull' | 'push',
  scope: SlotSyncScope,
  context: MainContext,
): Promise<number> {
  await ensureStoredCliAuth({
    store: context.store,
    accountClient: context.accountClient,
    signal: context.signal,
  }).catch(() => undefined);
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

export async function runSlotList(
  args: readonly string[],
  context: MainContext,
): Promise<number> {
  if (hasHelp(args)) {
    write(context.stdout, SLOT_LIST_HELP);
    return 0;
  }
  const forceRefresh = args.length === 1 && args[0] === '--refresh';
  if (args.length > 0 && !forceRefresh) return usage(context.stderr, 'zterm slot list [--refresh]');
  const result = await slotListCommand({
    store: context.store,
    signal: context.signal,
  });
  if (result.kind === 'ok') {
    const directory = await loadBestEffortDirectory(context, forceRefresh);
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

async function runSlotSet(rest: string[], context: MainContext): Promise<number> {
  const slot = parseSlot(rest[0]);
  const optionArgs = rest.slice(1);
  const widthValue = optionValue(optionArgs, '--width-mode');
  const deviceValue = optionValue(optionArgs, '--device');
  const sessionValue = optionValue(optionArgs, '--session');
  const aliasValue = optionValue(optionArgs, '--alias');
  const firstOptionSyntaxError = [
    widthValue,
    deviceValue,
    sessionValue,
    aliasValue,
  ].find((v): v is UsageError => isUsageError(v));
  const widthStr = !isUsageError(widthValue) ? widthValue : undefined;
  const deviceStr = !isUsageError(deviceValue) ? deviceValue : undefined;
  const sessionStr = !isUsageError(sessionValue) ? sessionValue : undefined;
  const aliasStr = !isUsageError(aliasValue) ? aliasValue : undefined;
  const expectedLength =
    (widthStr === undefined ? 0 : 2)
    + (deviceStr === undefined ? 0 : 2)
    + (sessionStr === undefined ? 0 : 2)
    + (aliasStr === undefined ? 0 : 2);

  const validationAction = CLI_SLOT_SET_AND_PREVIEW_CHIPS.run(
    CLI_SLOT_SET_AND_PREVIEW_TABLE,
    {
      mode: 'validate-set-args',
      hasValidSlot: slot !== undefined,
      hasOptionSyntaxError: Boolean(firstOptionSyntaxError),
      widthModeSupported:
        widthStr === undefined || isValidSlotWidthMode(widthStr),
      optionArgsLength: optionArgs.length,
      expectedOptionArgsLength: expectedLength,
    },
  );
  if (validationAction === 'reject-invalid-slot' || slot === undefined) {
    return usage(context.stderr, '槽位编号必须是大于等于 1 的整数。');
  }
  if (validationAction === 'reject-option-syntax' && firstOptionSyntaxError) {
    return usage(context.stderr, firstOptionSyntaxError.usageMessage);
  }
  if (validationAction === 'reject-unsupported-width-mode') {
    return usage(context.stderr, '--width-mode 仅支持 adaptive-phone 或 mirror-fixed。');
  }
  if (validationAction === 'reject-unexpected-extra-args') {
    return usage(
      context.stderr,
      'zterm slot set <slot> [--device <nameOrId>] [--session <name>] [--alias <name>] [--width-mode adaptive-phone|mirror-fixed]',
    );
  }
  const validatedWidthMode =
    widthStr !== undefined && isValidSlotWidthMode(widthStr)
      ? widthStr
      : undefined;

  await ensureStoredCliAuth({
    store: context.store,
    accountClient: context.accountClient,
    signal: context.signal,
  }).catch(() => undefined);
  const result = await slotSetCommand({
    store: context.store,
    account: context.accountClient,
    prompts: context.prompts,
    connectionFactory: createSlotConnectionFactory(
      context.accountClient,
      context.connectionFactory,
      context.store,
    ),
    renderPreview: (snapshot, target) => renderSnapshotPreview(snapshot, target, context.stdout),
    slot,
    ...(deviceStr === undefined ? {} : { device: deviceStr }),
    ...(sessionStr === undefined ? {} : { session: sessionStr }),
    ...(aliasStr === undefined ? {} : { alias: aliasStr }),
    ...(validatedWidthMode === undefined ? {} : { widthMode: validatedWidthMode }),
    signal: context.signal,
  });
  cleanupFailure(result.cleanupErrors, context.stderr);
  if (result.kind === 'ok') {
    writeLine(
      context.stdout,
      `已保存槽位 ${result.value.slot}：${result.value.binding.session.name} · ${result.value.binding.server.displayName}`,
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

export const SLOT_SUBCOMMAND_TABLE: readonly CliSubcommandRow<MainContext>[] = [
  { name: 'list', run: (rest, ctx) => runSlotList(rest, ctx) },
  { name: 'rename', helpText: SLOT_RENAME_HELP, run: (rest, ctx) => runSlotRename(rest, ctx) },
  {
    name: 'pull',
    helpText: SLOT_PULL_HELP,
    run: (rest, ctx) => {
      const scope = syncScopeFromArgs('pull', rest);
      return isUsageError(scope) ? usage(ctx.stderr, scope.usageMessage) : runSlotSync('pull', scope, ctx);
    },
  },
  {
    name: 'push',
    helpText: SLOT_PUSH_HELP,
    run: (rest, ctx) => {
      const scope = syncScopeFromArgs('push', rest);
      return isUsageError(scope) ? usage(ctx.stderr, scope.usageMessage) : runSlotSync('push', scope, ctx);
    },
  },
  { name: 'set', run: (rest, ctx) => runSlotSet(rest, ctx) },
];

export async function runSlot(args: string[], context: MainContext): Promise<number> {
  return evaluateCliSubcommandTable(SLOT_SUBCOMMAND_TABLE, args, context, {
    helpFlags: ['--help'],
    onMissing: () => {
      writeLine(context.stderr, '用法错误：zterm slot list|rename|pull|push|set');
      writeLine(context.stderr, '运行 zterm slot --help 查看槽位命令。');
      return 2;
    },
    onHelp: () => {
      write(context.stdout, SLOT_HELP);
      return 0;
    },
    writeSubcommandHelp: (text, ctx) => {
      write(ctx.stdout, text);
      return 0;
    },
    onUnknown: () => usage(context.stderr, 'zterm slot list|rename|pull|push|set'),
  });
}
