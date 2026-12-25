import type { RemoteWindowStreamTargetManifest, Session, SessionBufferState } from "../lib/types";

export type TestSession = Session & {
  buffer: SessionBufferState;
  daemonHeadRevision?: number;
  daemonHeadEndIndex?: number;
};

const EMPTY_BUFFER: SessionBufferState = {
  lines: [],
  gapRanges: [],
  startIndex: 0,
  endIndex: 0,
  bufferHeadStartIndex: 0,
  bufferTailEndIndex: 0,
  cols: 80,
  rows: 24,
  cursorKeysApp: false,
  cursor: null,
  updateKind: "replace",
  revision: 1,
};

export function makeSession(
  id: string,
  overrides: Partial<TestSession> = {},
): TestSession {
  return {
    id,
    hostId: `host-${id}`,
    connectionName: `conn-${id}`,
    bridgeHost: "100.127.23.27",
    bridgePort: 3333,
    sessionName: `tmux-${id}`,
    title: `tab-${id}`,
    ws: null,
    state: "connected",
    hasUnread: false,
    createdAt: 1,
    ...overrides,
    buffer: { ...EMPTY_BUFFER, ...(overrides.buffer ?? {}) },
  };
}

export function makeRemoteWindowTarget(): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: "app-1",
    videoTarget: {
      kind: "app-window",
      appBundleId: "com.apple.TextEdit",
      pid: 123,
      windowId: "window-1",
      title: "TextEdit",
      windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
      cropRectTopLeftPx: { x: 10, y: 40, width: 800, height: 560 },
    },
    inputTarget: { kind: "app-window" },
    streamMode: "interactive",
    focusPolicy: "bring-to-focus",
    inputRoute: "os-event",
    capture: {
      source: "ScreenCaptureKit",
      coordinateSpace: "macos-top-left-px",
      scale: 1,
      createdAt: "2026-07-19T00:00:00.000Z",
    },
  };
}
