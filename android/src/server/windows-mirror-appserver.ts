import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import type { TerminalCell, TerminalCursorState } from '@zterm/shared/types';
import type { TerminalSourceMirrorSnapshot, TerminalSourceSession } from './terminal-source-adapter';

const nodeRequire = createRequire(typeof __filename !== 'undefined' ? __filename : import.meta.url);

export interface WindowsMirrorPtyProcess {
  pid: number;
  write: (data: string) => void;
  resize: (cols: number, rows: number) => void;
  kill: (signal?: string) => void;
  onData: (listener: (data: string) => void) => { dispose?: () => void } | void;
  onExit: (listener: (ev: { exitCode: number; signal?: number }) => void) => { dispose?: () => void } | void;
}

export type WindowsMirrorPtyFactory = (options: {
  file: string;
  args: string[];
  cols: number;
  rows: number;
  cwd: string;
  env: Record<string, string | undefined>;
}) => WindowsMirrorPtyProcess;

export interface WindowsMirrorAppServerDescriptor {
  pid: number;
  port: number;
  token: string;
  startedAt: string;
}

export interface WindowsMirrorAppServerOptions {
  host?: string;
  port?: number;
  token?: string;
  stateFilePath?: string;
  maxMirrorLines?: number;
  defaultCols?: number;
  defaultRows?: number;
  ptyFactory?: WindowsMirrorPtyFactory;
}

const DEFAULT_FG = 7;
const DEFAULT_BG = 0;

function makeEmptyCell(): TerminalCell {
  return { char: 32, fg: DEFAULT_FG, bg: DEFAULT_BG, flags: 0, width: 1 };
}

function makeBlankRow(cols: number): TerminalCell[] {
  return Array.from({ length: cols }, makeEmptyCell);
}

class VtScreenBuffer {
  cols: number;
  rows: number;
  private maxMirrorLines: number;
  private scrollback: TerminalCell[][] = [];
  private screen: TerminalCell[][];
  private cursorRow = 0;
  private cursorCol = 0;
  private fg = DEFAULT_FG;
  private bg = DEFAULT_BG;
  private flags = 0;
  cursorKeysApp = false;
  cursorVisible = true;
  revision = 1;
  title = '';
  private parserBuffer = '';

  constructor(cols: number, rows: number, maxMirrorLines: number) {
    this.cols = Math.max(1, cols);
    this.rows = Math.max(1, rows);
    this.maxMirrorLines = Math.max(this.rows, maxMirrorLines);
    this.screen = Array.from({ length: this.rows }, () => makeBlankRow(this.cols));
  }

  resize(nextCols: number, nextRows: number) {
    const cols = Math.max(1, Math.floor(nextCols));
    const rows = Math.max(1, Math.floor(nextRows));
    if (cols === this.cols && rows === this.rows) return;
    const nextScreen = Array.from({ length: rows }, (_, r) => {
      const existing = this.screen[r];
      if (!existing) return makeBlankRow(cols);
      if (existing.length === cols) return existing;
      if (existing.length > cols) return existing.slice(0, cols);
      return [...existing, ...makeBlankRow(cols - existing.length)];
    });
    this.cols = cols;
    this.rows = rows;
    this.screen = nextScreen;
    this.cursorRow = Math.min(this.cursorRow, rows - 1);
    this.cursorCol = Math.min(this.cursorCol, cols - 1);
    this.revision += 1;
  }

  feed(chunk: string) {
    if (!chunk) return;
    const text = this.parserBuffer + chunk;
    this.parserBuffer = '';
    let i = 0;
    while (i < text.length) {
      const ch = text[i]!;
      if (ch === '\x1b') {
        const next = text[i + 1];
        if (!next) {
          this.parserBuffer = text.slice(i);
          break;
        }
        if (next === '[') {
          let end = i + 2;
          while (end < text.length && !/[@-~]/.test(text[end]!)) {
            end += 1;
          }
          if (end >= text.length) {
            this.parserBuffer = text.slice(i);
            break;
          }
          const params = text.slice(i + 2, end);
          const cmd = text[end]!;
          this.applyCsi(params, cmd);
          i = end + 1;
          continue;
        }
        if (next === ']') {
          const bel = text.indexOf('\x07', i + 2);
          const st = text.indexOf('\x1b\\', i + 2);
          const end = bel >= 0 && (st < 0 || bel < st) ? bel : st;
          if (end < 0) {
            this.parserBuffer = text.slice(i);
            break;
          }
          const osc = text.slice(i + 2, end);
          if (osc.startsWith('0;') || osc.startsWith('2;')) {
            this.title = osc.slice(2).trim();
          }
          i = end + (text[end] === '\x07' ? 1 : 2);
          continue;
        }
        i += 2;
        continue;
      }

      if (ch === '\r') {
        this.cursorCol = 0;
      } else if (ch === '\n') {
        this.lineFeed();
      } else if (ch === '\b') {
        if (this.cursorCol > 0) this.cursorCol -= 1;
      } else if (ch === '\t') {
        this.cursorCol = Math.min(this.cols - 1, (Math.floor(this.cursorCol / 8) + 1) * 8);
      } else if (ch.charCodeAt(0) >= 32) {
        if (this.cursorCol >= this.cols) {
          this.cursorCol = 0;
          this.lineFeed();
        }
        const row = this.screen[this.cursorRow]!;
        row[this.cursorCol] = {
          char: ch.codePointAt(0) ?? 32,
          fg: this.fg,
          bg: this.bg,
          flags: this.flags,
          width: 1,
        };
        this.cursorCol += 1;
      }
      i += 1;
    }
    this.revision += 1;
  }

  private lineFeed() {
    if (this.cursorRow < this.rows - 1) {
      this.cursorRow += 1;
      return;
    }
    const top = this.screen.shift();
    if (top) {
      this.scrollback.push(top);
      const maxScrollback = Math.max(0, this.maxMirrorLines - this.rows);
      if (this.scrollback.length > maxScrollback) {
        this.scrollback.splice(0, this.scrollback.length - maxScrollback);
      }
    }
    this.screen.push(makeBlankRow(this.cols));
  }

  private applyCsi(rawParams: string, cmd: string) {
    const isPrivate = rawParams.startsWith('?');
    const clean = isPrivate ? rawParams.slice(1) : rawParams;
    const nums = clean ? clean.split(';').map((n) => Number.parseInt(n || '0', 10) || 0) : [];
    const p1 = nums[0] ?? 0;
    const p2 = nums[1] ?? 0;

    if (isPrivate) {
      if (p1 === 1) {
        this.cursorKeysApp = cmd === 'h';
      } else if (p1 === 25) {
        this.cursorVisible = cmd === 'h';
      }
      return;
    }

    switch (cmd) {
      case 'H':
      case 'f':
        this.cursorRow = Math.max(0, Math.min(this.rows - 1, (p1 || 1) - 1));
        this.cursorCol = Math.max(0, Math.min(this.cols - 1, (p2 || 1) - 1));
        break;
      case 'A':
        this.cursorRow = Math.max(0, this.cursorRow - (p1 || 1));
        break;
      case 'B':
        this.cursorRow = Math.min(this.rows - 1, this.cursorRow + (p1 || 1));
        break;
      case 'C':
        this.cursorCol = Math.min(this.cols - 1, this.cursorCol + (p1 || 1));
        break;
      case 'D':
        this.cursorCol = Math.max(0, this.cursorCol - (p1 || 1));
        break;
      case 'G':
        this.cursorCol = Math.max(0, Math.min(this.cols - 1, (p1 || 1) - 1));
        break;
      case 'J':
        if (p1 === 2 || p1 === 3) {
          this.screen = Array.from({ length: this.rows }, () => makeBlankRow(this.cols));
          if (p1 === 3) this.scrollback = [];
          this.cursorRow = 0;
          this.cursorCol = 0;
        } else if (p1 === 0) {
          for (let c = this.cursorCol; c < this.cols; c++) this.screen[this.cursorRow]![c] = makeEmptyCell();
          for (let r = this.cursorRow + 1; r < this.rows; r++) this.screen[r] = makeBlankRow(this.cols);
        }
        break;
      case 'K':
        if (p1 === 0) {
          for (let c = this.cursorCol; c < this.cols; c++) this.screen[this.cursorRow]![c] = makeEmptyCell();
        } else if (p1 === 1) {
          for (let c = 0; c <= this.cursorCol && c < this.cols; c++) this.screen[this.cursorRow]![c] = makeEmptyCell();
        } else if (p1 === 2) {
          this.screen[this.cursorRow] = makeBlankRow(this.cols);
        }
        break;
      case 'm':
        this.applySgr(nums.length > 0 ? nums : [0]);
        break;
      default:
        break;
    }
  }

  private applySgr(codes: number[]) {
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]!;
      if (c === 0) {
        this.fg = DEFAULT_FG;
        this.bg = DEFAULT_BG;
        this.flags = 0;
      } else if (c === 1) {
        this.flags |= 0x01;
      } else if (c === 2) {
        this.flags |= 0x02;
      } else if (c === 3) {
        this.flags |= 0x04;
      } else if (c === 4) {
        this.flags |= 0x08;
      } else if (c === 7) {
        this.flags |= 0x20;
      } else if (c === 22) {
        this.flags &= ~0x03;
      } else if (c === 24) {
        this.flags &= ~0x08;
      } else if (c === 27) {
        this.flags &= ~0x20;
      } else if (c >= 30 && c <= 37) {
        this.fg = c - 30;
      } else if (c === 39) {
        this.fg = DEFAULT_FG;
      } else if (c >= 40 && c <= 47) {
        this.bg = c - 40;
      } else if (c === 49) {
        this.bg = DEFAULT_BG;
      } else if (c >= 90 && c <= 97) {
        this.fg = c - 90 + 8;
      } else if (c >= 100 && c <= 107) {
        this.bg = c - 100 + 8;
      } else if ((c === 38 || c === 48) && codes[i + 1] === 5 && codes[i + 2] !== undefined) {
        if (c === 38) this.fg = codes[i + 2]!;
        else this.bg = codes[i + 2]!;
        i += 2;
      }
    }
  }

  snapshot(): TerminalSourceMirrorSnapshot {
    const bufferLines = [...this.scrollback, ...this.screen].map((row) =>
      row.map((cell) => ({ ...cell })),
    );
    const total = bufferLines.length;
    const visibleTopIndex = Math.max(0, total - this.rows);
    const cursor: TerminalCursorState = {
      rowIndex: visibleTopIndex + this.cursorRow,
      col: this.cursorCol,
      visible: this.cursorVisible,
    };
    return {
      revision: this.revision,
      bufferStartIndex: 0,
      bufferLines,
      cols: this.cols,
      rows: this.rows,
      cursorKeysApp: this.cursorKeysApp,
      cursor,
      lastScrollbackCount: this.scrollback.length,
      availableStartIndex: 0,
      availableEndIndex: total,
      totalAvailableLines: total,
      visibleTopIndex,
      source: 'wezterm',
    };
  }
}

interface ManagedWindowsSession {
  sessionName: string;
  paneId: string;
  stableId: string;
  cwd: string;
  pty: WindowsMirrorPtyProcess;
  vtScreen: VtScreenBuffer;
  exited: boolean;
}

function defaultNodePtyFactory(): WindowsMirrorPtyFactory {
  const nodePty = nodeRequire('node-pty') as {
    spawn: (
      file: string,
      args: string[],
      options: { name?: string; cols: number; rows: number; cwd: string; env: Record<string, string | undefined> },
    ) => WindowsMirrorPtyProcess;
  };
  return ({ file, args, cols, rows, cwd, env }) =>
    nodePty.spawn(file, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env,
    });
}

export function resolveDefaultWindowsMirrorStateFilePath(homeDir = homedir()): string {
  return join(homeDir, '.zterm', 'win-mirror-appserver.json');
}

export class WindowsMirrorAppServer {
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly token: string;
  private readonly stateFilePath: string;
  private readonly maxMirrorLines: number;
  private readonly defaultCols: number;
  private readonly defaultRows: number;
  private readonly ptyFactory: WindowsMirrorPtyFactory;
  private readonly sessions = new Map<string, ManagedWindowsSession>();
  private server: Server | null = null;
  private actualPort = 0;
  private sessionSeq = 1;

  constructor(options: WindowsMirrorAppServerOptions = {}) {
    this.host = options.host ?? '127.0.0.1';
    this.requestedPort = options.port ?? 0;
    this.token = options.token ?? randomBytes(24).toString('hex');
    this.stateFilePath = options.stateFilePath ?? resolveDefaultWindowsMirrorStateFilePath();
    this.maxMirrorLines = options.maxMirrorLines ?? 3000;
    this.defaultCols = options.defaultCols ?? 120;
    this.defaultRows = options.defaultRows ?? 36;
    this.ptyFactory = options.ptyFactory ?? defaultNodePtyFactory();
  }

  async start(): Promise<WindowsMirrorAppServerDescriptor> {
    if (this.server) {
      return this.descriptor();
    }
    this.server = createServer((req, res) => {
      void this.handleHttpRequest(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(this.requestedPort, this.host, () => {
        const addr = this.server!.address();
        this.actualPort = typeof addr === 'object' && addr ? addr.port : this.requestedPort;
        resolve();
      });
    });
    const desc = this.descriptor();
    mkdirSync(dirname(this.stateFilePath), { recursive: true });
    writeFileSync(this.stateFilePath, JSON.stringify(desc, null, 2), 'utf8');
    return desc;
  }

  descriptor(): WindowsMirrorAppServerDescriptor {
    return {
      pid: process.pid,
      port: this.actualPort,
      token: this.token,
      startedAt: new Date().toISOString(),
    };
  }

  async stop(): Promise<void> {
    for (const session of this.sessions.values()) {
      try {
        session.pty.kill();
      } catch {
        // ignore exit race
      }
    }
    this.sessions.clear();
    if (this.server) {
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
    }
    try {
      if (existsSync(this.stateFilePath)) {
        const parsed = JSON.parse(readFileSync(this.stateFilePath, 'utf8')) as Partial<WindowsMirrorAppServerDescriptor>;
        if (parsed.pid === process.pid) {
          unlinkSync(this.stateFilePath);
        }
      }
    } catch {
      // ignore cleanup error
    }
  }

  listSessions(): TerminalSourceSession[] {
    return [...this.sessions.values()].map((s) => this.toSourceSession(s));
  }

  createSession(input?: { sessionName?: string; cwd?: string; command?: string[] }): TerminalSourceSession {
    const requestedName = (input?.sessionName || '').trim();
    const sessionName = requestedName || `win-${this.sessionSeq++}`;
    const existing = this.sessions.get(sessionName);
    if (existing && !existing.exited) {
      return this.toSourceSession(existing);
    }
    const cwd = (input?.cwd || '').trim() || homedir();
    const defaultShell = process.platform === 'win32'
      ? (process.env.COMSPEC || 'cmd.exe')
      : (process.env.SHELL || '/bin/sh');
    const file = input?.command?.[0] || defaultShell;
    const args = input?.command?.slice(1) ?? [];
    const pty = this.ptyFactory({
      file,
      args,
      cols: this.defaultCols,
      rows: this.defaultRows,
      cwd,
      env: { ...process.env, TERM: 'xterm-256color' },
    });
    const paneId = `win-pane-${pty.pid || this.sessionSeq++}`;
    const stableId = `win-mirror:v1:${encodeURIComponent(JSON.stringify({ pid: process.pid, paneId }))}`;
    const vtScreen = new VtScreenBuffer(this.defaultCols, this.defaultRows, this.maxMirrorLines);
    const managed: ManagedWindowsSession = {
      sessionName,
      paneId,
      stableId,
      cwd,
      pty,
      vtScreen,
      exited: false,
    };
    pty.onData((data) => {
      managed.vtScreen.feed(data);
    });
    pty.onExit(() => {
      managed.exited = true;
    });
    this.sessions.set(sessionName, managed);
    return this.toSourceSession(managed);
  }

  readSnapshot(sessionName: string): TerminalSourceMirrorSnapshot {
    const session = this.sessions.get(sessionName);
    if (!session) {
      throw new Error(`Windows mirror session not found: ${sessionName}`);
    }
    return session.vtScreen.snapshot();
  }

  writeInput(sessionName: string, input: string) {
    const session = this.sessions.get(sessionName);
    if (!session) {
      throw new Error(`Windows mirror session not found: ${sessionName}`);
    }
    session.pty.write(input);
  }

  resizeSession(sessionName: string, cols: number, rows: number) {
    const session = this.sessions.get(sessionName);
    if (!session) {
      throw new Error(`Windows mirror session not found: ${sessionName}`);
    }
    session.vtScreen.resize(cols, rows);
    session.pty.resize(session.vtScreen.cols, session.vtScreen.rows);
  }

  renameSession(currentName: string, nextName: string): string {
    const clean = nextName.trim();
    if (!clean) {
      throw new Error('Next session name must be non-empty');
    }
    const session = this.sessions.get(currentName);
    if (!session) {
      throw new Error(`Windows mirror session not found: ${currentName}`);
    }
    if (clean !== currentName && this.sessions.has(clean)) {
      throw new Error(`Windows mirror session already exists: ${clean}`);
    }
    this.sessions.delete(currentName);
    session.sessionName = clean;
    this.sessions.set(clean, session);
    return clean;
  }

  closeSession(sessionName: string) {
    const session = this.sessions.get(sessionName);
    if (!session) return;
    this.sessions.delete(sessionName);
    try {
      session.pty.kill();
    } catch {
      // ignore
    }
  }

  private toSourceSession(session: ManagedWindowsSession): TerminalSourceSession {
    return {
      sessionName: session.sessionName,
      paneId: session.paneId,
      stableId: session.stableId,
      workspace: 'windows-mirror',
      title: session.vtScreen.title || session.sessionName,
      cwd: session.cwd,
      cols: session.vtScreen.cols,
      rows: session.vtScreen.rows,
    };
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse) {
    const tokenHeader = req.headers['x-zterm-win-mirror-token'];
    if (tokenHeader !== this.token) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    const url = new URL(req.url || '/', `http://${this.host}:${this.actualPort}`);
    const pathname = url.pathname;
    const readJson = async <T>(): Promise<T> => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      return raw ? JSON.parse(raw) as T : {} as T;
    };
    const sendJson = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };

    try {
      if (req.method === 'GET' && pathname === '/health') {
        sendJson(200, { ok: true, pid: process.pid, sessionCount: this.sessions.size });
        return;
      }
      if (req.method === 'GET' && pathname === '/sessions') {
        sendJson(200, { sessions: this.listSessions() });
        return;
      }
      if (req.method === 'POST' && pathname === '/sessions') {
        const body = await readJson<{ sessionName?: string; cwd?: string; command?: string[] }>();
        sendJson(200, { session: this.createSession(body) });
        return;
      }
      const match = pathname.match(/^\/sessions\/([^/]+)(?:\/(snapshot|input|resize|rename))?$/);
      if (match) {
        const sessionName = decodeURIComponent(match[1]!);
        const action = match[2];
        if (req.method === 'GET' && action === 'snapshot') {
          sendJson(200, { snapshot: this.readSnapshot(sessionName) });
          return;
        }
        if (req.method === 'POST' && action === 'input') {
          const body = await readJson<{ input: string }>();
          this.writeInput(sessionName, body.input || '');
          sendJson(200, { ok: true });
          return;
        }
        if (req.method === 'POST' && action === 'resize') {
          const body = await readJson<{ cols: number; rows: number }>();
          this.resizeSession(sessionName, body.cols, body.rows);
          sendJson(200, { ok: true });
          return;
        }
        if (req.method === 'POST' && action === 'rename') {
          const body = await readJson<{ nextName: string }>();
          sendJson(200, { sessionName: this.renameSession(sessionName, body.nextName) });
          return;
        }
        if (req.method === 'DELETE' && !action) {
          this.closeSession(sessionName);
          sendJson(200, { ok: true });
          return;
        }
      }
      sendJson(404, { error: 'not_found' });
    } catch (error) {
      sendJson(400, { error: error instanceof Error ? error.message : String(error) });
    }
  }
}

export function createWindowsMirrorAppServer(options?: WindowsMirrorAppServerOptions) {
  return new WindowsMirrorAppServer(options);
}

const isCliServeEntry = process.argv.includes('--serve-windows-mirror-appserver');
if (isCliServeEntry) {
  const stateFileArgIdx = process.argv.indexOf('--state-file');
  const stateFilePath = stateFileArgIdx >= 0 ? process.argv[stateFileArgIdx + 1] : undefined;
  const server = createWindowsMirrorAppServer({ stateFilePath });
  void server.start();
}
