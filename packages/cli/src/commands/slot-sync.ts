// @policy-table
import {
  AccountClientError,
  type AccountClient,
  type AuthSession,
} from '../account-client.js';
import {
  SlotConfigValidationError,
  projectSyncedSlot,
  type CloudSlotResponse,
  type CloudSlotState,
  type SyncedSlot,
  type SyncedSlotBinding,
} from '../../../shared/src/connection/cli-slot-config.js';
import {
  ConfigStoreError,
  type SharedConfigStore,
} from '../../../shared/src/node/shared-config.js';
import {
  SlotStore,
  type CliSlotBinding,
  type SlotSyncBaseline,
  type SlotSyncScope,
} from '../slot-store.js';
import {
  toCommandError,
  type CommandError,
  type StoredCliAuth,
} from './auth.js';
import {
  isAuthInvalidError,
  tryReauthenticateFromDaemon,
} from './cli-context.js';

const NEVER_ABORTED = new AbortController().signal;

export interface SlotSyncCommandOptions {
  store: SharedConfigStore;
  account: Pick<AccountClient, 'readSlotConfig' | 'replaceSlotConfig' | 'replaceSlot'>
    & Partial<Pick<AccountClient, 'login'>>;
  direction: 'pull' | 'push';
  scope: SlotSyncScope;
  signal?: AbortSignal;
}

export type SlotSyncCommandResult =
  | {
      kind: 'ok';
      direction: 'pull' | 'push';
      scope: SlotSyncScope;
      count: number;
    }
  | { kind: 'cancelled'; stage: string }
  | { kind: 'failed'; stage: string; error: CommandError };

export async function slotSyncCommand(
  options: SlotSyncCommandOptions,
): Promise<SlotSyncCommandResult> {
return (options.signal?.aborted) ? (() => { return cancelled('preflight'); })() : (() => {
const scope = normalizeScope(options.scope);
return (!scope) ? (() => {
    return failure('validate', {
      code: 'invalid_scope',
      message: '槽位同步范围无效。',
      action: '请使用大于等于 1 的槽位号或 --all。',
    });
  })() : (options.direction === 'pull') ? (() => { return pull(options, scope); })() : (options.direction === 'push') ? (() => { return push(options, scope); })() : (() => {
return failure('validate', {
    code: 'invalid_direction',
    message: '槽位同步方向无效。',
    action: '请使用 pull 或 push。',
  });
})();
})();
}

function normalizeScope(scope: unknown): SlotSyncScope | undefined {
return (scope === null || typeof scope !== 'object') ? (() => { return undefined; })() : (() => {
const value = scope as { kind?: unknown; slot?: unknown };
return (value.kind === 'all') ? (() => { return { kind: 'all' }; })() : (value.kind === 'one'
    && typeof value.slot === 'number'
    && Number.isInteger(value.slot)
    && value.slot >= 1) ? (() => {
    return { kind: 'one', slot: value.slot };
  })() : (() => {
return undefined;
})();
})();
}

async function pull(
  options: SlotSyncCommandOptions,
  scope: SlotSyncScope,
): Promise<SlotSyncCommandResult> {
const slots = new SlotStore(options.store);
let baseline: SlotSyncBaseline | undefined;
try {
    baseline = await slots.readSyncBaseline(scope, options.signal);
  } catch (error) {
    for (let __policyOnce1 = (isCancellationError(error)) ? 1 : 0; __policyOnce1-- > 0;) { return cancelled('read'); }
    return mapFailure('read', error, 'slot_sync_read_failed', '无法读取本地槽位。');
  }
return (!baseline) ? (() => { return loginRequired('pull'); })() : (async () => {
let auth = baseline!.account.auth;
let response!: CloudSlotResponse;
const signal = options.signal ?? NEVER_ABORTED;
try {
    response = await options.account.readSlotConfig(authSession(auth), signal);
  } catch (error) {
    for (let __policyOnce2 = (isCancellationError(error)) ? 1 : 0; __policyOnce2-- > 0;) { return cancelled('read'); }
    for (const __policyCond1 of [(isAuthInvalidError(error))]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      const nextAuth = await tryReauthenticateFromDaemon(options.store, options.account, signal);
      for (const __policyCond1 of [(nextAuth)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
        const refreshedBaseline = await slots.readSyncBaseline(scope, options.signal).catch(() => undefined);
        for (const __policyCond1 of [(refreshedBaseline)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
          baseline = refreshedBaseline;
          auth = baseline!.account.auth;
          try {
            response = await options.account.readSlotConfig(authSession(auth), signal);
          } catch (retryError) {
            for (let __policyOnce3 = (isCancellationError(retryError)) ? 1 : 0; __policyOnce3-- > 0;) { return cancelled('read'); }
            return mapFailure('read', retryError, 'slot_pull_failed', '无法读取云端槽位。');
          }
        } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
          return mapFailure('read', error, 'slot_pull_failed', '无法读取云端槽位。');
        } }
      } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
        return mapFailure('read', error, 'slot_pull_failed', '无法读取云端槽位。');
      } }
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
      return mapFailure('read', error, 'slot_pull_failed', '无法读取云端槽位。');
    } }
  }
return (response.userId !== auth.userId) ? (() => {
    return failure('read', {
      code: 'cloud_account_mismatch',
      message: '云端返回的账号与当前登录账号不一致，未修改本地槽位。',
      action: '请重新登录或确认 relay 地址后重试。',
    });
  })() : (!response.config.configured) ? (() => {
    return failure('read', {
      code: 'cloud_config_missing',
      message: '云端尚未配置槽位，本地槽位未修改。',
      action: '请先运行 zterm slot push <slot> 或 zterm slot push --all 创建云端配置。',
    });
  })() : (async () => {
const cloudSlots = (response.config as Extract<CloudSlotState, { configured: true }>).slots;
try {
    const applied = await slots.applyPulledSlots({
      baseline: baseline!,
      slots: cloudSlots,
      signal: options.signal,
    });
    for (let __policyOnce4 = (applied.kind === 'saved') ? 1 : 0; __policyOnce4-- > 0;) {
      return {
        kind: 'ok',
        direction: 'pull',
        scope: baseline!.scope,
        count: baseline!.scope.kind === 'one' ? 1 : cloudSlots.length,
      };
    }
    for (let __policyOnce5 = (applied.kind === 'auth_changed') ? 1 : 0; __policyOnce5-- > 0;) {
      return failure('commit', {
        code: 'auth_changed',
        message: '登录状态已变化，本次拉取未修改本地槽位。',
        action: '请确认当前账号后重新运行 zterm slot pull。',
      });
    }
    for (let __policyOnce6 = (applied.kind === 'slot_changed') ? 1 : 0; __policyOnce6-- > 0;) {
      return failure('commit', {
        code: 'slot_changed',
        message: '本地槽位在拉取期间已变化，本次未覆盖。',
        action: '请确认本地槽位后重新运行 zterm slot pull。',
      });
    }
    for (let __policyOnce7 = (applied.kind === 'foreign_slot_conflict') ? 1 : 0; __policyOnce7-- > 0;) {
      return failure('commit', {
        code: 'foreign_slot_conflict',
        message: `云端槽位与本地其他账号的槽位冲突：${(applied as { slots: number[] }).slots.join('、')}。未写入任何槽位。`,
        action: '请先处理冲突槽位后重试。',
      });
    }
    return failure('read', {
      code: 'cloud_slot_missing',
      message: baseline!.scope.kind === 'one'
        ? `云端没有槽位 ${baseline!.scope.slot}，本地槽位未修改。`
        : '云端槽位缺失，本地槽位未修改。',
      action: '请确认云端槽位号后重试。',
    });
  } catch (error) {
    for (let __policyOnce8 = (isCancellationError(error)) ? 1 : 0; __policyOnce8-- > 0;) { return cancelled('commit'); }
    for (let __policyOnce9 = (error instanceof SlotConfigValidationError) ? 1 : 0; __policyOnce9-- > 0;) {
      return failure('validate', {
        code: 'invalid_slot_config',
        message: '云端槽位数据未通过校验，本地槽位未修改。',
        action: '请检查 relay 服务版本或稍后重试。',
      });
    }
    return mapFailure('commit', error, 'slot_pull_failed', '无法保存云端槽位。');
  }
})();
})();
}

async function push(
  options: SlotSyncCommandOptions,
  scope: SlotSyncScope,
): Promise<SlotSyncCommandResult> {
const slots = new SlotStore(options.store);
let baseline: SlotSyncBaseline | undefined;
try {
    baseline = await slots.readSyncBaseline(scope, options.signal);
  } catch (error) {
    for (let __policyOnce10 = (isCancellationError(error)) ? 1 : 0; __policyOnce10-- > 0;) { return cancelled('read'); }
    return mapFailure('read', error, 'slot_sync_read_failed', '无法读取本地槽位。');
  }
return (!baseline) ? (() => { return loginRequired('push'); })() : (async () => {
let auth = baseline!.account.auth;
let selected: Array<{ slot: number; binding: CliSlotBinding }> = [];
for (const __policyCond2 of [(scope.kind === 'one')]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
    const entry = baseline.entries.find((item) => item.slot === (scope as { kind: 'one'; slot: number }).slot);
    for (let __policyOnce11 = (!entry) ? 1 : 0; __policyOnce11-- > 0;) {
      return failure('select', {
        code: 'slot_missing',
        message: `本地槽位 ${(scope as { kind: 'one'; slot: number }).slot} 未配置，未推送。`,
        action: '请先运行 zterm slot set <slot> 配置槽位。',
      });
    }
    for (let __policyOnce12 = (!sameAccount(entry!.binding, auth)) ? 1 : 0; __policyOnce12-- > 0;) {
      return failure('select', {
        code: 'slot_account_mismatch',
        message: `本地槽位 ${(scope as { kind: 'one'; slot: number }).slot} 属于其他账号，未推送。`,
        action: '请登录该槽位所属账号，或选择当前账号的槽位后重试。',
      });
    }
    selected = [entry!];
  } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) {
    selected = baseline.entries.filter((entry) => sameAccount(entry!.binding, auth));
  } }
let projected: SyncedSlot[];
try {
    projected = selected.map((entry) => projectSyncedSlot(entry.slot, entry.binding));
  } catch (error) {
    for (let __policyOnce13 = (error instanceof SlotConfigValidationError) ? 1 : 0; __policyOnce13-- > 0;) {
      return failure('validate', {
        code: 'invalid_slot_config',
        message: '本地槽位数据未通过校验，未推送。',
        action: '请修正本地槽位后重试。',
      });
    }
    return mapFailure('validate', error, 'invalid_slot_config', '本地槽位数据无效，未推送。');
  }
try {
    const check = await slots.checkSyncBaseline(baseline!, options.signal);
    for (let __policyOnce14 = (check.kind === 'auth_changed') ? 1 : 0; __policyOnce14-- > 0;) {
      return failure('preflight', {
        code: 'auth_changed',
        message: '登录状态已变化，本次推送未发出。',
        action: '请确认当前账号后重新运行 zterm slot push。',
      });
    }
    for (let __policyOnce15 = (check.kind === 'slot_changed') ? 1 : 0; __policyOnce15-- > 0;) {
      return failure('preflight', {
        code: 'slot_changed',
        message: '本地槽位在推送前已变化，本次推送未发出。',
        action: '请确认本地槽位后重新运行 zterm slot push。',
      });
    }
  } catch (error) {
    for (let __policyOnce16 = (isCancellationError(error)) ? 1 : 0; __policyOnce16-- > 0;) { return cancelled('preflight'); }
    return mapFailure('preflight', error, 'slot_sync_read_failed', '无法确认本地槽位状态。');
  }
const signal = options.signal ?? NEVER_ABORTED;
const sendPush = async (sessionAuth: StoredCliAuth) =>
    scope.kind === 'one'
      ? options.account.replaceSlot(
        authSession(sessionAuth),
        scope.slot,
        bindingWithoutSlot(projected[0]),
        signal,
      )
      : options.account.replaceSlotConfig(
        authSession(sessionAuth),
        projected,
        signal,
      );
try {
    const response = await sendPush(auth);
    for (let __policyOnce17 = (response.userId !== auth.userId) ? 1 : 0; __policyOnce17-- > 0;) { return remoteUnknown(); }
    return {
      kind: 'ok',
      direction: 'push',
      scope: baseline!.scope,
      count: projected.length,
    };
  } catch (error) {
    for (let __policyOnce2 = (isAuthInvalidError(error)) ? 1 : 0; __policyOnce2-- > 0;) {
      const nextAuth = await tryReauthenticateFromDaemon(options.store, options.account, signal);
      for (let __policyOnce2 = (nextAuth) ? 1 : 0; __policyOnce2-- > 0;) {
        const refreshedBaseline = await slots.readSyncBaseline(scope, options.signal).catch(() => undefined);
        for (let __policyOnce3 = (refreshedBaseline) ? 1 : 0; __policyOnce3-- > 0;) {
          baseline = refreshedBaseline;
          auth = baseline!.account.auth;
          try {
            const retryResponse = await sendPush(auth);
            for (let __policyOnce18 = (retryResponse.userId !== auth.userId) ? 1 : 0; __policyOnce18-- > 0;) { return remoteUnknown(); }
            return {
              kind: 'ok',
              direction: 'push',
              scope: baseline!.scope,
              count: projected.length,
            };
          } catch (retryError) {
            return pushWriteFailure(retryError);
          }
        }
      }
    }
    return pushWriteFailure(error);
  }
})();
}

function bindingWithoutSlot(slot: SyncedSlot): SyncedSlotBinding {
  return {
    ...(slot.alias === undefined ? {} : { alias: slot.alias }),
    server: slot.server,
    session: slot.session,
    widthMode: slot.widthMode,
  };
}

function authSession(auth: StoredCliAuth): AuthSession {
  return {
    relayBaseUrl: auth.relayBaseUrl,
    accessToken: auth.accessToken,
  };
}

function sameAccount(binding: unknown, auth: StoredCliAuth): boolean {
return (binding === null || typeof binding !== 'object' || Array.isArray(binding)) ? (() => {
    return false;
  })() : (() => {
const account = (binding as { account?: unknown }).account;
return (account === null || typeof account !== 'object' || Array.isArray(account)) ? (() => {
    return false;
  })() : (() => {
const record = account as Record<string, unknown>;
return record.relayBaseUrl === auth.relayBaseUrl
    && record.userId === auth.userId;
})();
})();
}

function loginRequired(direction: 'pull' | 'push'): SlotSyncCommandResult {
  return failure('auth', {
    code: 'login_required',
    message: direction === 'pull'
      ? '未登录，无法拉取云端槽位。'
      : '未登录，无法推送本地槽位。',
    action: '请先运行 zterm login。',
  });
}

function pushWriteFailure(error: unknown): SlotSyncCommandResult {
  for (let __policyOnce4 = (error instanceof AccountClientError) ? 1 : 0; __policyOnce4-- > 0;) {
    const accountError = error as AccountClientError;
    for (let __policyOnce19 = (accountError.code === 'cancelled' && accountError.requestDispatched === false) ? 1 : 0; __policyOnce19-- > 0;) {
      return cancelled('write');
    }
    for (let __policyOnce20 = (accountError.requestDispatched === false) ? 1 : 0; __policyOnce20-- > 0;) {
      return mapFailure('write', error, 'slot_push_failed', '无法推送本地槽位。');
    }
    for (let __policyOnce21 = (accountError.definitiveRejection) ? 1 : 0; __policyOnce21-- > 0;) {
      return mapFailure('write', error, 'slot_push_failed', '云端拒绝了本次推送。');
    }
  }
  return remoteUnknown();
}

function remoteUnknown(): SlotSyncCommandResult {
  return failure('write', {
    code: 'remote_commit_unknown',
    message: '云端写入结果无法确认，本次推送可能已生效。',
    action: '请先重新读取云端槽位确认当前内容，再决定是否再次推送。',
  });
}

function isCancellationError(error: unknown): boolean {
  return (error instanceof AccountClientError && error.code === 'cancelled')
    || (error instanceof ConfigStoreError && error.code === 'config_aborted')
    || (error instanceof Error && error.name === 'AbortError');
}

function cancelled(stage: string): SlotSyncCommandResult {
  return { kind: 'cancelled', stage };
}

function failure(stage: string, error: CommandError): SlotSyncCommandResult {
  return { kind: 'failed', stage, error };
}

function mapFailure(
  stage: string,
  error: unknown,
  fallbackCode: string,
  fallbackMessage: string,
): SlotSyncCommandResult {
  return failure(stage, toCommandError(stage, error, fallbackCode, fallbackMessage));
}
