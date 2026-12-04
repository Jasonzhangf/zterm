import { execFile, execFileSync } from 'node:child_process';
import { WasmBridge } from '@jsonstudio/wtermmod-core';
import { resolveRexExecutable } from './terminal-backend-selection';
import { normalizeCapturedLineBlock, trimCanonicalBufferWindow } from './canonical-buffer';
import { canonicalizeCapturedMirrorLines } from './mirror-line-canonicalizer';
import type {
  ResolvedTerminalSession,
  RexTerminalSessionTarget,
  TerminalSessionIdentity,
  TerminalSourceAdapter,
  TerminalSourceMirrorSnapshot,
  TerminalSourceSession,
} from './terminal-source-adapter';
import {
  buildRexSessionStableId,
  parseTerminalSessionStableId,
} from './terminal-source-adapter';

export interface RexCommandRunner {
  run: (args: string[]) => string;
}

export interface RexBackendRuntimeOptions {
  executable?: string;
  runner?: RexCommandRunner;
  maxMirrorLines?: number;
  defaultCols?: number;
  defaultRows?: number;
}

interface RexSessionRow {
  session_id: string;
  label: string;
}

interface RexBlockRow {
  block_id: string;
  label: string;
  creator_name?: string;
  flavor?: string;
  host_id?: string;
  placement?: string;
  window_id?: string | null;
}

interface RexWindowView {
  window_id: string;
  label?: string;
  layers?: Array<{ blocks?: RexBlockRow[] | null }> | null;
}

interface RexSessionView {
  session_id?: string | null;
  label?: string;
  windows?: RexWindowView[] | null;
}

interface RexTarget extends RexTerminalSessionTarget {
  sessionLabel: string;
  blockLabel: string;
  instanceId: string;
}

interface RexMetadata {
  cols: number;
  rows: number;
  cwd: string;
  cwdCheckedAt?: number;
}

interface RexFormatResult {
  content?: string;
  id?: unknown;
  total?: unknown;
}

interface RexBlobReadResult {
  id?: unknown;
  data?: unknown;
  total?: unknown;
  eof?: unknown;
}

const REX_API_REVISION = 24;

function createDefaultRunner(executable: string): RexCommandRunner {
  return {
    run(args) {
      return execFileSync(executable, args, {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        maxBuffer: 16 * 1024 * 1024,
        timeout: 15_000,
      });
    },
  };
}

function parseJson<T>(raw: string, label: string): T {
  try {
    return JSON.parse(raw) as T;
  } catch (error) {
    throw new Error(`Rex ${label} returned invalid JSON: ${
      error instanceof Error ? error.message : String(error)
    }`);
  }
}

function nonEmptyString(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`Rex ${label} must be a non-empty string`);
  }
  return value;
}

function positiveSize(value: unknown, label: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw new Error(`Rex ${label} must be a positive integer`);
  }
  return value;
}

function nonNegativeInteger(value: unknown, label: string) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Rex ${label} must be a non-negative integer`);
  }
  return value;
}

function slug(value: string) {
  return value.trim().replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '');
}

function sessionNameForTarget(sessionLabel: string, windowLabel: string, blockLabel: string, blockId: string) {
  const label = [sessionLabel, windowLabel, blockLabel]
    .map(slug)
    .filter(Boolean)
    .join('-') || 'block';
  const blockSuffix = blockId.replace(/^block:/u, '');
  return `rex-${label}-${blockSuffix}`;
}

function isTerminalBlock(block: RexBlockRow) {
  return Boolean(block.block_id)
    && (block.creator_name === 'com.superlogical.terminal'
      || (block.flavor || '').startsWith('com.superlogical.terminal.'));
}

export function createRexBackendRuntime(options: RexBackendRuntimeOptions = {}): TerminalSourceAdapter {
  const executable = options.executable ?? resolveRexExecutable();
  const runner = options.runner || createDefaultRunner(executable);
  const maxMirrorLines = Math.max(1, Math.floor(options.maxMirrorLines || 1000));
  const defaultCols = Math.max(1, Math.floor(options.defaultCols || 80));
  const defaultRows = Math.max(1, Math.floor(options.defaultRows || 24));
  const revisions = new Map<string, number>();
  const metadata = new Map<string, RexMetadata>();
  const bindings = new Map<string, RexTerminalSessionTarget>();
  let cachedTargets: { targets: RexTarget[]; at: number } | null = null;
  const sessionViewCache = new Map<string, { view: RexSessionView; at: number }>();
  let cwdWarmPromise: Promise<void> | null = null;

  function api<T>(method: string, args: Record<string, unknown> = {}): T {
    return parseJson<T>(runner.run([
      '--autostart=false',
      'api',
      'call',
      method,
      JSON.stringify(args),
    ]), method);
  }

  function apiAsync<T>(method: string, args: Record<string, unknown> = {}): Promise<T> {
    if (options.runner) {
      return Promise.resolve(api<T>(method, args));
    }
    return new Promise<T>((resolvePromise, rejectPromise) => {
      execFile(
        executable,
        [
          '--autostart=false',
          'api',
          'call',
          method,
          JSON.stringify(args),
        ],
        {
          encoding: 'utf8',
          maxBuffer: 16 * 1024 * 1024,
          timeout: 15_000,
        },
        (error, stdout, stderr) => {
          if (error) {
            const detail = stderr?.trim() || error.message;
            rejectPromise(new Error(`Rex ${method} failed: ${detail}`));
            return;
          }
          try {
            resolvePromise(parseJson<T>(stdout, method));
          } catch (parseError) {
            rejectPromise(parseError);
          }
        },
      );
    });
  }

  function readWhoami() {
    const whoami = parseJson<{ instance_id?: unknown; api_revision?: unknown }>(
      runner.run(['whoami', '--json', '--autostart=false']),
      'whoami',
    );
    if (whoami.api_revision !== REX_API_REVISION) {
      throw new Error(`Rex backend supports API revision ${REX_API_REVISION}, received ${
        typeof whoami.api_revision === 'number' ? whoami.api_revision : 'unknown'
      }`);
    }
    return {
      instanceId: nonEmptyString(whoami.instance_id, 'instance_id'),
      apiRevision: whoami.api_revision,
    };
  }

  function blockCall<T>(
    target: Pick<RexTerminalSessionTarget, 'sessionId' | 'blockId'>,
    method: string,
    args: Record<string, unknown> = {},
  ): T {
    return api<T>('block.method', {
      session_id: target.sessionId,
      block_id: target.blockId,
      method,
      args,
    });
  }

  function blockCallAsync<T>(
    target: Pick<RexTerminalSessionTarget, 'sessionId' | 'blockId'>,
    method: string,
    args: Record<string, unknown> = {},
  ): Promise<T> {
    return apiAsync<T>('block.method', {
      session_id: target.sessionId,
      block_id: target.blockId,
      method,
      args,
    });
  }

  function discoverTargets(options?: { force?: boolean }) {
    const now = Date.now();
    if (!options?.force && cachedTargets && now - cachedTargets.at < 5_000) {
      return cachedTargets.targets;
    }
    const { instanceId } = readWhoami();
    const listedSessions = api<{ sessions?: RexSessionRow[] | null }>('session.list').sessions || [];
    const targets: RexTarget[] = [];
    for (const session of listedSessions) {
      if (!session.session_id) continue;
      const cachedView = sessionViewCache.get(session.session_id);
      const view = cachedView && now - cachedView.at < 30_000
        ? cachedView.view
        : api<RexSessionView>('session.view', { session_id: session.session_id });
      if (!cachedView || now - cachedView.at >= 30_000) {
        sessionViewCache.set(session.session_id, { view, at: now });
      }
      const placed = new Map<string, { windowId: string; windowLabel: string }>();
      for (const window of view.windows || []) {
        if (!window.window_id) continue;
        for (const layer of window.layers || []) {
          for (const block of layer.blocks || []) {
            if (block.block_id) {
              placed.set(block.block_id, {
                windowId: window.window_id,
                windowLabel: window.label || window.window_id,
              });
            }
          }
        }
      }
      const listedBlocks = api<{ blocks?: RexBlockRow[] | null }>(
        'session.list_blocks',
        { session_id: session.session_id },
      ).blocks || [];
      for (const block of listedBlocks) {
        if (!block.block_id || !isTerminalBlock(block)) continue;
        const placement = placed.get(block.block_id);
        const windowId = placement?.windowId || block.window_id || 'detached';
        const sessionLabel = view.label || session.label || session.session_id;
        const blockLabel = block.label || block.block_id;
        const stableId = buildRexSessionStableId({
          instanceId,
          sessionId: session.session_id,
          blockId: block.block_id,
        });
        targets.push({
          backend: 'rex',
          instanceId,
          sessionId: session.session_id,
          blockId: block.block_id,
          sessionName: sessionNameForTarget(
            sessionLabel,
            placement?.windowLabel || windowId,
            blockLabel,
            block.block_id,
          ),
          stableId,
          sessionLabel,
          blockLabel,
        });
      }
    }
    cachedTargets = { targets, at: Date.now() };
    return targets;
  }

  function resolve(sessionName: string, options?: { force?: boolean }) {
    const normalized = sessionName.trim();
    const bound = bindings.get(normalized);
    if (bound) {
      let current = discoverTargets(options).find((candidate) => candidate.stableId === bound.stableId);
      if (!current && !options?.force) {
        current = discoverTargets({ force: true }).find((candidate) => candidate.stableId === bound.stableId);
      }
      if (current) return current;
      throw new Error(`Rex block identity is no longer present: ${normalized}`);
    }
    let target = discoverTargets(options).find((candidate) => candidate.sessionName === normalized);
    if (!target && !options?.force) {
      target = discoverTargets({ force: true }).find((candidate) => candidate.sessionName === normalized);
    }
    if (!target) throw new Error(`Rex block not found: ${normalized}`);
    return target;
  }

  async function readSnapshot(sessionName: string): Promise<TerminalSourceMirrorSnapshot> {
    const target = resolve(sessionName);
    const [size, formatted] = await Promise.all([
      blockCallAsync<{ columns?: unknown; rows?: unknown }>(target, 'size'),
      blockCallAsync<RexFormatResult>(target, 'format', {
        format: 'vt',
        trim: false,
        unwrap: false,
        extra_cursor: true,
        extra_keyboard: true,
        extra_modes: true,
        max_bytes: 960 * 1024,
      }),
    ]);
    const cols = positiveSize(size.columns, 'size.columns');
    const rows = positiveSize(size.rows, 'size.rows');
    let formattedContent = typeof formatted.content === 'string' ? formatted.content : '';
    if (formatted.id !== undefined) {
      const blobId = nonNegativeInteger(formatted.id, 'format.id');
      const expectedTotal = formatted.total === undefined
        ? null
        : nonNegativeInteger(formatted.total, 'format.total');
      let offset = Buffer.byteLength(formattedContent, 'utf8');
      for (;;) {
        const chunk = await blockCallAsync<RexBlobReadResult>(target, 'blob_read', {
          id: blobId,
          offset,
          max_bytes: 960 * 1024,
        });
        if (nonNegativeInteger(chunk.id, 'blob_read.id') !== blobId) {
          throw new Error('Rex blob_read returned a different blob identity');
        }
        if (typeof chunk.data !== 'string') {
          throw new Error('Rex blob_read.data must be a string');
        }
        const total = nonNegativeInteger(chunk.total, 'blob_read.total');
        if (expectedTotal !== null && total !== expectedTotal) {
          throw new Error('Rex blob_read returned a different total size');
        }
        if (typeof chunk.eof !== 'boolean') {
          throw new Error('Rex blob_read.eof must be a boolean');
        }
        formattedContent += chunk.data;
        offset += Buffer.byteLength(chunk.data, 'utf8');
        if (chunk.eof) break;
        if (!chunk.data || offset >= total) {
          throw new Error('Rex blob_read did not make progress toward EOF');
        }
      }
      if (expectedTotal !== null && offset !== expectedTotal) {
        throw new Error('Rex blob_read ended before the declared total size');
      }
    }
    const rawLines = normalizeCapturedLineBlock(formattedContent);
    const parser = await WasmBridge.load();
    const canonicalLines = await canonicalizeCapturedMirrorLines(rawLines, cols, parser);
    parser.init(cols, rows);
    parser.writeString(formattedContent);
    const parsedCursor = parser.getCursor();
    const trimmed = trimCanonicalBufferWindow(0, canonicalLines, maxMirrorLines);
    const revision = (revisions.get(target.sessionName) || 0) + 1;
    revisions.set(target.sessionName, revision);
    const previous = metadata.get(target.blockId);
    metadata.set(target.blockId, {
      cols,
      rows,
      cwd: previous?.cwd || '',
    });
    const availableEndIndex = trimmed.startIndex + trimmed.lines.length;
    const visibleTopIndex = Math.max(trimmed.startIndex, availableEndIndex - rows);
    return {
      revision,
      bufferStartIndex: trimmed.startIndex,
      bufferLines: trimmed.lines,
      cols,
      rows,
      cursorKeysApp: parser.cursorKeysApp(),
      cursor: availableEndIndex === trimmed.startIndex
        ? null
        : {
            rowIndex: Math.max(0, canonicalLines.length - rows) + parsedCursor.row,
            col: parsedCursor.col,
            visible: parsedCursor.visible,
          },
      lastScrollbackCount: Math.max(0, trimmed.lines.length - rows),
      availableStartIndex: trimmed.startIndex,
      availableEndIndex,
      totalAvailableLines: availableEndIndex,
      visibleTopIndex,
      capturedLineCount: rawLines.length,
      canonicalLineCount: canonicalLines.length,
      source: 'rex',
    };
  }

  function warmBlockCwdsAsync(targets: RexTarget[]): Promise<void> {
    if (options.runner) return Promise.resolve();
    if (cwdWarmPromise) return cwdWarmPromise;
    const now = Date.now();
    const stale = targets.filter((target) => {
      const cached = metadata.get(target.blockId);
      return !cached || !cached.cwd || now - (cached.cwdCheckedAt || 0) > 60_000;
    });
    if (stale.length === 0) return Promise.resolve();
    const concurrency = 8;
    let cursor = 0;
    const runNext = (): Promise<void> => {
      const target = stale[cursor++];
      if (!target) return Promise.resolve();
      return new Promise<void>((resolveDone) => {
        execFile(
          executable,
          [
            '--autostart=false',
            'api',
            'call',
            'block.method',
            JSON.stringify({
              session_id: target.sessionId,
              block_id: target.blockId,
              method: 'pwd',
              args: {},
            }),
          ],
          { encoding: 'utf8', timeout: 5_000, maxBuffer: 1024 * 1024 },
          (error, stdout) => {
            const prev = metadata.get(target.blockId);
            let cwd = prev?.cwd || '';
            if (!error && stdout) {
              try {
                const parsed = JSON.parse(stdout) as { pwd?: unknown };
                if (typeof parsed.pwd === 'string' && parsed.pwd.trim()) {
                  cwd = parsed.pwd.trim();
                }
              } catch {
                // Ignore malformed pwd response.
              }
            }
            metadata.set(target.blockId, {
              cols: prev?.cols || defaultCols,
              rows: prev?.rows || defaultRows,
              cwd,
              cwdCheckedAt: Date.now(),
            });
            resolveDone();
          },
        );
      }).then(runNext);
    };
    cwdWarmPromise = Promise.all(
      Array.from({ length: Math.min(concurrency, stale.length) }, () => runNext()),
    ).then(() => undefined).finally(() => {
      cwdWarmPromise = null;
    });
    return cwdWarmPromise;
  }

  async function warmMetadata(): Promise<void> {
    await warmBlockCwdsAsync(discoverTargets());
  }

  function listSessions(): TerminalSourceSession[] {
    return discoverTargets({ force: true }).map((target) => {
      const cached = metadata.get(target.blockId);
      return {
        sessionName: target.sessionName,
        paneId: target.blockId,
        stableId: target.stableId,
        workspace: target.sessionLabel,
        title: target.blockLabel,
        cwd: cached?.cwd || '',
        cols: cached?.cols || defaultCols,
        rows: cached?.rows || defaultRows,
      };
    });
  }

  function createSession(input?: { sessionName?: string; cwd?: string; command?: string[] }) {
    const label = slug(input?.sessionName || '') || 'zterm-rex';
    const args = ['--autostart=false', 'session', 'new', label, '--json'];
    if (input?.cwd) args.push('-c', input.cwd);
    if (input?.command?.length) args.push('--', ...input.command);
    const created = parseJson<{ session_id?: unknown }>(runner.run(args), 'session new');
    const sessionId = nonEmptyString(created.session_id, 'session_id');
    cachedTargets = null;
    const target = discoverTargets({ force: true }).find((candidate) => candidate.sessionId === sessionId);
    if (!target) throw new Error(`Rex created session ${sessionId} has no terminal block`);
    const session = listSessions().find((candidate) => candidate.sessionName === target.sessionName);
    if (!session) throw new Error(`Rex created session ${sessionId} is not listed`);
    return session;
  }

  function writeInput(sessionName: string, input: Buffer | string) {
    const target = resolve(sessionName);
    const data = Buffer.isBuffer(input) ? input.toString('utf8') : input;
    const result = blockCall<{ bytes_written?: unknown }>(target, 'write', { data });
    const expectedBytes = Buffer.byteLength(data, 'utf8');
    if (result.bytes_written !== expectedBytes) {
      throw new Error(`Rex input acknowledgement mismatch: expected ${expectedBytes}, received ${
        typeof result.bytes_written === 'number' ? result.bytes_written : 'unknown'
      }`);
    }
  }

  function resizeSession(sessionName: string, geometry: { cols: number; rows: number }) {
    const target = resolve(sessionName);
    blockCall(target, 'resize', {
      columns: positiveSize(geometry.cols, 'resize.columns'),
      rows: positiveSize(geometry.rows, 'resize.rows'),
    });
  }

  function closeSession(sessionName: string) {
    const target = resolve(sessionName);
    runner.run([
      '--autostart=false',
      'block',
      'close',
      target.blockId,
      '-s',
      target.sessionId,
    ]);
    bindings.delete(sessionName);
    metadata.delete(target.blockId);
    revisions.delete(sessionName);
    cachedTargets = null;
  }

  function readCurrentPath(sessionName: string) {
    const target = resolve(sessionName);
    const result = blockCall<{ pwd?: unknown }>(target, 'pwd');
    const cwd = typeof result.pwd === 'string' ? result.pwd : '';
    const previous = metadata.get(target.blockId);
    metadata.set(target.blockId, {
      cols: previous?.cols || defaultCols,
      rows: previous?.rows || defaultRows,
      cwd,
    });
    return cwd;
  }

  function verifyLiveBlock(
    expectedInstanceId: string,
    sessionId: string,
    blockId: string,
    fallbackSessionName?: string,
  ): RexTarget | null {
    const { instanceId } = readWhoami();
    if (instanceId !== expectedInstanceId) {
      return null;
    }
    const listedBlocks = api<{ blocks?: RexBlockRow[] | null }>(
      'session.list_blocks',
      { session_id: sessionId },
    ).blocks || [];
    const block = listedBlocks.find((candidate) => candidate.block_id === blockId && isTerminalBlock(candidate));
    if (!block) {
      return null;
    }
    const stableId = buildRexSessionStableId({
      instanceId,
      sessionId,
      blockId,
    });
    const cachedTarget = cachedTargets?.targets.find((candidate) => candidate.stableId === stableId);
    const boundTarget = fallbackSessionName ? bindings.get(fallbackSessionName) : undefined;
    const sessionLabel = cachedTarget?.sessionLabel || sessionId;
    const blockLabel = block.label || block.block_id || blockId;
    const sessionName = cachedTarget?.sessionName || boundTarget?.sessionName || fallbackSessionName || sessionNameForTarget(
      sessionLabel,
      block.window_id || 'detached',
      blockLabel,
      blockId,
    );
    return {
      backend: 'rex',
      instanceId,
      sessionId,
      blockId,
      sessionName,
      stableId,
      sessionLabel,
      blockLabel,
    };
  }

  function readSessionIdentity(sessionName: string): TerminalSessionIdentity {
    const normalized = sessionName.trim();
    const known = bindings.get(normalized)
      || cachedTargets?.targets.find((candidate) => candidate.sessionName === normalized);
    if (known) {
      const live = verifyLiveBlock(known.instanceId, known.sessionId, known.blockId, known.sessionName);
      if (!live) {
        throw new Error(`Rex block identity is no longer present: ${normalized}`);
      }
      return {
        backend: 'rex',
        sessionName: live.sessionName,
        stableId: live.stableId,
      };
    }
    const target = resolve(normalized, { force: true });
    return {
      backend: 'rex',
      sessionName: target.sessionName,
      stableId: target.stableId,
    };
  }

  function resolveExistingSession(stableId: string): ResolvedTerminalSession | null {
    const parsed = parseTerminalSessionStableId(stableId);
    if (!parsed || parsed.backend !== 'rex') return null;
    const target = verifyLiveBlock(parsed.instanceId, parsed.sessionId, parsed.blockId);
    if (!target) return null;
    return {
      identity: {
        backend: 'rex',
        sessionName: target.sessionName,
        stableId: target.stableId,
      },
      target: {
        backend: 'rex',
        sessionName: target.sessionName,
        stableId: target.stableId,
        instanceId: target.instanceId,
        sessionId: target.sessionId,
        blockId: target.blockId,
      },
    };
  }

  function bindResolvedSession(session: ResolvedTerminalSession) {
    if (session.target.backend !== 'rex') {
      throw new Error('Rex backend cannot bind a non-Rex target');
    }
    const current = resolveExistingSession(session.target.stableId);
    if (!current || current.target.backend !== 'rex') {
      throw new Error('Rex resolved block is no longer present');
    }
    bindings.set(session.identity.sessionName, current.target);
  }

  return {
    kind: 'rex',
    listSessions,
    warmMetadata,
    createSession,
    readSnapshot,
    writeInput,
    resizeSession,
    supportsSessionRename: false,
    closeSession,
    readCurrentPath,
    readSessionIdentity,
    resolveExistingSession,
    bindResolvedSession,
  };
}
