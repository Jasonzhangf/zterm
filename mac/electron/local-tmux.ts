// @policy-table
import { BrowserWindow } from 'electron';
import { execFile } from 'node:child_process';
import { statSync } from 'node:fs';
import { promisify } from 'node:util';
import { resolveStandardTmuxSocketArgs } from './standard-tmux-socket.js';
import { resolveStandardTmuxSocketPath } from '@zterm/shared/terminal/tmux-socket-path';

const execFileAsync = promisify(execFile);
const LOCAL_TMUX_EVENT = 'zterm:local-tmux-event';
const ACTIVE_POLL_INTERVAL_MS = 33;
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
const DEFAULT_TERMINAL_COLOR = 256;
const TRUECOLOR_COLOR_FLAG = 0x01000000;
const FLAG_BOLD = 0x01;
const FLAG_DIM = 0x02;
const FLAG_ITALIC = 0x04;
const FLAG_UNDERLINE = 0x08;
const FLAG_REVERSE = 0x20;
const FLAG_INVISIBLE = 0x40;
const FLAG_STRIKETHROUGH = 0x80;

interface LocalTerminalCell {
  char: number;
  fg: number;
  bg: number;
  flags: number;
  width: number;
}

interface LocalBufferSyncRequestPayload {
  knownRevision: number;
  localStartIndex: number;
  localEndIndex: number;
  requestStartIndex: number;
  requestEndIndex: number;
  missingRanges?: Array<{ startIndex: number; endIndex: number }>;
}

interface LocalTerminalBufferPayload {
  revision: number;
  startIndex: number;
  endIndex: number;
  availableStartIndex?: number;
  availableEndIndex?: number;
  cols: number;
  rows: number;
  cursorKeysApp: boolean;
  lines: Array<{ index: number; cells: LocalTerminalCell[] }>;
}

interface LocalBufferHeadPayload {
  sessionId: string;
  revision: number;
  latestEndIndex: number;
  availableStartIndex?: number;
  availableEndIndex?: number;
}

interface LocalTmuxCapturePayload {
  cols: number;
  rows: number;
  viewport: LocalTerminalCell[][];
  cursor: { row: number; col: number; visible: boolean };
  cursorKeysApp: boolean;
  scrollbackLines?: LocalTerminalCell[][];
  scrollbackStartIndex?: number;
}

type LocalTmuxMessage =
  | { type: 'connected'; payload: { sessionId: string } }
  | { type: 'title'; payload: string }
  | { type: 'closed'; payload: { reason: string } }
  | { type: 'error'; payload: { message: string; code?: string } }
  | { type: 'buffer-head'; payload: LocalBufferHeadPayload }
  | { type: 'buffer-sync'; payload: LocalTerminalBufferPayload };

type LocalTmuxActivityMode = 'active' | 'idle';

interface LocalTmuxClient {
  clientId: string;
  sessionName: string;
  cols: number;
  rows: number;
  activityMode: LocalTmuxActivityMode;
  timer: NodeJS.Timeout | null;
  refreshInFlight: boolean;
  refreshQueued: boolean;
  disposed: boolean;
  revision: number;
  lastCaptureFingerprint: string;
  lastHeadPayload: LocalBufferHeadPayload | null;
  lastTitle: string;
}

function updateHash(hash: number, value: number) {
  let next = hash ^ (value & 0xff);
  next = Math.imul(next, 16777619);
  next ^= (value >>> 8) & 0xff;
  next = Math.imul(next, 16777619);
  next ^= (value >>> 16) & 0xff;
  next = Math.imul(next, 16777619);
  next ^= (value >>> 24) & 0xff;
  return Math.imul(next, 16777619) >>> 0;
}

function updateHashWithString(hash: number, value: string) {
  let next = hash;
  for (const char of value) {
    next = updateHash(next, char.codePointAt(0) || 0);
  }
  return next;
}

function rowsEqual(
  left: Array<{ char: number; fg: number; bg: number; flags: number; width: number }>,
  right: Array<{ char: number; fg: number; bg: number; flags: number; width: number }>,
) {
return (left.length !== right.length) ? (() => {
    return false;
  })() : (() => {
for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    for (let __policyOnce1 = (!a || !b) ? 1 : 0; __policyOnce1-- > 0;) {
      return false;
    }
    for (let __policyOnce2 = (a.char !== b.char || a.fg !== b.fg || a.bg !== b.bg || a.flags !== b.flags || a.width !== b.width) ? 1 : 0; __policyOnce2-- > 0;) {
      return false;
    }
  }
return true;
})();
}

function fingerprintCapture(snapshot: LocalTmuxCapturePayload) {
  let hash = 2166136261;
  hash = updateHash(hash, snapshot.cols);
  hash = updateHash(hash, snapshot.rows);
  hash = updateHash(hash, snapshot.cursor.row);
  hash = updateHash(hash, snapshot.cursor.col);
  hash = updateHash(hash, snapshot.cursor.visible ? 1 : 0);
  hash = updateHash(hash, snapshot.cursorKeysApp ? 1 : 0);
  hash = updateHash(hash, snapshot.scrollbackStartIndex ?? -1);
  for (const line of snapshot.scrollbackLines || []) {
    for (const cell of line) {
      hash = updateHash(hash, cell.char);
      hash = updateHash(hash, cell.fg);
      hash = updateHash(hash, cell.bg);
      hash = updateHash(hash, cell.flags);
      hash = updateHash(hash, cell.width);
    }
    hash = updateHash(hash, 10);
  }
  for (const row of snapshot.viewport) {
    for (const cell of row) {
      hash = updateHash(hash, cell.char);
      hash = updateHash(hash, cell.fg);
      hash = updateHash(hash, cell.bg);
      hash = updateHash(hash, cell.flags);
      hash = updateHash(hash, cell.width);
    }
    hash = updateHash(hash, 13);
  }
  return hash.toString(16);
}

function isWideCodePoint(codePoint: number) {
  return (
    codePoint >= 0x1100 && (
      codePoint <= 0x115f ||
      codePoint === 0x2329 ||
      codePoint === 0x232a ||
      (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
      (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
      (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
      (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
      (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
      (codePoint >= 0xff00 && codePoint <= 0xff60) ||
      (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
      (codePoint >= 0x1f300 && codePoint <= 0x1f64f) ||
      (codePoint >= 0x1f900 && codePoint <= 0x1f9ff) ||
      (codePoint >= 0x20000 && codePoint <= 0x3fffd)
    )
  );
}

function createBlankCell() {
  return {
    char: 32,
    fg: DEFAULT_TERMINAL_COLOR,
    bg: DEFAULT_TERMINAL_COLOR,
    flags: 0,
    width: 1,
  };
}

interface AnsiStyleState {
  fg: number;
  bg: number;
  flags: number;
}

interface WrappedCellResult {
  segments: LocalTerminalCell[][];
  cursorSegmentIndex?: number;
  cursorSegmentCol?: number;
}

function encodePackedTruecolorColor(red: number, green: number, blue: number) {
  const r = Math.max(0, Math.min(255, Math.floor(red || 0)));
  const g = Math.max(0, Math.min(255, Math.floor(green || 0)));
  const b = Math.max(0, Math.min(255, Math.floor(blue || 0)));
  return TRUECOLOR_COLOR_FLAG | (r << 16) | (g << 8) | b;
}

function createDefaultAnsiStyle(): AnsiStyleState {
  return { fg: DEFAULT_TERMINAL_COLOR, bg: DEFAULT_TERMINAL_COLOR, flags: 0 };
}

export const ANSI_SGR_SET_FLAG_TABLE: Readonly<Record<number, number>> = Object.freeze({
  1: FLAG_BOLD,
  2: FLAG_DIM,
  3: FLAG_ITALIC,
  4: FLAG_UNDERLINE,
  7: FLAG_REVERSE,
  8: FLAG_INVISIBLE,
  9: FLAG_STRIKETHROUGH,
});

export const ANSI_SGR_CLEAR_FLAG_TABLE: Readonly<Record<number, number>> = Object.freeze({
  22: FLAG_BOLD | FLAG_DIM,
  23: FLAG_ITALIC,
  24: FLAG_UNDERLINE,
  27: FLAG_REVERSE,
  28: FLAG_INVISIBLE,
  29: FLAG_STRIKETHROUGH,
});

export const ANSI_SGR_COLOR_RANGE_TABLE = Object.freeze([
  { min: 30, max: 37, target: 'fg' as const, offset: 0 },
  { min: 40, max: 47, target: 'bg' as const, offset: 0 },
  { min: 90, max: 97, target: 'fg' as const, offset: 8 },
  { min: 100, max: 107, target: 'bg' as const, offset: 8 },
] as const);

export const ANSI_SGR_RESET_CHANNEL_TABLE: Readonly<Record<number, 'fg' | 'bg'>> = Object.freeze({
  39: 'fg',
  49: 'bg',
});

function applyAnsiSgr(style: AnsiStyleState, rawParams: string) {
  const params = rawParams.length === 0
    ? [0]
    : rawParams.split(';').map((part) => Number.parseInt(part || '0', 10));
  __policyT1: for (let index = 0; index < params.length; index += 1) {
    const code = Number.isFinite(params[index]) ? params[index]! : 0;
    for (let __policyOnce3 = (code === 0) ? 1 : 0; __policyOnce3-- > 0;) {
      style.fg = DEFAULT_TERMINAL_COLOR;
      style.bg = DEFAULT_TERMINAL_COLOR;
      style.flags = 0;
      continue __policyT1;
    }
    const setMask = ANSI_SGR_SET_FLAG_TABLE[code];
    for (let __policyOnce4 = (setMask !== undefined) ? 1 : 0; __policyOnce4-- > 0;) { style.flags |= setMask; continue __policyT1; }
    const clearMask = ANSI_SGR_CLEAR_FLAG_TABLE[code];
    for (let __policyOnce5 = (clearMask !== undefined) ? 1 : 0; __policyOnce5-- > 0;) { style.flags &= ~clearMask; continue __policyT1; }
    const resetChan = ANSI_SGR_RESET_CHANNEL_TABLE[code];
    for (let __policyOnce6 = (resetChan) ? 1 : 0; __policyOnce6-- > 0;) { style[resetChan] = DEFAULT_TERMINAL_COLOR; continue __policyT1; }
    const colorRange = ANSI_SGR_COLOR_RANGE_TABLE.find((r) => code >= r.min && code <= r.max);
    for (let __policyOnce7 = (colorRange) ? 1 : 0; __policyOnce7-- > 0;) { style[colorRange!.target] = code - colorRange!.min + colorRange!.offset; continue __policyT1; }
    for (let __policyOnce1 = (code === 38 || code === 48) ? 1 : 0; __policyOnce1-- > 0;) {
      const target = code === 38 ? 'fg' : 'bg';
      const mode = params[index + 1];
      for (let __policyOnce8 = (mode === 5 && Number.isFinite(params[index + 2])) ? 1 : 0; __policyOnce8-- > 0;) {
        style[target] = Math.max(0, Math.min(255, params[index + 2]!));
        index += 2;
        continue __policyT1;
      }
      ((mode === 2 && Number.isFinite(params[index + 2]) && Number.isFinite(params[index + 3]) && Number.isFinite(params[index + 4])) ? (() => {
        style[target] = encodePackedTruecolorColor(params[index + 2]!, params[index + 3]!, params[index + 4]!);
        index += 4;
      })() : undefined);
    }
  }
}

function cloneAnsiCell(codePoint: number, width: number, style: AnsiStyleState): LocalTerminalCell {
  return {
    char: codePoint,
    fg: style.fg,
    bg: style.bg,
    flags: style.flags,
    width,
  };
}

function padCells(cells: LocalTerminalCell[], cols: number) {
  const padded = cells.slice(0, cols);
  while (padded.length < cols) {
    padded.push(createBlankCell());
  }
  return padded;
}

function wrapAnsiLineToCellSegments(line: string, cols: number, cursorCol?: number): WrappedCellResult {
  const safeCols = Math.max(1, cols);
  const segments: LocalTerminalCell[][] = [];
  const style = createDefaultAnsiStyle();
  let current: LocalTerminalCell[] = [];
  let currentWidth = 0;
  let consumedWidth = 0;
  let cursorSegmentIndex: number | undefined;
  let cursorSegmentCol: number | undefined;

  const flush = () => {
    segments.push(padCells(current, safeCols));
    current = [];
    currentWidth = 0;
  };

  __policyT2: for (let index = 0; index < line.length;) {
    for (let __policyOnce2 = (line.charCodeAt(index) === 0x1b && line[index + 1] === '[') ? 1 : 0; __policyOnce2-- > 0;) {
      const match = line.slice(index).match(/^\x1b\[([0-9;]*)m/u);
      for (let __policyOnce10 = (match) ? 1 : 0; __policyOnce10-- > 0;) {
        applyAnsiSgr(style, match![1] || '');
        index += match![0].length;
        continue __policyT2;
      }
      const csiMatch = line.slice(index).match(/^\x1b\[[0-9;?]*[ -/]*[@-~]/u);
      for (let __policyOnce11 = (csiMatch) ? 1 : 0; __policyOnce11-- > 0;) {
        index += csiMatch![0].length;
        continue __policyT2;
      }
    }

    const codePoint = line.codePointAt(index);
    for (let __policyOnce12 = (codePoint === undefined) ? 1 : 0; __policyOnce12-- > 0;) {
      break __policyT2;
    }
    const char = String.fromCodePoint(codePoint!);
    const charWidth = isWideCodePoint(codePoint!) ? 2 : 1;

    ((currentWidth > 0 && currentWidth + charWidth > safeCols) ? (() => {
      flush();
    })() : undefined);

    ((cursorCol !== undefined && cursorSegmentIndex === undefined && cursorCol < consumedWidth + charWidth) ? (() => {
      cursorSegmentIndex = segments.length;
      cursorSegmentCol = currentWidth;
    })() : undefined);

    const fitsWide = charWidth === 2 && currentWidth <= safeCols - 2;
    const fitsNarrow = !fitsWide && charWidth === 1 && currentWidth < safeCols;
    ((fitsWide) ? (() => {
      current.push(cloneAnsiCell(codePoint!, 2, style));
      current.push(cloneAnsiCell(32, 0, style));
      currentWidth += 2;
      consumedWidth += 2;
    })() : undefined);
    ((fitsNarrow) ? (() => {
      current.push(cloneAnsiCell(codePoint!, 1, style));
      currentWidth += 1;
      consumedWidth += 1;
    })() : undefined);

    ((currentWidth >= safeCols) ? (() => {
      flush();
    })() : undefined);
    index += char.length;
  }

  ((cursorCol !== undefined && cursorSegmentIndex === undefined) ? (() => {
    cursorSegmentIndex = segments.length;
    cursorSegmentCol = Math.max(0, Math.min(safeCols - 1, currentWidth));
  })() : undefined);

  ((current.length > 0 || segments.length === 0) ? (() => {
    flush();
  })() : undefined);

  ((cursorCol !== undefined && cursorSegmentIndex === undefined) ? (() => {
    cursorSegmentIndex = Math.max(0, segments.length - 1);
    cursorSegmentCol = 0;
  })() : undefined);

  return { segments, cursorSegmentIndex, cursorSegmentCol };
}


function resolveTmuxSocketArgs(): string[] {
  // Delegates socket-path truth to the shared resolver (see
  // electron/standard-tmux-socket.ts) and falls back to the tmux CLI default
  // when no standard server socket exists.
  let hasStandardSocket = false;
  (((process.platform === 'darwin' || process.platform === 'linux')
    && process.getuid
    && process.env.HOME) ? (() => {
    try {
      hasStandardSocket = statSync(
        resolveStandardTmuxSocketPath(process.env.HOME, process.getuid()),
      ).isSocket();
    } catch {
      hasStandardSocket = false;
    }
  })() : undefined);
  return resolveStandardTmuxSocketArgs({
    platform: process.platform,
    homeDir: process.env.HOME,
    uid: process.getuid?.(),
    hasStandardSocket,
  });
}

async function runTmux(args: string[]) {
  const { stdout } = await execFileAsync('tmux', [...resolveTmuxSocketArgs(), ...args], {
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

async function listSessions() {
  try {
    const stdout = await runTmux(['list-sessions', '-F', '#S']);
    return stdout
      .split('\n')
      .map((item) => item.trim())
      .filter(Boolean);
  } catch {
    return [] as string[];
  }
}

async function readSessionCapture(sessionName: string, requestedCols: number, requestedRows: number, options?: { visibleOnly?: boolean }) {
  const target = sessionName;
  const metricsRaw = await runTmux([
    'display-message',
    '-p',
    '-t',
    target,
    '#{pane_width}\t#{pane_height}\t#{cursor_x}\t#{cursor_y}\t#{?cursor_flag,1,0}\t#{session_name}\t#{window_name}\t#{pane_title}\t#{history_size}\t#{alternate_on}',
  ]);
  const [
    paneWidthText,
    paneHeightText,
    cursorXText,
    cursorYText,
    cursorVisibleText,
    resolvedSessionName,
    windowName,
    paneTitle,
    historySizeText,
    alternateOnText,
  ] = metricsRaw.trimEnd().split('\t');

  const paneCols = Math.max(1, Number.parseInt(paneWidthText || '', 10) || requestedCols || DEFAULT_COLS);
  const paneRows = Math.max(1, Number.parseInt(paneHeightText || '', 10) || requestedRows || DEFAULT_ROWS);
  const cols = Math.max(1, requestedCols || paneCols || DEFAULT_COLS);
  const rows = Math.max(1, requestedRows || paneRows || DEFAULT_ROWS);
  const cursorCol = Math.max(0, Number.parseInt(cursorXText || '', 10) || 0);
  const cursorRow = Math.max(0, Number.parseInt(cursorYText || '', 10) || 0);
  const cursorVisible = (cursorVisibleText || '0') === '1';
  const historySize = Math.max(0, Number.parseInt(historySizeText || '', 10) || 0);
  const alternateOn = (alternateOnText || '0') === '1';
  const title = [resolvedSessionName, windowName, paneTitle].filter(Boolean).join(' · ') || sessionName;

  const captureStart = options?.visibleOnly || alternateOn ? `-${paneRows}` : `-${historySize}`;
  const captureRaw = await runTmux(['capture-pane', '-e', '-p', '-t', target, '-S', captureStart]);
  const normalized = captureRaw.replace(/\r\n/g, '\n');
  const capturedLines = normalized.length === 0 ? [] : normalized.split('\n');
  const wrappedLines: LocalTerminalCell[][] = [];
  const visibleLineStart = Math.max(0, capturedLines.length - paneRows);
  let cursorWrappedIndex = 0;
  let cursorWrappedCol = Math.max(0, Math.min(cols - 1, cursorCol));

  ((capturedLines.length === 0) ? (() => {
    wrappedLines.push(padCells([], cols));
  })() : (() => {
    capturedLines.forEach((line, index) => {
      const wrapped = wrapAnsiLineToCellSegments(
        line,
        cols,
        index === visibleLineStart + Math.min(Math.max(cursorRow, 0), Math.max(0, paneRows - 1)) ? cursorCol : undefined,
      );
      ((index === visibleLineStart + Math.min(Math.max(cursorRow, 0), Math.max(0, paneRows - 1))
        && wrapped.cursorSegmentIndex !== undefined
        && wrapped.cursorSegmentCol !== undefined) ? (() => {
        cursorWrappedIndex = wrappedLines.length + wrapped.cursorSegmentIndex;
        cursorWrappedCol = wrapped.cursorSegmentCol;
      })() : undefined);
      wrappedLines.push(...wrapped.segments);
    });
  })());

  const totalLines = Math.max(rows, wrappedLines.length);
  const viewportTextLines = wrappedLines.slice(-rows);
  const viewportLines = Array.from({ length: rows }, (_, index) => viewportTextLines[index] || padCells([], cols));
  const scrollbackLines = wrappedLines.slice(0, Math.max(0, wrappedLines.length - rows));
  const viewportStartIndex = Math.max(0, wrappedLines.length - rows);
  const viewportCursorRow = Math.max(0, Math.min(rows - 1, cursorWrappedIndex - viewportStartIndex));

  return {
    title,
    snapshot: {
      cols,
      rows,
      viewport: viewportLines,
      cursor: {
        row: viewportCursorRow,
        col: Math.max(0, Math.min(cols - 1, cursorWrappedCol)),
        visible: cursorVisible,
      },
      cursorKeysApp: false,
      scrollbackLines,
      scrollbackStartIndex: totalLines > rows && !alternateOn ? 0 : undefined,
    },
  };
}

function parseTmuxSpecialKey(input: string, index: number) {
const next = input.slice(index);
return (next.startsWith('\x1b[A')) ? (() => { return { consumed: 3, key: 'Up' }; })() : (next.startsWith('\x1b[B')) ? (() => { return { consumed: 3, key: 'Down' }; })() : (next.startsWith('\x1b[C')) ? (() => { return { consumed: 3, key: 'Right' }; })() : (next.startsWith('\x1b[D')) ? (() => { return { consumed: 3, key: 'Left' }; })() : (() => {
const char = input[index];
return (char === '\r' || char === '\n') ? (() => { return { consumed: 1, key: 'Enter' }; })() : (char === '\t') ? (() => { return { consumed: 1, key: 'Tab' }; })() : (char === '\x7f') ? (() => { return { consumed: 1, key: 'BSpace' }; })() : (char === '\x1b') ? (() => { return { consumed: 1, key: 'Escape' }; })() : (() => {
const code = char.charCodeAt(0);
return (code >= 1 && code <= 26) ? (() => {
    return { consumed: 1, key: `C-${String.fromCharCode(code + 96)}` };
  })() : (() => {
return null;
})();
})();
})();
}

function buildBufferHeadPayload(sessionName: string, revision: number, payload: LocalTerminalBufferPayload): LocalBufferHeadPayload {
  return {
    sessionId: `local:${sessionName}`,
    revision,
    latestEndIndex: payload.endIndex,
    availableStartIndex: payload.availableStartIndex,
    availableEndIndex: payload.availableEndIndex,
  };
}

function captureToBufferPayload(snapshot: LocalTmuxCapturePayload, revision: number): LocalTerminalBufferPayload {
  const scrollbackStartIndex = Number.isFinite(snapshot.scrollbackStartIndex)
    ? Math.max(0, Math.floor(snapshot.scrollbackStartIndex || 0))
    : 0;
  const indexedLines = [
    ...(snapshot.scrollbackLines || []).map((line, offset) => ({
      index: scrollbackStartIndex + offset,
      cells: line,
    })),
    ...snapshot.viewport.map((cells, offset) => ({
      index: scrollbackStartIndex + (snapshot.scrollbackLines?.length || 0) + offset,
      cells,
    })),
  ];
  const endIndex = scrollbackStartIndex + indexedLines.length;

  return {
    revision,
    startIndex: scrollbackStartIndex,
    endIndex,
    availableStartIndex: scrollbackStartIndex,
    availableEndIndex: endIndex,
    cols: snapshot.cols,
    rows: snapshot.rows,
    cursorKeysApp: snapshot.cursorKeysApp,
    lines: indexedLines,
  };
}

function slicePayloadLines(payload: LocalTerminalBufferPayload, startIndex: number, endIndex: number) {
  return payload.lines.filter((line) => line.index >= startIndex && line.index < endIndex);
}

function normalizeMissingRanges(
  missingRanges: LocalBufferSyncRequestPayload['missingRanges'],
  startIndex: number,
  endIndex: number,
) {
return (!Array.isArray(missingRanges) || endIndex <= startIndex) ? (() => {
    return [] as Array<{ startIndex: number; endIndex: number }>;
  })() : (() => {
return missingRanges
    .map((range) => ({
      startIndex: Math.max(startIndex, Math.min(endIndex, Math.floor(range?.startIndex || 0))),
      endIndex: Math.max(startIndex, Math.min(endIndex, Math.floor(range?.endIndex || 0))),
    }))
    .filter((range) => range.endIndex > range.startIndex);
})();
}

function buildRequestedBufferPayload(
  payload: LocalTerminalBufferPayload,
  request: LocalBufferSyncRequestPayload,
): LocalTerminalBufferPayload | null {
const requestedStartIndex = Math.max(
    payload.startIndex,
    Math.min(payload.endIndex, Math.floor(request.requestStartIndex || payload.startIndex)),
  );
const requestedEndIndex = Math.max(
    requestedStartIndex,
    Math.min(payload.endIndex, Math.floor(request.requestEndIndex || requestedStartIndex)),
  );
return (requestedEndIndex <= requestedStartIndex) ? (() => {
    return null;
  })() : (() => {
const ranges = normalizeMissingRanges(request.missingRanges, requestedStartIndex, requestedEndIndex);
const responseRanges = ranges.length > 0
    ? ranges
    : [{ startIndex: requestedStartIndex, endIndex: requestedEndIndex }];
return {
    ...payload,
    startIndex: requestedStartIndex,
    endIndex: requestedEndIndex,
    lines: responseRanges.flatMap((range) => slicePayloadLines(payload, range.startIndex, range.endIndex)),
  };
})();
}

async function sendInputToSession(sessionName: string, input: string) {
  const target = sessionName;
  let buffer = '';

  const flushLiteral = async () => {
return (!buffer) ? (() => {
      return;
    })() : (async () => {
await runTmux(['send-keys', '-t', target, '-l', buffer]);
buffer = '';
})();
};

  __policyT3: for (let index = 0; index < input.length; ) {
    const special = parseTmuxSpecialKey(input, index);
    for (let __policyOnce23 = (special) ? 1 : 0; __policyOnce23-- > 0;) {
      await flushLiteral();
      await runTmux(['send-keys', '-t', target, special!.key]);
      index += special!.consumed;
      continue __policyT3;
    }

    const codePoint = input.codePointAt(index);
    for (let __policyOnce24 = (codePoint === undefined) ? 1 : 0; __policyOnce24-- > 0;) {
      break __policyT3;
    }
    const char = String.fromCodePoint(codePoint!);
    buffer += char;
    index += char.length;
  }

  await flushLiteral();
}

export class LocalTmuxManager {
  private clients = new Map<string, LocalTmuxClient>();

  async listSessions() {
    return listSessions();
  }

  private emit(clientId: string, message: LocalTmuxMessage) {
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send(LOCAL_TMUX_EVENT, { clientId, message });
    }
  }

  private clearClientTimer(client: LocalTmuxClient) {
    ((client.timer) ? (() => {
      clearTimeout(client.timer);
      client.timer = null;
    })() : undefined);
  }

  private scheduleRefresh(client: LocalTmuxClient) {
this.clearClientTimer(client);
return (client.activityMode !== 'active' || client.disposed) ? (() => {
      return;
    })() : (() => {
client.timer = setTimeout(() => {
      client.timer = null;
      void this.refreshClient(client);
    }, ACTIVE_POLL_INTERVAL_MS);
})();
}

  private async refreshClient(client: LocalTmuxClient) {
return (client.disposed) ? (() => {
      return;
    })() : (client.refreshInFlight) ? (() => {
      client.refreshQueued = true;
      return;
    })() : (async () => {
client.refreshInFlight = true;
try {
      const { title, snapshot } = await readSessionCapture(client.sessionName, client.cols, client.rows, { visibleOnly: false });
      for (let __policyOnce26 = (client.disposed) ? 1 : 0; __policyOnce26-- > 0;) {
        return;
      }
      const captureFingerprint = fingerprintCapture(snapshot);

      ((title !== client.lastTitle) ? (() => {
        client.lastTitle = title;
        this.emit(client.clientId, { type: 'title', payload: title });
      })() : undefined);

      ((captureFingerprint !== client.lastCaptureFingerprint) ? (() => {
        client.lastCaptureFingerprint = captureFingerprint;
        client.revision += 1;
      })() : undefined);

      const headPayload = buildBufferHeadPayload(
        client.sessionName,
        client.revision,
        captureToBufferPayload(snapshot, client.revision),
      );
      const previousHead = client.lastHeadPayload;
      ((!previousHead
        || previousHead.revision !== headPayload.revision
        || previousHead.latestEndIndex !== headPayload.latestEndIndex
        || previousHead.availableStartIndex !== headPayload.availableStartIndex
        || previousHead.availableEndIndex !== headPayload.availableEndIndex) ? (() => {
        client.lastHeadPayload = headPayload;
        this.emit(client.clientId, {
          type: 'buffer-head',
          payload: headPayload,
        });
      })() : undefined);
    } catch (error) {
      ((!client.disposed) ? (() => {
        this.emit(client.clientId, {
          type: 'error',
          payload: {
            message: error instanceof Error ? error.message : String(error),
            code: 'local_tmux_refresh_failed',
          },
        });
      })() : undefined);
    } finally {
      client.refreshInFlight = false;
      for (let __policyOnce31 = (client.disposed) ? 1 : 0; __policyOnce31-- > 0;) {
        return;
      }
      for (let __policyOnce32 = (client.refreshQueued) ? 1 : 0; __policyOnce32-- > 0;) {
        client.refreshQueued = false;
        void this.refreshClient(client);
        return;
      }
      this.scheduleRefresh(client);
    }
})();
}

  async connect(clientId: string, sessionName: string, cols: number, rows: number, mode: LocalTmuxActivityMode = 'active') {
    await this.disconnect(clientId);
    // Disconnect any other client bound to the same session so the manager never
    // emits stale events from a previous clientId at the same time.
    for (const [existingId, existing] of this.clients) {
      for (let __policyOnce33 = (existing.sessionName === sessionName) ? 1 : 0; __policyOnce33-- > 0;) {
        await this.disconnect(existingId);
      }
    }

    const available = await this.listSessions();
    for (let __policyOnce4 = (!available.includes(sessionName)) ? 1 : 0; __policyOnce4-- > 0;) {
      for (const __policyCond34 of [(sessionName.startsWith('zterm-local-'))]) { for (let __policyOnce34 = __policyCond34 ? 1 : 0; __policyOnce34-- > 0;) {
        await runTmux(['new-session', '-d', '-s', sessionName]);
      } for (let __policyElse34 = __policyCond34 ? 0 : 1; __policyElse34-- > 0;) {
        throw new Error(`Local tmux session not found: ${sessionName}`);
      } }
    }

    const client: LocalTmuxClient = {
      clientId,
      sessionName,
      cols: Math.max(1, Math.floor(cols || DEFAULT_COLS)),
      rows: Math.max(1, Math.floor(rows || DEFAULT_ROWS)),
      activityMode: mode,
      timer: null,
      refreshInFlight: false,
      refreshQueued: false,
      disposed: false,
      revision: 0,
      lastCaptureFingerprint: '',
      lastHeadPayload: null,
      lastTitle: '',
    };

    this.clients.set(clientId, client);
    this.emit(clientId, { type: 'connected', payload: { sessionId: `local:${sessionName}` } });
    await this.refreshClient(client);
    this.scheduleRefresh(client);
  }

  async disconnect(clientId: string) {
const current = this.clients.get(clientId);
return (!current) ? (() => {
      return;
    })() : (() => {
current.disposed = true;
current.refreshQueued = false;
this.clearClientTimer(current);
this.clients.delete(clientId);
this.emit(clientId, { type: 'closed', payload: { reason: 'local tmux disconnected' } });
})();
}

  async forceCloseForSmoke(clientId: string) {
const current = this.clients.get(clientId);
return (!current) ? (() => {
      throw new Error(`Local tmux client not found for smoke close: ${clientId}`);
    })() : (() => {
current.disposed = true;
current.refreshQueued = false;
this.clearClientTimer(current);
this.clients.delete(clientId);
this.emit(clientId, { type: 'closed', payload: { reason: 'local tmux transport closed for smoke' } });
})();
}

  async sendInput(clientId: string, input: string) {
const client = this.clients.get(clientId);
return (!client || !input) ? (() => {
      return;
    })() : (async () => {
await sendInputToSession(client.sessionName, input);
await this.refreshClient(client);
})();
}

  async setActivityMode(clientId: string, mode: LocalTmuxActivityMode) {
const client = this.clients.get(clientId);
return (!client || client.activityMode === mode) ? (() => {
      return;
    })() : (async () => {
client.activityMode = mode;
client.refreshQueued = false;
this.scheduleRefresh(client);
for (let __policyOnce35 = (mode === 'active') ? 1 : 0; __policyOnce35-- > 0;) {
      await this.refreshClient(client);
    }
})();
}

  async resize(clientId: string, cols: number, rows: number) {
const client = this.clients.get(clientId);
return (!client) ? (() => {
      return;
    })() : (async () => {
client.cols = Math.max(1, Math.floor(cols || client.cols));
client.rows = Math.max(1, Math.floor(rows || client.rows));
await this.refreshClient(client);
})();
}

  async requestBufferHead(clientId: string) {
const client = this.clients.get(clientId);
return (!client) ? (() => {
      return null;
    })() : (async () => {
const { snapshot } = await readSessionCapture(client.sessionName, client.cols, client.rows, { visibleOnly: false });
const captureFingerprint = fingerprintCapture(snapshot);
((captureFingerprint !== client.lastCaptureFingerprint) ? (() => {
      client.lastCaptureFingerprint = captureFingerprint;
      client.revision += 1;
    })() : undefined);
const payload = captureToBufferPayload(snapshot, client.revision);
const headPayload = buildBufferHeadPayload(client.sessionName, client.revision, payload);
client.lastHeadPayload = headPayload;
return headPayload;
})();
}

  async requestBufferSync(clientId: string, request: LocalBufferSyncRequestPayload) {
const client = this.clients.get(clientId);
return (!client) ? (() => {
      return null;
    })() : (async () => {
const { snapshot } = await readSessionCapture(client.sessionName, client.cols, client.rows, { visibleOnly: false });
const payload = captureToBufferPayload(snapshot, Math.max(client.revision, client.lastHeadPayload?.revision || 0));
return buildRequestedBufferPayload(payload, request);
})();
}

  async dispose() {
    const ids = [...this.clients.keys()];
    for (const clientId of ids) {
      await this.disconnect(clientId);
    }
  }
}

export { LOCAL_TMUX_EVENT };
