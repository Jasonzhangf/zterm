// @policy-table
import { randomUUID } from 'node:crypto';
import { AccountClientError, type AccountClient } from '../account-client.js';
import { clearCachedAccount, writeCachedAccount } from '../directory-cache.js';
import {
  AccountState,
  safeAuthGeneration,
  type LoginAttempt,
  type NewAuthSession,
} from '../account-state.js';
import {
  CLI_AUTH_BOOTSTRAP_CHIPS,
  CLI_AUTH_BOOTSTRAP_TABLE,
} from '../operators/cli-auth-bootstrap-chips.js';
import {
  PromptCancelledError,
  PromptUnsupportedError,
  type PromptPort,
} from '../prompts.js';
import {
  ConfigStoreError,
  type JsonObject,
  type SharedConfigStore,
} from '../../../shared/src/node/shared-config.js';

export interface CommandError {
  code: string;
  message: string;
  action?: string;
  status?: number;
}

export interface CommandCancelled {
  kind: 'cancelled';
  stage: string;
}

export interface CommandFailed {
  kind: 'failed';
  stage: string;
  error: CommandError;
}

export interface CliServer {
  relayBaseUrl: string;
}

export interface StoredCliAuth {
  relayBaseUrl: string;
  loginId: string;
  userId: string;
  username: string;
  accessToken: string;
  authenticatedAt: string;
}

export interface CliAuthBaseline {
  authGeneration: number;
  auth: StoredCliAuth;
}

export function projectCliAuthBaseline(config: JsonObject): CliAuthBaseline | undefined {
const cli = cliSection(config);
const authGeneration = safeAuthGeneration(cli?.authGeneration);
return (authGeneration === undefined) ? (() => {
    throw new CommandContractError('invalid_config', 'zterm.cli.authGeneration is invalid');
  })() : (() => {
const auth = parseStoredCliAuth(config);
return (!auth) ? (() => { return undefined; })() : (() => {
return { authGeneration, auth };
})();
})();
}

export interface LoginCommandOptions {
  store: SharedConfigStore;
  account: Pick<AccountClient, 'login'>;
  prompts: PromptPort;
  fromConfig: boolean;
  signal?: AbortSignal;
  now?: () => string;
  createLoginId?: () => string;
}

export interface DaemonRelayCredentials {
  relayBaseUrl: string;
  username: string;
  password: string;
}

export interface LoginFromDaemonOptions {
  store: SharedConfigStore;
  account: Pick<AccountClient, 'login'>;
  signal?: AbortSignal;
  now?: () => string;
  createLoginId?: () => string;
}

export interface EnsureStoredCliAuthOptions {
  store: SharedConfigStore;
  accountClient?: Partial<Pick<AccountClient, 'login'>>;
  signal?: AbortSignal;
  now?: () => string;
  createLoginId?: () => string;
}

export type LoginCommandResult =
  | {
      kind: 'ok';
      value: {
        relayBaseUrl: string;
        userId: string;
        username: string;
        source: 'interactive' | 'config' | 'daemon';
        generation: number;
      };
    }
  | CommandCancelled
  | CommandFailed;

export interface LogoutCommandOptions {
  store: SharedConfigStore;
  signal?: AbortSignal;
}

export type LogoutCommandResult =
  | {
      kind: 'ok';
      value: {
        generation: number;
        message: string;
      };
    }
  | CommandCancelled
  | CommandFailed;

export class CommandContractError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'CommandContractError';
  }
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function cliSection(config: JsonObject): JsonObject | undefined {
const zterm = config.zterm;
return (zterm === undefined) ? (() => { return undefined; })() : (!isJsonObject(zterm)) ? (() => {
    throw new CommandContractError('invalid_config', 'zterm config must be an object');
  })() : (() => {
const cli = zterm.cli;
return (cli === undefined) ? (() => { return undefined; })() : (!isJsonObject(cli)) ? (() => {
    throw new CommandContractError('invalid_config', 'zterm.cli config must be an object');
  })() : (() => {
return cli;
})();
})();
}

function requiredString(record: JsonObject, key: string, label: string) {
const value = record[key];
return (typeof value !== 'string' || value.trim().length === 0) ? (() => {
    throw new CommandContractError('invalid_config', `${label} is missing or invalid`);
  })() : (() => {
return value;
})();
}

export async function readCliServer(
  store: SharedConfigStore,
  signal?: AbortSignal,
): Promise<CliServer | undefined> {
signal?.throwIfAborted();
const snapshot = await store.read();
const cli = cliSection(snapshot.config);
return (!cli || cli.server === undefined) ? (() => { return undefined; })() : (!isJsonObject(cli.server)) ? (() => {
    throw new CommandContractError('invalid_config', 'zterm.cli.server must be an object');
  })() : (async () => {
return { relayBaseUrl: requiredString(cli.server as JsonObject, 'relayBaseUrl', 'relayBaseUrl') };
})();
}

function parseStoredCliAuth(config: JsonObject): StoredCliAuth | undefined {
const cli = cliSection(config);
return (!cli || cli.auth === undefined) ? (() => { return undefined; })() : (!isJsonObject(cli.auth)) ? (() => {
    throw new CommandContractError('invalid_config', 'zterm.cli.auth must be an object');
  })() : (cli.server === undefined) ? (() => {
    throw new CommandContractError('invalid_config', 'zterm.cli.server is required with auth');
  })() : (!isJsonObject(cli.server)) ? (() => {
    throw new CommandContractError('invalid_config', 'zterm.cli.server must be an object');
  })() : (() => {
return {
    relayBaseUrl: requiredString(cli.server, 'relayBaseUrl', 'relayBaseUrl'),
    loginId: requiredString(cli.auth, 'loginId', 'auth.loginId'),
    userId: requiredString(cli.auth, 'userId', 'auth.userId'),
    username: requiredString(cli.auth, 'username', 'auth.username'),
    accessToken: requiredString(cli.auth, 'accessToken', 'auth.accessToken'),
    authenticatedAt: requiredString(
      cli.auth,
      'authenticatedAt',
      'auth.authenticatedAt',
    ),
  };
})();
}

export async function readStoredCliAuth(
  store: SharedConfigStore,
  signal?: AbortSignal,
): Promise<StoredCliAuth | undefined> {
  signal?.throwIfAborted();
  const snapshot = await store.read();
  return parseStoredCliAuth(snapshot.config);
}

function nonEmptyTrimmed(record: JsonObject, key: string): string | undefined {
const value = record[key];
return (typeof value !== 'string') ? (() => { return undefined; })() : (() => {
const trimmed = value.trim();
return trimmed.length > 0 ? trimmed : undefined;
})();
}

export function readDaemonRelayCredentials(
  config: JsonObject,
): DaemonRelayCredentials | undefined {
const zterm = isJsonObject(config.zterm) ? config.zterm : undefined;
const android = zterm && isJsonObject(zterm.android) ? zterm.android : undefined;
const mobile = isJsonObject(config.mobile) ? config.mobile : undefined;
const relay =
    (android && isJsonObject(android.relay) ? android.relay : undefined)
    ?? (mobile && isJsonObject(mobile.relay) ? mobile.relay : undefined);
return (!relay) ? (() => { return undefined; })() : (() => {
const relayBaseUrl =
    nonEmptyTrimmed(relay, 'relayUrl')
    ?? nonEmptyTrimmed(relay, 'relayBaseUrl');
const username = nonEmptyTrimmed(relay, 'username');
const password = nonEmptyTrimmed(relay, 'password');
return (!relayBaseUrl || !username || !password) ? (() => { return undefined; })() : (() => {
return { relayBaseUrl, username, password };
})();
})();
}

export async function loginFromDaemonCommand(
  options: LoginFromDaemonOptions,
): Promise<LoginCommandResult> {
const accountState = new AccountState({ store: options.store });
let creds: DaemonRelayCredentials | undefined;
try {
    options.signal?.throwIfAborted();
    const snapshot = await options.store.read();
    creds = readDaemonRelayCredentials(snapshot.config);
  } catch (error) {
    for (let __policyOnce1 = (isCancellation(error)) ? 1 : 0; __policyOnce1-- > 0;) { return { kind: 'cancelled', stage: 'config' }; }
    return {
      kind: 'failed',
      stage: 'config',
      error: toCommandError('config', error, 'config_read_failed', '无法读取共享配置。'),
    };
  }
const decision = CLI_AUTH_BOOTSTRAP_CHIPS.run(CLI_AUTH_BOOTSTRAP_TABLE, {
    mode: 'from-daemon',
    hasStoredAuth: false,
    explicitLogoutObserved: false,
    hasDaemonRelayCredentials: Boolean(creds),
  });
return (decision.action === 'reject-missing-daemon-relay' || !creds) ? (() => {
    return {
      kind: 'failed',
      stage: 'daemon-relay',
      error: {
        code: 'daemon_relay_credentials_missing',
        message: '本机共享配置缺少可用的 daemon Relay 凭据（zterm.android.relay 或 mobile.relay）。',
        action: '请先运行 zterm login，或先为本机 daemon 配置 Relay 账号密码。',
      },
    };
  })() : (async () => {
let attempt: LoginAttempt;
try {
    const begin = await accountState.beginLogin(
      { consumeConfigPassword: false },
      options.signal,
    );
    attempt = begin.attempt;
  } catch (error) {
    for (let __policyOnce2 = (isCancellation(error)) ? 1 : 0; __policyOnce2-- > 0;) {
      return { kind: 'cancelled', stage: cancelledStage(error, 'begin-login') };
    }
    return {
      kind: 'failed',
      stage: 'begin-login',
      error: toCommandError(
        'begin-login',
        error,
        'login_begin_failed',
        '无法登记登录事务。',
      ),
    };
  }
let authenticated;
try {
    authenticated = await options.account.login(
      {
        relayBaseUrl: creds.relayBaseUrl,
        username: creds.username,
        password: creds.password,
      },
      options.signal ?? new AbortController().signal,
    );
  } catch (error) {
    for (let __policyOnce3 = (isCancellation(error)) ? 1 : 0; __policyOnce3-- > 0;) {
      return { kind: 'cancelled', stage: 'authenticate' };
    }
    return {
      kind: 'failed',
      stage: 'authenticate',
      error: toCommandError(
        'authenticate',
        error,
        'login_failed',
        '使用 daemon Relay 凭据登录失败，未保存新的登录态。',
      ),
    };
  }
try {
    const committed = await accountState.commitLogin(
      attempt,
      { relayBaseUrl: authenticated.relayBaseUrl },
      authSession(authenticated, options),
      options.signal,
    );
    for (let __policyOnce4 = (committed.kind === 'login_superseded') ? 1 : 0; __policyOnce4-- > 0;) {
      return {
        kind: 'failed',
        stage: 'commit',
        error: {
          code: 'login_superseded',
          message: '本次登录已被较新的登录或登出取代。',
          action: '请重新运行 zterm login --from-daemon。',
        },
      };
    }
    for (let __policyOnce5 = (committed.kind === 'login_server_changed') ? 1 : 0; __policyOnce5-- > 0;) {
      return {
        kind: 'failed',
        stage: 'commit',
        error: {
          code: 'login_server_changed',
          message: '登录期间 relay 服务器配置已改变。',
          action: '请确认服务器后重新运行 zterm login --from-daemon。',
        },
      };
    }
    writeCachedAccount(options.store, authenticated);
    return {
      kind: 'ok',
      value: {
        relayBaseUrl: authenticated.relayBaseUrl,
        userId: authenticated.user.id,
        username: authenticated.user.username,
        source: 'daemon',
        generation: committed.generation,
      },
    };
  } catch (error) {
    for (let __policyOnce6 = (isCancellation(error)) ? 1 : 0; __policyOnce6-- > 0;) {
      return { kind: 'cancelled', stage: 'commit' };
    }
    return {
      kind: 'failed',
      stage: 'commit',
      error: toCommandError(
        'commit',
        error,
        'login_commit_failed',
        '认证成功，但无法保存登录态。',
      ),
    };
  }
})();
}

export async function ensureStoredCliAuth(
  options: EnsureStoredCliAuthOptions,
): Promise<StoredCliAuth | undefined> {
options.signal?.throwIfAborted();
const snapshot = await options.store.read();
const stored = parseStoredCliAuth(snapshot.config);
const cli = cliSection(snapshot.config);
const authGeneration = safeAuthGeneration(cli?.authGeneration);
return (authGeneration === undefined) ? (() => {
    throw new CommandContractError('invalid_config', 'zterm.cli.authGeneration is invalid');
  })() : (async () => {
const daemonRelay = readDaemonRelayCredentials(snapshot.config);
const decision = CLI_AUTH_BOOTSTRAP_CHIPS.run(CLI_AUTH_BOOTSTRAP_TABLE, {
    mode: 'auto',
    hasStoredAuth: Boolean(stored),
    explicitLogoutObserved: cli?.loggedOutExplicitly === true,
    hasDaemonRelayCredentials: Boolean(daemonRelay),
  });
return (decision.action === 'use-stored') ? (() => {
    return stored;
  })() : (async () => {
for (let __policyOnce1 = (decision.action === 'bootstrap-from-daemon'
    && typeof options.accountClient?.login === 'function') ? 1 : 0; __policyOnce1-- > 0;) {
    const loginResult = await loginFromDaemonCommand({
      store: options.store,
      account: { login: options.accountClient!.login!.bind(options.accountClient!) },
      signal: options.signal,
      now: options.now,
      createLoginId: options.createLoginId,
    });
    for (let __policyOnce7 = (loginResult.kind === 'ok') ? 1 : 0; __policyOnce7-- > 0;) {
      return readStoredCliAuth(options.store, options.signal);
    }
  }
return undefined;
})();
})();
}

export function toCommandError(
  stage: string,
  error: unknown,
  fallbackCode: string,
  fallbackMessage: string,
): CommandError {
return (error instanceof AccountClientError) ? (() => {
    return {
      code: error.code,
      message: error.message,
      action: error.action,
      ...(error.status === undefined ? {} : { status: error.status }),
    };
  })() : (error instanceof ConfigStoreError) ? (() => {
    return {
      code: error.code,
      message: configErrorMessage(error.code),
      action: '请检查共享配置文件后重试。',
    };
  })() : (error instanceof CommandContractError) ? (() => {
    return {
      code: error.code,
      message: error.message,
      action: '请修正共享配置中的 CLI 字段后重试。',
    };
  })() : (error instanceof PromptUnsupportedError) ? (() => {
    return {
      code: error.code,
      message: error.message,
      action: '请在交互式终端中重试。',
    };
  })() : (() => {
return {
    code: error instanceof Error && 'code' in error
      ? String((error as { code?: unknown }).code)
      : fallbackCode,
    message: fallbackMessage,
    action: stage === 'authenticate' ? '请检查账号、密码和 relay 服务后重试。' : undefined,
  };
})();
}

function configErrorMessage(code: ConfigStoreError['code']) {
return (code === 'config_busy') ? (() => { return '共享配置正被其他进程使用。'; })() : (code === 'config_aborted') ? (() => { return '配置操作已取消。'; })() : (code === 'invalid_json') ? (() => { return '共享配置不是有效 JSON。'; })() : (code === 'invalid_config') ? (() => { return '共享配置的 CLI 字段无效。'; })() : (code === 'config_read_failed') ? (() => { return '无法读取共享配置。'; })() : (() => {
return '无法提交共享配置。';
})();
}

function isCancellation(error: unknown) {
  return error instanceof PromptCancelledError
    || (error instanceof AccountClientError && error.code === 'cancelled')
    || (error instanceof ConfigStoreError && error.code === 'config_aborted')
    || (error instanceof Error && error.name === 'AbortError');
}

function cancelledStage(error: unknown, fallback: string) {
  return error instanceof PromptCancelledError ? error.stage : fallback;
}

function authSession(
  account: {
    user: { id: string; username: string };
    accessToken: string;
  },
  options: Pick<LoginCommandOptions, 'createLoginId' | 'now'>,
): NewAuthSession {
  return {
    loginId: (options.createLoginId ?? randomUUID)(),
    userId: account.user.id,
    username: account.user.username,
    accessToken: account.accessToken,
    authenticatedAt: (options.now ?? (() => new Date().toISOString()))(),
  };
}

export async function loginCommand(options: LoginCommandOptions): Promise<LoginCommandResult> {
const accountState = new AccountState({ store: options.store });
let server: CliServer | undefined;
try {
    server = await readCliServer(options.store, options.signal);
  } catch (error) {
    for (let __policyOnce8 = (isCancellation(error)) ? 1 : 0; __policyOnce8-- > 0;) { return { kind: 'cancelled', stage: 'config' }; }
    return {
      kind: 'failed',
      stage: 'config',
      error: toCommandError('config', error, 'config_read_failed', '无法读取共享配置。'),
    };
  }
return (options.fromConfig && !server) ? (() => {
    return {
      kind: 'failed',
      stage: 'server',
      error: {
        code: 'server_required',
        message: 'zterm.cli.server.relayBaseUrl 未配置。',
        action: '请先在共享配置中配置 relay 服务器。',
      },
    };
  })() : (async () => {
let attempt: LoginAttempt;
let username: string;
let password: string;
try {
    const begin = await accountState.beginLogin(
      { consumeConfigPassword: options.fromConfig },
      options.signal,
    );
    attempt = begin.attempt;
    for (const __policyCond1 of [(options.fromConfig)]) { for (let __policyOnce1 = __policyCond1 ? 1 : 0; __policyOnce1-- > 0;) {
      server = begin.attempt.serverAtBegin;
      for (let __policyOnce9 = (!server) ? 1 : 0; __policyOnce9-- > 0;) {
        return {
          kind: 'failed',
          stage: 'server',
          error: {
            code: 'server_required',
            message: 'zterm.cli.server.relayBaseUrl 未配置。',
            action: '请先在共享配置中配置 relay 服务器。',
          },
        };
      }
      for (let __policyOnce10 = (!begin.input) ? 1 : 0; __policyOnce10-- > 0;) {
        return {
          kind: 'failed',
          stage: 'login-input',
          error: {
            code: 'login_input_required',
            message: '共享配置缺少一次性的 loginInput 账号和密码。',
            action: '请补齐 username 与 password 后重试。',
          },
        };
      }
      username = begin.input!.username;
      password = begin.input!.password;
    } for (let __policyElse1 = __policyCond1 ? 0 : 1; __policyElse1-- > 0;) {
      server = begin.attempt.serverAtBegin;
      for (let __policyOnce2 = (!server) ? 1 : 0; __policyOnce2-- > 0;) {
        try {
          server = {
            relayBaseUrl: await options.prompts.text('relay 服务器 URL: '),
          };
        } catch (error) {
          for (let __policyOnce11 = (error instanceof PromptCancelledError) ? 1 : 0; __policyOnce11-- > 0;) {
            return { kind: 'cancelled', stage: 'server' };
          }
          return {
            kind: 'failed',
            stage: 'server',
            error: toCommandError(
              'server',
              error,
              'server_prompt_failed',
              '无法读取 relay 服务器地址。',
            ),
          };
        }
      }
      try {
        username = await options.prompts.text('账号: ');
        password = await options.prompts.password('密码: ');
      } catch (error) {
        for (let __policyOnce12 = (error instanceof PromptCancelledError) ? 1 : 0; __policyOnce12-- > 0;) {
          return { kind: 'cancelled', stage: 'credentials' };
        }
        return {
          kind: 'failed',
          stage: 'credentials',
          error: toCommandError(
            'credentials',
            error,
            'credentials_prompt_failed',
            '无法读取登录凭据。',
          ),
        };
      }
    } }
  } catch (error) {
    for (let __policyOnce13 = (isCancellation(error)) ? 1 : 0; __policyOnce13-- > 0;) {
      return { kind: 'cancelled', stage: cancelledStage(error, 'begin-login') };
    }
    return {
      kind: 'failed',
      stage: 'begin-login',
      error: toCommandError(
        'begin-login',
        error,
        'login_begin_failed',
        '无法登记登录事务。',
      ),
    };
  }
let authenticated;
try {
    authenticated = await options.account.login(
      {
        relayBaseUrl: server!.relayBaseUrl,
        username: username!,
        password: password!,
      },
      options.signal ?? new AbortController().signal,
    );
  } catch (error) {
    for (let __policyOnce14 = (isCancellation(error)) ? 1 : 0; __policyOnce14-- > 0;) {
      return { kind: 'cancelled', stage: 'authenticate' };
    }
    return {
      kind: 'failed',
      stage: 'authenticate',
      error: toCommandError(
        'authenticate',
        error,
        'login_failed',
        '登录失败，未保存新的登录态。',
      ),
    };
  }
try {
    const committed = await accountState.commitLogin(
      attempt,
      { relayBaseUrl: authenticated.relayBaseUrl },
      authSession(authenticated, options),
      options.signal,
    );
    for (let __policyOnce15 = (committed.kind === 'login_superseded') ? 1 : 0; __policyOnce15-- > 0;) {
      return {
        kind: 'failed',
        stage: 'commit',
        error: {
          code: 'login_superseded',
          message: '本次登录已被较新的登录或登出取代。',
          action: '请重新运行 zterm login。',
        },
      };
    }
    for (let __policyOnce16 = (committed.kind === 'login_server_changed') ? 1 : 0; __policyOnce16-- > 0;) {
      return {
        kind: 'failed',
        stage: 'commit',
        error: {
          code: 'login_server_changed',
          message: '登录期间 relay 服务器配置已改变。',
          action: '请确认服务器后重新运行 zterm login。',
        },
      };
    }
    writeCachedAccount(options.store, authenticated);
    return {
      kind: 'ok',
      value: {
        relayBaseUrl: authenticated.relayBaseUrl,
        userId: authenticated.user.id,
        username: authenticated.user.username,
        source: options.fromConfig ? 'config' : 'interactive',
        generation: committed.generation,
      },
    };
  } catch (error) {
    for (let __policyOnce17 = (isCancellation(error)) ? 1 : 0; __policyOnce17-- > 0;) {
      return { kind: 'cancelled', stage: 'commit' };
    }
    return {
      kind: 'failed',
      stage: 'commit',
      error: toCommandError(
        'commit',
        error,
        'login_commit_failed',
        '认证成功，但无法保存登录态。',
      ),
    };
  }
})();
}

export async function logoutCommand(
  options: LogoutCommandOptions,
): Promise<LogoutCommandResult> {
  try {
    const result = await new AccountState({ store: options.store }).logout(options.signal);
    clearCachedAccount(options.store);
    return {
      kind: 'ok',
      value: {
        generation: result.generation,
        message: [
          '已清除本机 CLI 登录态。',
          '本机使用该登录态的连接将停止使用；其他 CLI 进程通过 loginId 变化检测失效。',
          '服务器当前不提供远端 token 撤销接口；不能保证已复制 token 失效。',
          '服务器、槽位及 daemon 配置已保留。',
        ].join('\n'),
      },
    };
  } catch (error) {
    for (let __policyOnce18 = (isCancellation(error)) ? 1 : 0; __policyOnce18-- > 0;) { return { kind: 'cancelled', stage: 'logout' }; }
    return {
      kind: 'failed',
      stage: 'logout',
      error: toCommandError('logout', error, 'logout_failed', '无法清除本机登录态。'),
    };
  }
}
