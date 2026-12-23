// @policy-table
import type { Readable, Writable } from 'node:stream';
import { AccountClientError, type AccountClient, type AuthenticatedAccount } from '../account-client.js';
import type { createApplicationConnection } from '../application-connection.js';
import type { SessionConnection } from '../connection.js';
import {
  loginFromDaemonCommand,
  readDaemonRelayCredentials,
  readStoredCliAuth,
  toCommandError,
  type CommandError,
  type StoredCliAuth,
} from './auth.js';
import type {
  getDaemonConfig,
  getDaemonStatus,
  installDaemon,
} from '../daemon-management.js';
import type { PromptPort } from '../prompts.js';
import type { runExecSession } from '../exec-session.js';
import type { upgradeCli } from '../release.js';
import type { runTerminalSession } from '../terminal-session.js';
import {
  isOfflineFallbackError,
  readCachedAccount,
  writeCachedAccount,
} from '../directory-cache.js';
import type { TerminalSessionCatalog } from '../../../shared/src/connection/protocol.js';
import type { SharedConfigStore } from '../../../shared/src/node/shared-config.js';

export type MainAccountClient =
  & Pick<AccountClient, 'login' | 'me' | 'directory'>
  & Partial<Pick<AccountClient, 'readSlotConfig' | 'replaceSlotConfig' | 'replaceSlot'>>;

type CloudSlotAccountClient = Pick<
  AccountClient,
  'readSlotConfig' | 'replaceSlotConfig' | 'replaceSlot'
>;

export interface MainOptions {
  store?: SharedConfigStore;
  accountClient?: MainAccountClient;
  prompts?: PromptPort;
  stdin?: Readable;
  stdout?: Writable;
  stderr?: Writable;
  signal?: AbortSignal;
  connectionFactory?: typeof createApplicationConnection;
  upgrade?: typeof upgradeCli;
  daemonInstall?: typeof installDaemon;
  daemonStatus?: typeof getDaemonStatus;
  daemonConfig?: typeof getDaemonConfig;
  runTerminal?: typeof runTerminalSession;
  runExec?: typeof runExecSession;
}

export interface MainContext {
  store: SharedConfigStore;
  accountClient: MainAccountClient;
  prompts: PromptPort;
  stdin: Readable;
  stdout: Writable;
  stderr: Writable;
  signal: AbortSignal;
  connectionFactory: typeof createApplicationConnection;
  upgrade: typeof upgradeCli;
  daemonInstall: typeof installDaemon;
  daemonStatus: typeof getDaemonStatus;
  daemonConfig: typeof getDaemonConfig;
  runTerminal: typeof runTerminalSession;
  runExec: typeof runExecSession;
}

export interface UsageError {
  usageMessage: string;
}


export class MainCommandError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly action?: string,
  ) {
    super(message);
    this.name = 'MainCommandError';
  }
}

export function write(stream: Writable, text: string) {
  stream.write(text);
}

export function writeLine(stream: Writable, text: string) {
  write(stream, text.endsWith('\n') ? text : `${text}\n`);
}

export function usageFailure(message: string): UsageError {
  return { usageMessage: message };
}

export function isUsageError(value: unknown): value is UsageError {
  return Boolean(
    value
    && typeof value === 'object'
    && 'usageMessage' in value
    && typeof (value as UsageError).usageMessage === 'string',
  );
}

export function parseSlot(value: string | undefined): number | undefined {
return (!value || !/^\d+$/.test(value)) ? (() => { return undefined; })() : (() => {
const parsed = Number(value);
return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
})();
}

export function optionValue(args: string[], name: string): string | undefined | UsageError {
const index = args.indexOf(name);
return (index === -1) ? (() => { return undefined; })() : (args.indexOf(name, index + 1) !== -1) ? (() => {
    return usageFailure(`${name} 需要一个值，且不能重复。`);
  })() : (() => {
const value = args[index + 1];
return value && !value.startsWith('--')
    ? value
    : usageFailure(`${name} 需要一个值。`);
})();
}

export function printCommandFailure(
  result: {
    stage: string;
    error: CommandError;
  },
  stderr: Writable,
) {
  writeLine(stderr, result.error.message);
  ((result.error.action) ? (() => {
    writeLine(stderr, result.error.action);
  })() : undefined);
}

export function cleanupFailure(errors: readonly CommandError[] | undefined, stderr: Writable) {
  for (const error of errors ?? []) {
    writeLine(stderr, error.message);
    ((error.action) ? (() => { writeLine(stderr, error.action); })() : undefined);
  }
}

const COMMAND_KIND_EXIT_CODE_TABLE: Readonly<Record<string, number>> = {
  ok: 0,
  cancelled: 130,
};

export function commandExitCode(result: { kind: string; error?: CommandError }): number {
  return COMMAND_KIND_EXIT_CODE_TABLE[result.kind] ?? (result.error?.code === 'invalid_slot' ? 2 : 1);
}

export function mapUnknownError(error: unknown, fallback = '命令执行失败。') {
return (error instanceof MainCommandError) ? (() => {
    return {
      code: error.code,
      message: error.message,
      action: error.action,
    };
  })() : (() => {
return toCommandError('main', error, 'command_failed', fallback);
})();
}

export function printMappedError(error: unknown, stderr: Writable, fallback?: string) {
  const mapped = mapUnknownError(error, fallback);
  writeLine(stderr, mapped.message);
  ((mapped.action) ? (() => { writeLine(stderr, mapped.action); })() : undefined);
}

export function authSession(auth: StoredCliAuth) {
  return {
    relayBaseUrl: auth.relayBaseUrl,
    accessToken: auth.accessToken,
  };
}

export interface RefreshAccountOptions {
  store?: SharedConfigStore | Pick<SharedConfigStore, 'path'>;
  forceRefresh?: boolean;
  now?: number;
}

function isWritableConfigStore(
  store: RefreshAccountOptions['store'],
): store is SharedConfigStore {
  return Boolean(
    store
    && typeof (store as SharedConfigStore).read === 'function'
    && typeof (store as SharedConfigStore).update === 'function',
  );
}

export function isAuthInvalidError(error: unknown): boolean {
  return (
    error instanceof AccountClientError
    && (error.status === 401 || error.code === 'auth_invalid')
  );
}

export async function tryReauthenticateFromDaemon(
  store: RefreshAccountOptions['store'],
  accountClient: Partial<Pick<AccountClient, 'login'>>,
  signal: AbortSignal,
): Promise<StoredCliAuth | undefined> {
return (!isWritableConfigStore(store) || typeof accountClient.login !== 'function') ? (() => {
    return undefined;
  })() : (async () => {
const snapshot = await store.read().catch(() => undefined);
return (!snapshot || !readDaemonRelayCredentials(snapshot.config)) ? (() => {
    return undefined;
  })() : (async () => {
const reauth = await loginFromDaemonCommand({
    store,
    account: { login: accountClient.login!.bind(accountClient) },
    signal,
  });
return (reauth.kind !== 'ok') ? (() => {
    return undefined;
  })() : (async () => {
return readStoredCliAuth(store, signal);
})();
})();
})();
}

async function fetchFreshAccount(
  auth: StoredCliAuth,
  accountClient: Pick<AccountClient, 'me' | 'directory'>,
  signal: AbortSignal,
): Promise<AuthenticatedAccount> {
const session = authSession(auth);
const account = await accountClient.me(session, signal);
return (account.relayBaseUrl !== auth.relayBaseUrl
    || account.user.id !== auth.userId) ? (() => {
    throw new MainCommandError(
      'auth_account_changed',
      '当前登录账号与本机记录不一致。',
      '请重新运行 zterm login。',
    );
  })() : (async () => {
const directory = await accountClient.directory(session, signal);
return (directory.user.id !== auth.userId) ? (() => {
    throw new MainCommandError(
      'auth_account_changed',
      '服务器目录不属于当前登录账号。',
      '请重新运行 zterm login。',
    );
  })() : (async () => {
return { ...account, directory };
})();
})();
}

export async function refreshAuthenticatedAccount(
  auth: StoredCliAuth,
  accountClient: Pick<AccountClient, 'me' | 'directory'> & Partial<Pick<AccountClient, 'login'>>,
  signal: AbortSignal,
  options: RefreshAccountOptions = {},
): Promise<AuthenticatedAccount> {
const cached = options.store
    ? readCachedAccount(options.store, auth, options.now)
    : null;
return (cached?.fresh && !options.forceRefresh) ? (() => {
    return cached!.account;
  })() : (async () => {
try {
    const freshAccount = await fetchFreshAccount(auth, accountClient, signal);
    ((options.store) ? (() => {
      writeCachedAccount(options.store, freshAccount, options.now);
    })() : undefined);
    return freshAccount;
  } catch (error) {
    for (let __policyOnce1 = (isAuthInvalidError(error)) ? 1 : 0; __policyOnce1-- > 0;) {
      const nextAuth = await tryReauthenticateFromDaemon(options.store, accountClient, signal);
      for (let __policyOnce5 = (nextAuth) ? 1 : 0; __policyOnce5-- > 0;) {
        const freshAccount = await fetchFreshAccount(nextAuth!, accountClient, signal);
        writeCachedAccount(options.store!, freshAccount, options.now);
        return freshAccount;
      }
    }
    for (let __policyOnce6 = (cached && isOfflineFallbackError(error)) ? 1 : 0; __policyOnce6-- > 0;) {
      return cached!.account;
    }
    throw error;
  }
})();
}

export function sessionCatalog(
  sessions: Awaited<ReturnType<SessionConnection['listSessions']>>,
): TerminalSessionCatalog {
  return {
    sessionNames: sessions.sessions,
    sessionCatalog: sessions.sessionCatalog ?? [],
  };
}

export function hasHelp(args: readonly string[]): boolean {
  return args.length === 1 && args[0] === '--help';
}

export function usage(stderr: Writable, detail: string): number {
  writeLine(stderr, `用法错误：${detail}`);
  writeLine(stderr, '运行 zterm --help 查看完整命令。');
  return 2;
}

export interface CliSubcommandRow<TCtx = MainContext> {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly helpText?: string;
  readonly run: (args: string[], context: TCtx) => number | Promise<number>;
}

export async function evaluateCliSubcommandTable<TCtx>(
  table: readonly CliSubcommandRow<TCtx>[],
  args: readonly string[],
  context: TCtx,
  options: {
    readonly helpFlags?: readonly string[];
    readonly onHelp?: () => number | Promise<number>;
    readonly onMissing?: () => number | Promise<number>;
    readonly onUnknown: (subcommand: string) => number | Promise<number>;
    readonly writeSubcommandHelp?: (helpText: string, context: TCtx) => number | Promise<number>;
  },
): Promise<number> {
const [subcommand, ...rest] = args;
return (subcommand === undefined) ? (() => {
return (options.onMissing) ? (() => { return options.onMissing(); })() : (options.onHelp) ? (() => { return options.onHelp(); })() : (() => {
return options.onUnknown('');
})();
})() : (() => {
const helpFlags = options.helpFlags ?? ['--help', '-h'];
return (options.onHelp && helpFlags.includes(subcommand)) ? (() => {
    return options.onHelp();
  })() : (() => {
const row = table.find((candidate) => candidate.name === subcommand || candidate.aliases?.includes(subcommand));
return (!row) ? (() => {
    return options.onUnknown(subcommand);
  })() : (row.helpText && hasHelp(rest) && options.writeSubcommandHelp) ? (() => {
    return options.writeSubcommandHelp(row.helpText, context);
  })() : (() => {
return row.run(rest, context);
})();
})();
})();
}
