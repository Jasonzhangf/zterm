#!/usr/bin/env tsx

type Command = 'snapshot' | 'logs' | 'enable' | 'disable';

interface CliOptions {
  command: Command;
  host: string;
  port: number;
  token: string;
  sessionId?: string;
  tmuxSessionName?: string;
  scope?: string;
  limit?: number;
  reason?: string;
  pretty: boolean;
}

const VALID_COMMANDS = new Set<Command>(['snapshot', 'logs', 'enable', 'disable']);

function fail(message: string): never {
  throw new Error(message);
}

function readFlag(args: string[], name: string) {
  const index = args.findIndex((item) => item === `--${name}`);
  return index < 0 ? undefined : args[index + 1];
}

function parsePositiveInt(value: string | undefined, fallback: number, flagName: string) {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) fail(`invalid --${flagName}: ${value}`);
  return parsed;
}

function parseCommand(value: string | undefined): Command {
  if (value && VALID_COMMANDS.has(value as Command)) return value as Command;
  fail('usage: tsx scripts/runtime-debug-remote.ts <snapshot|logs|enable|disable> --host <host> [--port 3333] [--token <token>]');
}

function parseCli(argv: string[]): CliOptions {
  const command = parseCommand(argv[0]);
  const host = readFlag(argv, 'host')?.trim() || '';
  if (!host) fail('missing --host');
  return {
    command,
    host,
    port: parsePositiveInt(readFlag(argv, 'port'), 3333, 'port'),
    token: readFlag(argv, 'token')?.trim() || '',
    sessionId: readFlag(argv, 'sessionId')?.trim() || undefined,
    tmuxSessionName: readFlag(argv, 'tmuxSessionName')?.trim() || undefined,
    scope: readFlag(argv, 'scope')?.trim() || undefined,
    limit: parsePositiveInt(readFlag(argv, 'limit'), 200, 'limit'),
    reason: readFlag(argv, 'reason')?.trim() || 'runtime-debug-remote',
    pretty: !argv.includes('--no-pretty'),
  };
}

function buildAuthenticatedUrl(baseUrl: string, pathname: string, token: string) {
  const url = new URL(pathname, baseUrl);
  if (token) url.searchParams.set('token', token);
  return url;
}

async function fetchJson(url: URL, init?: RequestInit) {
  const response = await fetch(url, init);
  const text = await response.text();
  if (!response.ok) fail(`request failed (${response.status}): ${text}`);
  try {
    return JSON.parse(text);
  } catch (error) {
    fail(`invalid json response: ${error instanceof Error ? error.message : String(error)}\n${text}`);
  }
}

const RUNTIME_DEBUG_COMMAND_REQUEST_TABLE: Record<
  Command,
  (baseUrl: string, options: CliOptions) => { url: URL; init?: RequestInit }
> = {
  snapshot: (baseUrl, options) => ({
    url: buildAuthenticatedUrl(baseUrl, '/debug/runtime', options.token),
  }),
  logs: (baseUrl, options) => {
    const url = buildAuthenticatedUrl(baseUrl, '/debug/runtime/logs', options.token);
    url.searchParams.set('limit', String(options.limit || 200));
    for (const [key, val] of [
      ['sessionId', options.sessionId],
      ['tmuxSessionName', options.tmuxSessionName],
      ['scope', options.scope],
    ] as const) {
      if (val) url.searchParams.set(key, val);
    }
    return { url };
  },
  enable: (baseUrl, options) => ({
    url: buildAuthenticatedUrl(baseUrl, '/debug/runtime/control', options.token),
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        reason: options.reason || 'runtime-debug-remote',
        sessionId: options.sessionId,
      }),
    },
  }),
  disable: (baseUrl, options) => ({
    url: buildAuthenticatedUrl(baseUrl, '/debug/runtime/control', options.token),
    init: {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: false,
        reason: options.reason || 'runtime-debug-remote',
        sessionId: options.sessionId,
      }),
    },
  }),
};

async function main() {
  const options = parseCli(process.argv.slice(2));
  const baseUrl = `http://${options.host}:${options.port}`;
  const { url, init } = RUNTIME_DEBUG_COMMAND_REQUEST_TABLE[options.command](baseUrl, options);
  const payload = await fetchJson(url, init);
  process.stdout.write(options.pretty ? `${JSON.stringify(payload, null, 2)}\n` : `${JSON.stringify(payload)}\n`);
}

main().catch((error) => {
  process.stderr.write(`[runtime-debug-remote] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
