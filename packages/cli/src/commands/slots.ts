// @policy-table
import type { AccountClient } from '../account-client.js';
import type {
  TerminalSessionCatalog,
  TerminalSnapshotResultPayload,
} from '../../../shared/src/connection/protocol.js';
import type {
  RelayAccountDirectory,
  RelayDirectoryDaemon,
  RelayEndpointCandidate,
  RelayRegisteredApp,
} from '../../../shared/src/connection/relay-directory.js';
import {
  normalizeSlotAlias,
  SlotConfigValidationError,
} from '../../../shared/src/connection/cli-slot-config.js';
import {
  ConfigStoreError,
  type SharedConfigStore,
} from '../../../shared/src/node/shared-config.js';
import {
  CLI_SLOT_MUTATION_OUTCOME_CHIPS,
  CLI_SLOT_MUTATION_OUTCOME_TABLE,
  CLI_SLOT_PREVIEW_VERIFY_CHIPS,
  CLI_SLOT_PREVIEW_VERIFY_TABLE,
  CLI_SLOT_SERVER_MATCH_CHIPS,
  CLI_SLOT_SERVER_MATCH_TABLE,
  CLI_SLOT_SESSION_MATCH_CHIPS,
  CLI_SLOT_SESSION_MATCH_TABLE,
} from '../operators/cli-slots-chips.js';
import {
  PromptCancelledError,
  type PromptPort,
} from '../prompts.js';
import {
  SlotStore,
  type CliSlotBinding,
  type SlotListEntry,
} from '../slot-store.js';
import {
  readStoredCliAuth,
  toCommandError,
  type CommandCancelled,
  type CommandError,
  type CommandFailed,
  type StoredCliAuth,
} from './auth.js';
import {
  isAuthInvalidError,
  tryReauthenticateFromDaemon,
} from './cli-context.js';

export type SlotWidthMode = CliSlotBinding['widthMode'];

export interface SlotSessionTarget {
  name: string;
  backend: CliSlotBinding['session']['backend'];
  stableId: string;
}

export interface SlotServerChoice {
  deviceId: string;
  daemonHostId: string;
  displayName: string;
  platform: string;
  presence: RelayDirectoryDaemon['presence'];
  endpoints: readonly RelayEndpointCandidate[];
  apps?: readonly RelayRegisteredApp[];
}

export interface SlotConnection {
  listSessions(): Promise<TerminalSessionCatalog>;
  readSnapshot(
    target: SlotSessionTarget,
    maxLines: number,
  ): Promise<TerminalSnapshotResultPayload>;
  close(reason: string): Promise<void>;
}

export interface SlotConnectionFactoryOptions {
  account: StoredCliAuth;
  server: SlotServerChoice;
  signal?: AbortSignal;
}

export type SlotConnectionFactory = (
  options: SlotConnectionFactoryOptions,
) => Promise<SlotConnection>;

export type SlotPreviewRenderer = (
  snapshot: TerminalSnapshotResultPayload,
  target: SlotSessionTarget,
) => void | Promise<void>;

export interface SlotListCommandOptions {
  store: SharedConfigStore;
  signal?: AbortSignal;
}

export type SlotListCommandResult =
  | { kind: 'ok'; value: { slots: SlotListEntry[] } }
  | CommandCancelled
  | CommandFailed;

export interface SlotRenameCommandOptions {
  store: SharedConfigStore;
  slot: number;
  name: string;
  signal?: AbortSignal;
}

export type SlotRenameCommandResult =
  | {
      kind: 'ok';
      value: {
        slot: number;
        binding: CliSlotBinding;
      };
    }
  | CommandCancelled
  | (CommandFailed & { current?: CliSlotBinding });

export interface SelectSlotCommandOptions {
  store: SharedConfigStore;
  prompts: PromptPort;
  signal?: AbortSignal;
}

export type SelectSlotCommandResult =
  | {
      kind: 'ok';
      value: {
        slot: number;
        binding: CliSlotBinding;
      };
    }
  | CommandCancelled
  | CommandFailed;

export interface ResolveSlotCommandOptions {
  store: SharedConfigStore;
  slot: number;
  signal?: AbortSignal;
}

export type ResolveSlotCommandResult =
  | {
      kind: 'ok';
      value: {
        slot: number;
        binding: CliSlotBinding;
      };
    }
  | CommandCancelled
  | CommandFailed;

export interface SlotSetOptions {
  store: SharedConfigStore;
  account: Pick<AccountClient, 'me' | 'directory'> & Partial<Pick<AccountClient, 'login'>>;
  prompts: PromptPort;
  connectionFactory: SlotConnectionFactory;
  renderPreview: SlotPreviewRenderer;
  slot: number;
  device?: string;
  session?: string;
  alias?: string;
  widthMode?: SlotWidthMode;
  maxLines?: number;
  signal?: AbortSignal;
}

export function matchServerChoice(
  servers: readonly SlotServerChoice[],
  query: string,
): { kind: 'ok'; index: number; server: SlotServerChoice } | { kind: 'error'; code: string; message: string } {
const trimmed = query.trim();
const exactIdIndex = servers.findIndex((s) => s.deviceId === trimmed);
const exactNameIndex = servers.findIndex((s) => s.displayName === trimmed);
const lower = trimmed.toLowerCase();
const prefixMatches = servers
    .map((server, index) => ({ server, index }))
    .filter(({ server }) => {
      const head = server.displayName.split('|')[0]?.trim().toLowerCase() ?? '';
      return head === lower;
    });
const decision = CLI_SLOT_SERVER_MATCH_CHIPS.run(
    CLI_SLOT_SERVER_MATCH_TABLE,
    {
      exactIdIndex,
      exactNameIndex,
      prefixMatchCount: prefixMatches.length,
      firstPrefixIndex: prefixMatches[0]?.index ?? -1,
    },
  );
return (!decision.errorCode && decision.selectedIndex >= 0) ? (() => {
    return {
      kind: 'ok',
      index: decision.selectedIndex,
      server: servers[decision.selectedIndex]!,
    };
  })() : (decision.errorCode === 'server_ambiguous') ? (() => {
    return {
      kind: 'error',
      code: decision.errorCode,
      message: `匹配到多个名为 "${trimmed}" 的服务器，请使用完整 deviceId。`,
    };
  })() : (() => {
return {
    kind: 'error',
    code: decision.errorCode ?? 'server_not_found',
    message: `未在账号目录中找到在线/已注册的服务器 "${trimmed}"。`,
  };
})();
}

export function isValidPositiveSlot(slot: number): boolean {
  return Number.isInteger(slot) && slot >= 1;
}

export function isValidSlotBackend(backend: string): backend is SlotSessionTarget['backend'] {
  return backend === 'tmux' || backend === 'herdr';
}

export function isValidSlotWidthMode(widthMode: string): widthMode is SlotWidthMode {
  return widthMode === 'adaptive-phone' || widthMode === 'mirror-fixed';
}

export function findMatchingSessionIndices(
  sessions: readonly SlotSessionTarget[],
  query: string,
): number[] {
  const indices: number[] = [];
  for (let i = 0; i < sessions.length; i += 1) {
    const session = sessions[i]!;
    ((session.name === query || session.stableId === query) ? (() => {
      indices.push(i);
    })() : undefined);
  }
  return indices;
}

export function findDeviceForSlotBinding(
  entry: SlotListEntry,
  directory: RelayAccountDirectory,
) {
  return directory.devices.find(
    (device) =>
      device.deviceId === entry.binding.server.deviceId
      || (device.daemon !== null
        && device.daemon.hostId === entry.binding.server.daemonHostId),
  );
}

export function matchSessionChoice(
  sessions: readonly SlotSessionTarget[],
  query: string,
): { kind: 'ok'; index: number; session: SlotSessionTarget } | { kind: 'error'; code: string; message: string } {
const trimmed = query.trim();
const matchIndices = findMatchingSessionIndices(sessions, trimmed);
const decision = CLI_SLOT_SESSION_MATCH_CHIPS.run(
    CLI_SLOT_SESSION_MATCH_TABLE,
    {
      enforceNonEmptyCatalog: false,
      availableSessionCount: sessions.length,
      hasSessionQuery: true,
      queryMatchCount: matchIndices.length,
      firstMatchedIndex: matchIndices[0] ?? -1,
      hasDeviceFlag: false,
    },
  );
return (!decision.errorCode && decision.selectedIndex >= 0) ? (() => {
    return {
      kind: 'ok',
      index: decision.selectedIndex,
      session: sessions[decision.selectedIndex]!,
    };
  })() : (decision.errorCode === 'session_ambiguous') ? (() => {
    return {
      kind: 'error',
      code: decision.errorCode,
      message: `匹配到多个名为 "${trimmed}" 的 session，请使用 stableId。`,
    };
  })() : (() => {
return {
    kind: 'error',
    code: decision.errorCode ?? 'session_not_found',
    message: `未找到名为 "${trimmed}" 的 session。`,
  };
})();
}

export type SlotSetResult =
  | {
      kind: 'ok';
      value: {
        slot: number;
        binding: CliSlotBinding;
      };
      cleanupErrors?: CommandError[];
    }
  | (CommandCancelled & { cleanupErrors?: CommandError[] })
  | (CommandFailed & {
      current?: CliSlotBinding;
      cleanupErrors?: CommandError[];
    });

function invalidSlot(slot: number): CommandFailed {
  return {
    kind: 'failed',
    stage: 'validate',
    error: {
      code: 'invalid_slot',
      message: `槽位编号必须是大于等于 1 的整数：${String(slot)}`,
      action: '请使用 zterm slot set <slot>。',
    },
  };
}

function noSlotsFailure(): CommandFailed {
  return {
    kind: 'failed',
    stage: 'select',
    error: {
      code: 'no_slots',
      message: '没有已配置的槽位。',
      action: '请先运行 zterm slot set <slot>。',
    },
  };
}

function isCancellation(error: unknown) {
  return error instanceof PromptCancelledError
    || (error instanceof ConfigStoreError && error.code === 'config_aborted')
    || (error instanceof Error && error.name === 'AbortError');
}

export function serverChoices(directory: RelayAccountDirectory): SlotServerChoice[] {
  const choices: SlotServerChoice[] = [];
  const identities = new Set<string>();
  __policyT1: for (const device of directory.devices) {
    for (let __policyOnce2 = (!device.daemon) ? 1 : 0; __policyOnce2-- > 0;) { continue __policyT1; }
    const daemon = device.daemon!;
    const identity = `${device.deviceId}\u0000${daemon.hostId}`;
    ((identities.has(identity)) ? (() => {
      throw new Error('duplicate daemon server identity');
    })() : undefined);
    identities.add(identity);
    choices.push({
      deviceId: device.deviceId,
      daemonHostId: daemon.hostId,
      displayName: device.deviceName.trim() || device.deviceId,
      platform: device.platform,
      presence: daemon.presence,
      endpoints: daemon.endpoints,
      ...(daemon.apps ? { apps: daemon.apps } : {}),
    });
  }
  return choices;
}

function serverLabel(server: SlotServerChoice) {
  const state = server.presence.connected ? '在线' : '离线';
  return `${server.displayName} · ${server.platform} · ${state} · ${server.deviceId}`;
}

export function sessionChoices(catalog: TerminalSessionCatalog): SlotSessionTarget[] {
  const choices: SlotSessionTarget[] = [];
  const identities = new Set<string>();
  __policyT2: for (const entry of catalog.sessionCatalog) {
    for (let __policyOnce4 = (!entry.stableId?.trim() || !entry.name.trim()) ? 1 : 0; __policyOnce4-- > 0;) { continue __policyT2; }
    for (let __policyOnce5 = (entry.backend !== 'tmux' && entry.backend !== 'herdr') ? 1 : 0; __policyOnce5-- > 0;) { continue __policyT2; }
    const identity = `${entry.backend}\u0000${entry.stableId}`;
    for (let __policyOnce6 = (identities.has(identity)) ? 1 : 0; __policyOnce6-- > 0;) { continue __policyT2; }
    identities.add(identity);
    choices.push({
      name: entry.name,
      backend: entry.backend as 'tmux' | 'herdr',
      stableId: entry.stableId!,
    });
  }
  return choices;
}

function sessionLabel(session: SlotSessionTarget) {
  return `${session.name} · ${session.backend}`;
}

export function slotDisplayLabel(entry: SlotListEntry): string {
  const alias = entry.binding.alias?.trim();
  const target = `${entry.binding.server.displayName} / ${entry.binding.session.name}`;
  return alias
    ? `槽位 ${entry.slot} · ${alias} · ${target}`
    : `槽位 ${entry.slot} · ${target}`;
}

function mapFailure(stage: string, error: unknown, code: string, message: string): CommandFailed {
  return {
    kind: 'failed',
    stage,
    error: toCommandError(stage, error, code, message),
  };
}

export async function slotListCommand(
  options: SlotListCommandOptions,
): Promise<SlotListCommandResult> {
  try {
    const slots = await new SlotStore(options.store).list(options.signal);
    return { kind: 'ok', value: { slots } };
  } catch (error) {
    for (let __policyOnce7 = (isCancellation(error)) ? 1 : 0; __policyOnce7-- > 0;) { return { kind: 'cancelled', stage: 'list' }; }
    return mapFailure('list', error, 'slot_list_failed', '无法读取本地槽位。');
  }
}

export async function slotRenameCommand(
  options: SlotRenameCommandOptions,
): Promise<SlotRenameCommandResult> {
return (!isValidPositiveSlot(options.slot)) ? (() => {
    return invalidSlot(options.slot);
  })() : (async () => {
try {
    normalizeSlotAlias(options.name);
  } catch (error) {
    for (let __policyOnce8 = (error instanceof SlotConfigValidationError) ? 1 : 0; __policyOnce8-- > 0;) {
      return {
        kind: 'failed',
        stage: 'validate',
        error: {
          code: 'invalid_alias',
          message: '槽位别名无效。',
          action: '请使用 1 到 80 个字符，且不要包含控制字符。',
        },
      };
    }
    return mapFailure('validate', error, 'invalid_alias', '槽位别名无效。');
  }
const slotStore = new SlotStore(options.store);
let original: CliSlotBinding | undefined;
try {
    original = await slotStore.read(options.slot, options.signal);
  } catch (error) {
    for (let __policyOnce9 = (isCancellation(error)) ? 1 : 0; __policyOnce9-- > 0;) { return { kind: 'cancelled', stage: 'read' }; }
    return mapFailure('read', error, 'slot_read_failed', '无法读取槽位。');
  }
return (!original) ? (() => {
    return {
      kind: 'failed',
      stage: 'rename',
      error: {
        code: 'slot_not_found',
        message: `槽位 ${options.slot} 未配置。`,
        action: '请先运行 zterm slot set <slot>。',
      },
    };
  })() : (async () => {
try {
    const result = await slotStore.renameIfUnchanged({
      slot: options.slot,
      expectedOriginal: original,
      alias: options.name,
      signal: options.signal,
    });
    const outcome = CLI_SLOT_MUTATION_OUTCOME_CHIPS.run(
      CLI_SLOT_MUTATION_OUTCOME_TABLE,
      { storeResultKind: result.kind },
    );
    for (let __policyOnce10 = (outcome.action === 'fail-slot-not-found') ? 1 : 0; __policyOnce10-- > 0;) {
      return {
        kind: 'failed',
        stage: outcome.stage,
        error: {
          code: outcome.errorCode ?? 'slot_not_found',
          message: `槽位 ${options.slot} 未配置。`,
          action: '请先运行 zterm slot set <slot>。',
        },
      };
    }
    for (let __policyOnce11 = (outcome.action === 'fail-slot-changed' && result.kind === 'slot_changed') ? 1 : 0; __policyOnce11-- > 0;) {
      return {
        kind: 'failed',
        stage: outcome.stage,
        error: {
          code: outcome.errorCode ?? 'slot_changed',
          message: '槽位已被其他进程修改，本次别名未覆盖。',
          action: '请重新运行 zterm slot rename。',
        },
        current: (result as { current: CliSlotBinding | undefined }).current,
      };
    }
    for (let __policyOnce12 = (result.kind === 'saved') ? 1 : 0; __policyOnce12-- > 0;) {
      const savedResult = result as { slot: number; binding: CliSlotBinding };
      return { kind: 'ok', value: { slot: savedResult.slot, binding: savedResult.binding } };
    }
    throw new Error(`unexpected rename outcome: ${String((result as { kind?: unknown }).kind)}`);
  } catch (error) {
    for (let __policyOnce13 = (isCancellation(error)) ? 1 : 0; __policyOnce13-- > 0;) { return { kind: 'cancelled', stage: 'save' }; }
    return mapFailure('save', error, 'slot_rename_failed', '无法保存槽位别名。');
  }
})();
})();
}

export async function selectSlotCommand(
  options: SelectSlotCommandOptions,
): Promise<SelectSlotCommandResult> {
const slotStore = new SlotStore(options.store);
let slots: SlotListEntry[];
try {
    slots = await slotStore.list(options.signal);
  } catch (error) {
    for (let __policyOnce14 = (isCancellation(error)) ? 1 : 0; __policyOnce14-- > 0;) { return { kind: 'cancelled', stage: 'select' }; }
    return mapFailure('select', error, 'slot_list_failed', '无法读取本地槽位。');
  }
return (slots.length === 0) ? (() => { return noSlotsFailure(); })() : (async () => {
let selectedSlot: number;
try {
    selectedSlot = await options.prompts.select(
      '选择槽位',
      slots.map((entry) => ({
        label: slotDisplayLabel(entry),
        value: entry.slot,
      })),
    );
  } catch (error) {
    for (let __policyOnce15 = (isCancellation(error)) ? 1 : 0; __policyOnce15-- > 0;) { return { kind: 'cancelled', stage: 'select' }; }
    return mapFailure('select', error, 'slot_select_failed', '无法选择槽位。');
  }
try {
    const binding = await slotStore.read(selectedSlot, options.signal);
    for (let __policyOnce16 = (!binding) ? 1 : 0; __policyOnce16-- > 0;) {
      return {
        kind: 'failed',
        stage: 'select',
        error: {
          code: 'slot_not_found',
          message: '所选槽位已不存在。',
          action: '请重新运行 zterm。',
        },
      };
    }
    return { kind: 'ok', value: { slot: selectedSlot, binding: binding! } };
  } catch (error) {
    for (let __policyOnce17 = (isCancellation(error)) ? 1 : 0; __policyOnce17-- > 0;) { return { kind: 'cancelled', stage: 'select' }; }
    return mapFailure('select', error, 'slot_read_failed', '无法读取所选槽位。');
  }
})();
}

export async function resolveSlotCommand(
  options: ResolveSlotCommandOptions,
): Promise<ResolveSlotCommandResult> {
return (!isValidPositiveSlot(options.slot)) ? (() => {
    return invalidSlot(options.slot);
  })() : (async () => {
try {
    const binding = await new SlotStore(options.store).read(options.slot, options.signal);
    for (let __policyOnce18 = (!binding) ? 1 : 0; __policyOnce18-- > 0;) {
      return {
        kind: 'failed',
        stage: 'resolve',
        error: {
          code: 'slot_not_found',
          message: `槽位 ${options.slot} 未配置。`,
          action: '请先运行 zterm slot set <slot>。',
        },
      };
    }
    return { kind: 'ok', value: { slot: options.slot, binding: binding! } };
  } catch (error) {
    for (let __policyOnce19 = (isCancellation(error)) ? 1 : 0; __policyOnce19-- > 0;) { return { kind: 'cancelled', stage: 'resolve' }; }
    return mapFailure('resolve', error, 'slot_read_failed', '无法读取槽位。');
  }
})();
}

export async function slotSetCommand(options: SlotSetOptions): Promise<SlotSetResult> {
return (!isValidPositiveSlot(options.slot)) ? (() => {
    return invalidSlot(options.slot);
  })() : (async () => {
const signal = options.signal ?? new AbortController().signal;
const slotStore = new SlotStore(options.store);
let original: CliSlotBinding | undefined;
try {
    original = await slotStore.read(options.slot, signal);
  } catch (error) {
    for (let __policyOnce20 = (isCancellation(error)) ? 1 : 0; __policyOnce20-- > 0;) { return { kind: 'cancelled', stage: 'read' }; }
    return mapFailure('read', error, 'slot_read_failed', '无法读取原槽位。');
  }
let auth: StoredCliAuth | undefined;
try {
    auth = await readStoredCliAuth(options.store, signal);
  } catch (error) {
    for (let __policyOnce21 = (isCancellation(error)) ? 1 : 0; __policyOnce21-- > 0;) { return { kind: 'cancelled', stage: 'auth' }; }
    return mapFailure('auth', error, 'auth_config_invalid', '无法读取本机登录态。');
  }
return (!auth) ? (() => {
    return {
      kind: 'failed',
      stage: 'auth',
      error: {
        code: 'auth_required',
        message: '尚未登录或本机登录态缺少服务器配置。',
        action: '请先运行 zterm login。',
      },
    };
  })() : (async () => {
const loadDirectoryForAuth = async (currentAuth: StoredCliAuth): Promise<RelayAccountDirectory | SlotSetResult> => {
const accountSession = {
      relayBaseUrl: currentAuth.relayBaseUrl,
      accessToken: currentAuth.accessToken,
    };
const account = await options.account.me(accountSession, signal);
return (account.user.id !== currentAuth.userId) ? (() => {
      return {
        kind: 'failed',
        stage: 'account',
        error: {
          code: 'auth_account_changed',
          message: '当前登录账号与本机记录不一致。',
          action: '请重新运行 zterm login。',
        },
      };
    })() : (async () => {
const fetchedDirectory = await options.account.directory(accountSession, signal);
return (fetchedDirectory.user.id !== currentAuth.userId) ? (() => {
      return {
        kind: 'failed',
        stage: 'account',
        error: {
          code: 'auth_account_changed',
          message: '服务器目录不属于当前登录账号。',
          action: '请重新运行 zterm login。',
        },
      };
    })() : (async () => {
return fetchedDirectory;
})();
})();
};
let directory!: RelayAccountDirectory;
try {
    const loaded = await loadDirectoryForAuth(auth!);
    for (let __policyOnce22 = ('kind' in loaded) ? 1 : 0; __policyOnce22-- > 0;) { return loaded as SlotSetResult; }
    directory = loaded as RelayAccountDirectory;
  } catch (error) {
    for (let __policyOnce23 = (isCancellation(error)) ? 1 : 0; __policyOnce23-- > 0;) { return { kind: 'cancelled', stage: 'account' }; }
    for (const __policyCond1 of [(isAuthInvalidError(error))]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      const nextAuth = await tryReauthenticateFromDaemon(options.store, options.account, signal);
      for (const __policyCond1 of [(nextAuth)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
        auth = nextAuth;
        try {
          const retried = await loadDirectoryForAuth(auth!);
          for (let __policyOnce24 = ('kind' in retried) ? 1 : 0; __policyOnce24-- > 0;) { return retried as SlotSetResult; }
          directory = retried as RelayAccountDirectory;
        } catch (retryError) {
          for (let __policyOnce25 = (isCancellation(retryError)) ? 1 : 0; __policyOnce25-- > 0;) { return { kind: 'cancelled', stage: 'account' }; }
          return mapFailure('account', retryError, 'directory_failed', '无法读取账号服务器目录。');
        }
      } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
        return mapFailure('account', error, 'directory_failed', '无法读取账号服务器目录。');
      } }
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
      return mapFailure('account', error, 'directory_failed', '无法读取账号服务器目录。');
    } }
  }
let servers: SlotServerChoice[];
try {
    servers = serverChoices(directory);
  } catch (error) {
    return mapFailure('servers', error, 'directory_invalid', '服务器目录包含重复身份。');
  }
return (servers.length === 0) ? (() => {
    return {
      kind: 'failed',
      stage: 'servers',
      error: {
        code: 'no_servers',
        message: '账号目录中没有运行 daemon 的服务器。',
        action: '请先启动 daemon 并刷新账号目录。',
      },
    };
  })() : (async () => {
const cleanupErrors: CommandError[] = [];
while (true) {
    let serverIndex!: number;
    for (const __policyCond2 of [(options.device !== undefined)]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
      const matched = matchServerChoice(servers, options.device!);
      for (let __policyOnce26 = (matched.kind === 'error') ? 1 : 0; __policyOnce26-- > 0;) {
        return {
          kind: 'failed',
          stage: 'server',
          error: {
            code: (matched as { code: string }).code,
            message: (matched as { message: string }).message,
            action: '请运行 zterm list 查看可用设备名称或 deviceId。',
          },
        };
      }
      serverIndex = (matched as { index: number }).index;
    } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) {
      try {
        serverIndex = await options.prompts.select(
          '选择服务器',
          servers.map((server, index) => ({ label: serverLabel(server), value: index })),
        );
      } catch (error) {
        for (let __policyOnce27 = (isCancellation(error)) ? 1 : 0; __policyOnce27-- > 0;) { return { kind: 'cancelled', stage: 'server' }; }
        return mapFailure('server', error, 'server_select_failed', '无法选择服务器。');
      }
    } }
    const server = servers[serverIndex]!;
    for (let __policyOnce28 = (!server) ? 1 : 0; __policyOnce28-- > 0;) {
      return mapFailure(
        'server',
        new Error('selected server index is invalid'),
        'server_select_failed',
        '服务器选择无效。',
      );
    }

    let connection: SlotConnection;
    try {
      connection = await options.connectionFactory({ account: auth!, server, signal });
    } catch (error) {
      for (let __policyOnce29 = (isCancellation(error)) ? 1 : 0; __policyOnce29-- > 0;) { return { kind: 'cancelled', stage: 'connection' }; }
      return mapFailure('connection', error, 'connection_failed', '无法建立目标连接。');
    }

    let closeAttempted = false;
    const closeOnce = async (): Promise<boolean> => {
return (closeAttempted) ? (() => { return true; })() : (async () => {
closeAttempted = true;
try {
        await connection.close('slot-configure-complete');
        return true;
      } catch (error) {
        cleanupErrors.push(
          toCommandError('cleanup', error, 'connection_close_failed', '无法关闭本次连接。'),
        );
        return false;
      }
})();
};
    const finish = async (result: SlotSetResult): Promise<SlotSetResult> => {
await closeOnce();
return (cleanupErrors.length === 0) ? (() => { return result; })() : (async () => {
return { ...result, cleanupErrors: [...cleanupErrors] };
})();
};

    try {
      sessionLoop: while (true) {
        let sessions: SlotSessionTarget[];
        try {
          sessions = sessionChoices(await connection.listSessions());
        } catch (error) {
          return await finish(
            isCancellation(error)
              ? { kind: 'cancelled', stage: 'sessions' }
              : mapFailure('sessions', error, 'session_list_failed', '无法读取 session 列表。'),
          );
        }
        const trimmedSessionQuery =
          options.session !== undefined ? options.session.trim() : '';
        const sessionMatchIndices =
          options.session !== undefined
            ? findMatchingSessionIndices(sessions, trimmedSessionQuery)
            : [];
        const sessionPlan = CLI_SLOT_SESSION_MATCH_CHIPS.run(
          CLI_SLOT_SESSION_MATCH_TABLE,
          {
            enforceNonEmptyCatalog: true,
            availableSessionCount: sessions.length,
            hasSessionQuery: options.session !== undefined,
            queryMatchCount: sessionMatchIndices.length,
            firstMatchedIndex: sessionMatchIndices[0] ?? -1,
            hasDeviceFlag: options.device !== undefined,
          },
        );
        for (let __policyOnce30 = (sessionPlan.action === 'reject-no-stable-sessions') ? 1 : 0; __policyOnce30-- > 0;) {
          return await finish({
            kind: 'failed',
            stage: 'sessions',
            error: {
              code: sessionPlan.errorCode ?? 'stable_session_unavailable',
              message: '没有同时提供 backend 和 stableId 的可绑定 session。',
              action: '请确认 daemon backend 支持稳定 session 身份。',
            },
          });
        }
        for (let __policyOnce31 = (sessionPlan.action === 'reject-session-ambiguous') ? 1 : 0; __policyOnce31-- > 0;) {
          return await finish({
            kind: 'failed',
            stage: 'session',
            error: {
              code: sessionPlan.errorCode ?? 'session_ambiguous',
              message: `匹配到多个名为 "${trimmedSessionQuery}" 的 session，请使用 stableId。`,
              action: '请运行 zterm session list 查看可用 session。',
            },
          });
        }
        for (let __policyOnce32 = (sessionPlan.action === 'reject-session-not-found') ? 1 : 0; __policyOnce32-- > 0;) {
          return await finish({
            kind: 'failed',
            stage: 'session',
            error: {
              code: sessionPlan.errorCode ?? 'session_not_found',
              message: `未找到名为 "${trimmedSessionQuery}" 的 session。`,
              action: '请运行 zterm session list 查看可用 session。',
            },
          });
        }

        let sessionIndex!: number;
        for (const __policyCond33 of [(sessionPlan.action === 'select-query-match'
          || sessionPlan.action === 'auto-select-first-session')]) { for (let __policyOnce33 = __policyCond33 ? 1 : 0; __policyOnce33-- > 0;) {
          sessionIndex = sessionPlan.selectedIndex;
        } for (let __policyElse33 = __policyCond33 ? 0 : 1; __policyElse33-- > 0;) {
          try {
            sessionIndex = await options.prompts.select(
              '选择 session',
              sessions.map((session, index) => ({
                label: sessionLabel(session),
                value: index,
              })),
            );
          } catch (error) {
            return await finish(
              isCancellation(error)
                ? { kind: 'cancelled', stage: 'session' }
                : mapFailure('session', error, 'session_select_failed', '无法选择 session。'),
            );
          }
        } }
        const session = sessions[sessionIndex]!;
        for (let __policyOnce34 = (!session) ? 1 : 0; __policyOnce34-- > 0;) {
          return await finish(mapFailure(
            'session',
            new Error('selected session index is invalid'),
            'session_select_failed',
            'session 选择无效。',
          ));
        }

        const nonInteractiveSave = options.device !== undefined;
        __policyT3: while (true) {
          let action: 'save' | 'preview' | 'sessions' | 'servers' | 'exit' = 'save';
          for (const __policyCond35 of [(nonInteractiveSave)]) { for (let __policyOnce35 = __policyCond35 ? 1 : 0; __policyOnce35-- > 0;) {
            action = 'save';
          } for (let __policyElse35 = __policyCond35 ? 0 : 1; __policyElse35-- > 0;) {
            try {
              action = await options.prompts.select<
                'save' | 'preview' | 'sessions' | 'servers' | 'exit'
              >(
                `配置槽位 ${options.slot}`,
                [
                  { label: `保存到槽位 ${options.slot}`, value: 'save' },
                  { label: '预览 snapshot', value: 'preview' },
                  { label: '重新选择 session', value: 'sessions' },
                  { label: '返回服务器选择', value: 'servers' },
                  { label: '退出配置', value: 'exit' },
                ],
              );
            } catch (error) {
              return await finish(
                isCancellation(error)
                  ? { kind: 'cancelled', stage: 'action' }
                  : mapFailure('action', error, 'action_select_failed', '无法选择下一步操作。'),
              );
            }
          } }

          for (let __policyOnce3 = (action === 'preview') ? 1 : 0; __policyOnce3-- > 0;) {
            try {
              const preview = await connection.readSnapshot(session, options.maxLines ?? 80);
              const previewVerify = CLI_SLOT_PREVIEW_VERIFY_CHIPS.run(
                CLI_SLOT_PREVIEW_VERIFY_TABLE,
                {
                  previewStatus: preview.status,
                  failureCode: preview.status === 'failed' ? preview.code : undefined,
                  previewBackend: preview.status === 'available' ? preview.backend : undefined,
                  expectedBackend: session.backend,
                  previewStableId: preview.status === 'available' ? preview.stableId : undefined,
                  expectedStableId: session.stableId,
                },
              );
              for (let __policyOnce36 = (previewVerify.action === 'fail-preview-session-missing') ? 1 : 0; __policyOnce36-- > 0;) {
                return await finish({
                  kind: 'failed',
                  stage: 'preview',
                  error: {
                    code: previewVerify.errorCode ?? 'session_not_found',
                    message: '预览时 session 已不存在。',
                    action: '请重新读取 session 列表后重试。',
                  },
                });
              }
              for (let __policyOnce37 = (previewVerify.action === 'fail-preview-identity-changed') ? 1 : 0; __policyOnce37-- > 0;) {
                return await finish({
                  kind: 'failed',
                  stage: 'preview',
                  error: {
                    code: previewVerify.errorCode ?? 'session_identity_changed',
                    message: '预览时 session 身份已改变。',
                    action: '请重新读取 session 列表后重试。',
                  },
                });
              }
              for (let __policyOnce38 = (previewVerify.action === 'fail-snapshot-identity-mismatch') ? 1 : 0; __policyOnce38-- > 0;) {
                return await finish({
                  kind: 'failed',
                  stage: 'preview',
                  error: {
                    code: previewVerify.errorCode ?? 'snapshot_identity_mismatch',
                    message: 'snapshot 身份与所选 session 不一致。',
                    action: '请重新读取 session 列表后重试。',
                  },
                });
              }
              await options.renderPreview(preview, session);
            } catch (error) {
              return await finish(
                isCancellation(error)
                  ? { kind: 'cancelled', stage: 'preview' }
                  : mapFailure('preview', error, 'preview_failed', '无法预览 snapshot。'),
              );
            }
            continue __policyT3;
          }

          for (let __policyOnce39 = (action === 'sessions') ? 1 : 0; __policyOnce39-- > 0;) { break __policyT3; }
          for (let __policyOnce4 = (action === 'servers') ? 1 : 0; __policyOnce4-- > 0;) {
            for (let __policyOnce40 = (!await closeOnce()) ? 1 : 0; __policyOnce40-- > 0;) {
              return {
                kind: 'failed',
                stage: 'cleanup',
                error: {
                  code: 'connection_close_failed',
                  message: '无法关闭本次连接。',
                  action: '请检查连接状态后重试 zterm slot set。',
                },
                cleanupErrors: [...cleanupErrors],
              };
            }
            break sessionLoop;
          }
          for (let __policyOnce41 = (action === 'exit') ? 1 : 0; __policyOnce41-- > 0;) {
            return await finish({ kind: 'cancelled', stage: 'exit' });
          }

          let resolvedAlias = original?.alias;
          for (let __policyOnce42 = (options.alias !== undefined) ? 1 : 0; __policyOnce42-- > 0;) {
            try {
              resolvedAlias = normalizeSlotAlias(options.alias);
            } catch (error) {
              return await finish(
                mapFailure('validate', error, 'invalid_alias', '槽位别名无效。'),
              );
            }
          }
          const binding: CliSlotBinding = {
            ...(resolvedAlias === undefined ? {} : { alias: resolvedAlias }),
            account: {
              relayBaseUrl: auth!.relayBaseUrl,
              userId: auth!.userId,
            },
            server: {
              deviceId: server.deviceId,
              daemonHostId: server.daemonHostId,
              displayName: server.displayName,
            },
            session: {
              backend: session.backend,
              stableId: session.stableId,
              name: session.name,
            },
            widthMode: options.widthMode ?? original?.widthMode ?? 'adaptive-phone',
          };

          let result: SlotSetResult;
          try {
            const saved = await slotStore.saveIfUnchanged({
              slot: options.slot,
              expected: original,
              binding,
              signal,
            });
            const outcome = CLI_SLOT_MUTATION_OUTCOME_CHIPS.run(
              CLI_SLOT_MUTATION_OUTCOME_TABLE,
              { storeResultKind: saved.kind },
            );
            ((outcome.action === 'fail-slot-changed' && saved.kind === 'slot_changed') ? (() => {
              result = {
                kind: 'failed',
                stage: outcome.stage,
                error: {
                  code: outcome.errorCode ?? 'slot_changed',
                  message: '槽位已被其他进程修改，本次草稿未覆盖。',
                  action: '请重新运行 zterm slot set 并确认最新绑定。',
                },
                current: saved.current,
              };
            })() : (() => { ((saved.kind === 'saved') ? (() => {
              result = {
                kind: 'ok',
                value: {
                  slot: options.slot,
                  binding: saved.binding,
                },
              };
            })() : (() => {
              throw new Error(`unexpected save outcome: ${String((saved as { kind?: unknown }).kind)}`);
            })()); })());
          } catch (error) {
            result = isCancellation(error)
              ? { kind: 'cancelled', stage: 'save' }
              : mapFailure('save', error, 'slot_save_failed', '无法保存槽位。');
          }
          return await finish(result);
        }
      }
    } catch (error) {
      return await finish(
        isCancellation(error)
          ? { kind: 'cancelled', stage: 'command' }
          : mapFailure('command', error, 'slot_command_failed', '槽位配置未完成。'),
      );
    }
  }
})();
})();
})();
}
