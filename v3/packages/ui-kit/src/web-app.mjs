/**
 * Orchestrator shell for zterm v3 full feature parity (zero-dependency pure ESM).
 *
 * Mounts all 9 modular panels into the flat `~/.agents/DESIGN.md` chrome:
 * - Connections (CRUD, Properties, QR/Link Share, Legacy Import, Relay Dir)
 * - Workspace (Multi-Tab SSE Terminal, Reading/Follow, Copy Mode, Width Lease,
 *              Session Drawer, Junction Lattice, PaneStage, QuickBar, Floating Snippets,
 *              Schedules, Files/Image Paste, Remote Window 3-layer overlay)
 * - Diagnostics & Settings (WASM ABI, Debug Events, Deliveries, Clipboard Hub,
 *                           Config Backup, Route Policy, Batched OTA)
 *
 * Zero Node builtins, zero DOM custom events, zero type erasure casts, zero JS policy fallback.
 */

import { tokensToCssVariables } from "./design-tokens.mjs";
import { createConnectionsPanel } from "./panels/connections-panel.mjs";
import { createDebugPanel } from "./panels/debug-panel.mjs";
import { createDrawerPanel } from "./panels/drawer-panel.mjs";
import { createFilesPanel } from "./panels/files-panel.mjs";
import { createQuickbarPanel } from "./panels/quickbar-panel.mjs";
import { createRemoteWindowPanel } from "./panels/remote-window-panel.mjs";
import { createSchedulePanel } from "./panels/schedule-panel.mjs";
import { createSettingsPanel } from "./panels/settings-panel.mjs";
import {
  DEFAULT_DAEMON_URL,
  MAC_STUDIO_PERSISTENT_URL,
  MAX_RTT_SAMPLES,
  STORAGE_KEYS,
  TRANSIENT_POLL_MS,
  computeLatencyStats,
  makeButton,
  makeEl,
  nextSseBackoffMs,
  normalizeUrl,
  readStorage,
  requestJson,
  writeStorage,
} from "./panels/shared.mjs";
import { createTerminalPanel } from "./panels/terminal-panel.mjs";
import { createTypedIntent } from "./slot-registry.mjs";
import { loadWebWasmBridge } from "./wasm-web.mjs";

const REQUIRED_CAPS = ["mux-v3", "typed-errors", "control-data-split"];

const VIEW_ID_MAP = new Map([
  ["connections", "view-connections"],
  ["workspace", "view-workspace"],
  ["diagnostics", "view-diagnostics"],
]);

const SUBPANEL_SLOT_MAP = new Map([
  ["terminal.file-browser", "files"],
  ["terminal.remote-window", "remote"],
  ["terminal.debug-console", "debug"],
  ["settings.update", "settings"],
  ["terminal.session-drawer", "drawer"],
]);

const ROUTE_PRIORITY_DEFAULT = "LAN -> UDP direct -> rtc-direct -> Tailscale -> rtc-relay";

function applyTheme(themeName) {
  const vars = tokensToCssVariables(themeName);
  const root = document.documentElement;
  root.style.colorScheme = themeName;
  for (const [k, v] of Object.entries(vars)) {
    root.style.setProperty(k, v);
  }
}

function normalizeSessionEntry(entry) {
  if (typeof entry === "string") {
    return { sessionName: entry, backend: "tmux" };
  }
  return {
    sessionName: String(entry?.sessionName ?? entry?.name ?? entry?.id ?? ""),
    backend: String(entry?.backend ?? "tmux"),
  };
}

function extractBufferLines(data) {
  if (Array.isArray(data?.lines)) {
    return data.lines.map((line) => String(line));
  }
  if (typeof data?.content === "string") {
    return data.content.split("\n");
  }
  return [];
}

function mountApp() {
  const root = document.getElementById("app");
  if (!root) {
    return;
  }

  const savedTheme = readStorage(STORAGE_KEYS.theme, "dark");
  const initialTheme = savedTheme === "light" ? "light" : "dark";
  applyTheme(initialTheme);

  const macStudioPreset = {
    id: "host-mac-studio-persistent",
    label: "Mac Studio Persistent v3",
    url: MAC_STUDIO_PERSISTENT_URL,
    kind: "tailscale",
    authMode: "token",
    terminalMode: "adaptive-phone",
    pinned: true,
    lastUsedAt: 3,
  };
  const storedHosts = readStorage(STORAGE_KEYS.savedHosts, null);
  const initialHosts = Array.isArray(storedHosts) && storedHosts.length > 0
    ? storedHosts.some((h) => normalizeUrl(h?.url) === MAC_STUDIO_PERSISTENT_URL)
      ? storedHosts
      : [...storedHosts, macStudioPreset]
    : [
        macStudioPreset,
        {
          id: "host-local",
          label: "Local Loopback Daemon",
          url: DEFAULT_DAEMON_URL,
          kind: "direct",
          authMode: "token",
          terminalMode: "adaptive-phone",
          pinned: true,
          lastUsedAt: 2,
        },
        {
          id: "host-ts",
          label: "Tailscale Host (Editable)",
          url: "http://100.64.0.10:18333",
          kind: "tailscale",
          authMode: "token",
          terminalMode: "adaptive-phone",
          pinned: false,
          lastUsedAt: 1,
        },
      ];

  const storedSnippets = readStorage(STORAGE_KEYS.snippets, null);
  const initialSnippets = Array.isArray(storedSnippets) && storedSnippets.length > 0
    ? storedSnippets
    : [
        { id: "sn-1", text: "ls -la" },
        { id: "sn-2", text: "git status --short" },
      ];

  const savedSelectedSession = readStorage(STORAGE_KEYS.selectedSession, "");
  const savedWidthMode = readStorage(STORAGE_KEYS.widthMode, "adaptive-phone");

  const state = {
    theme: initialTheme,
    activeView: "connections",
    activeSubpanel: "none",
    wasm: null,
    wasmError: null,
    daemonUrl: normalizeUrl(readStorage(STORAGE_KEYS.daemonUrl, DEFAULT_DAEMON_URL)),
    savedHosts: initialHosts,
    editingHostId: "",
    relayDirectory: [],
    connectionStatus: "disconnected",
    handshakeSummary: "not negotiated",
    sessions: [],
    openTabs: readStorage(STORAGE_KEYS.openTabs, []),
    selectedSession: typeof savedSelectedSession === "string" ? savedSelectedSession : "",
    drawerOpen: false,
    widthMode: savedWidthMode === "mirror-fixed" ? "mirror-fixed" : "adaptive-phone",
    bufferWrap: Boolean(readStorage(STORAGE_KEYS.bufferWrap, true)),
    followMode: "follow",
    copyMode: false,
    sseConnected: false,
    lastInputRttMs: null,
    inputRttSamples: [],
    inputRttStats: computeLatencyStats([]),
    bufferLines: [],
    bufferMeta: "rev=0 chunks=0",
    activeSlotId: "terminal.shell",
    lastIntentText: "none",
    focusCoord: "0:0",
    snippets: initialSnippets,
    snippetDrawerOpen: false,
    schedules: [],
    filesPath: "uploads",
    fileEntries: [],
    remoteCatalog: [],
    remoteWindowId: "",
    remoteWindowBounds: null,
    remoteScreenshotDataUrl: "",
    remoteStreamActive: false,
    remoteAbrTier: "auto",
    remoteGeneration: 0,
    remoteLastTouch: "none",
    clipboardItems: [],
    routePref: String(readStorage(STORAGE_KEYS.routePref, "auto")),
    routeVerdictText: `WASM route order: ${ROUTE_PRIORITY_DEFAULT}`,
    debugEvents: [],
    deliveries: [],
    deliveryStats: "total=0 dlq=0",
    transportClosedCount: 0,
    channelClosedCount: 0,
    bannerText: "",
    bannerIsError: false,
    intentSeq: 1,
    clientHolderId: `web-${Math.random().toString(36).slice(2, 8)}`,
  };

  let activeEventSource = null;
  let pollTimer = null;
  let sseRetryTimer = null;
  let sseBackoffAttempt = 0;

  function clearPollingTimer() {
    if (pollTimer !== null) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function clearRetryTimer() {
    if (sseRetryTimer !== null) {
      clearTimeout(sseRetryTimer);
      sseRetryTimer = null;
    }
  }

  function stopStream() {
    clearRetryTimer();
    clearPollingTimer();
    if (activeEventSource) {
      activeEventSource.close();
      activeEventSource = null;
    }
    sseBackoffAttempt = 0;
    state.sseConnected = false;
  }

  function openSseConnection(sessionName) {
    if (!sessionName || typeof EventSource !== "function") {
      startPollingFallback(sessionName);
      return;
    }
    try {
      const streamUrl = `${normalizeUrl(state.daemonUrl)}/v1/sessions/${encodeURIComponent(sessionName)}/stream`;
      const es = new EventSource(streamUrl);
      activeEventSource = es;
      es.onopen = () => {
        if (activeEventSource !== es) {
          return;
        }
        sseBackoffAttempt = 0;
        clearRetryTimer();
        clearPollingTimer();
        state.sseConnected = true;
        terminalPanel.render();
      };
      es.onmessage = (ev) => {
        try {
          const payload = JSON.parse(String(ev.data ?? "{}"));
          applyBufferPayload(sessionName, payload);
        } catch (err) {
          console.warn("zterm-v3 SSE parse error", err);
        }
      };
      es.addEventListener?.("buffer-sync", (ev) => {
        try {
          applyBufferPayload(sessionName, JSON.parse(String(ev.data ?? "{}")));
        } catch (err) {
          console.warn("zterm-v3 SSE buffer-sync parse error", err);
        }
      });
      es.addEventListener?.("buffer-head", (ev) => {
        try {
          const head = JSON.parse(String(ev.data ?? "{}"));
          const rttSuffix = state.inputRttStats.lastMs !== null ? ` rtt=${state.inputRttStats.lastMs}ms` : "";
          state.bufferMeta = `session=${sessionName} rev=${head.revision ?? 0} ${head.cols ?? 80}x${head.rows ?? 24} mode=${state.widthMode}${rttSuffix}`;
          terminalPanel.render();
        } catch (err) {
          console.warn("zterm-v3 SSE buffer-head parse error", err);
        }
      });
      es.onerror = () => {
        if (activeEventSource !== es) {
          return;
        }
        state.transportClosedCount += 1;
        es.close();
        activeEventSource = null;
        state.sseConnected = false;
        startPollingFallback(sessionName);
        scheduleSseReconnect(sessionName);
        renderAll();
      };
    } catch (err) {
      console.warn("zterm-v3 EventSource unavailable, using poll fallback", err);
      startPollingFallback(sessionName);
      scheduleSseReconnect(sessionName);
    }
  }

  function scheduleSseReconnect(sessionName) {
    if (sseRetryTimer !== null || typeof setTimeout !== "function") {
      return;
    }
    const delayMs = nextSseBackoffMs(sseBackoffAttempt);
    sseBackoffAttempt += 1;
    sseRetryTimer = setTimeout(() => {
      sseRetryTimer = null;
      if (state.selectedSession === sessionName && !state.sseConnected) {
        openSseConnection(sessionName);
      }
    }, delayMs);
  }

  function startSessionStream(sessionName) {
    stopStream();
    if (!sessionName) {
      return;
    }
    openSseConnection(sessionName);
  }

  function startPollingFallback(sessionName) {
    if (pollTimer !== null || typeof setInterval !== "function") {
      return;
    }
    pollTimer = setInterval(() => {
      if (state.activeView === "workspace" && state.selectedSession === sessionName && !state.sseConnected) {
        void loadBuffer(sessionName);
      }
    }, TRANSIENT_POLL_MS);
  }

  function nowMonoMs() {
    return typeof performance !== "undefined" && typeof performance.now === "function"
      ? performance.now()
      : Date.now();
  }

  function recordInputRtt(rttMs) {
    const rounded = Math.round(Math.max(0, rttMs) * 10) / 10;
    state.lastInputRttMs = rounded;
    state.inputRttSamples = [...state.inputRttSamples.slice(-(MAX_RTT_SAMPLES - 1)), rounded];
    state.inputRttStats = computeLatencyStats(state.inputRttSamples);
  }

  function formatBufferMeta(sessionName, rev, chunks, cols, rows) {
    const rttSuffix = state.inputRttStats.count > 0
      ? ` rtt=${state.inputRttStats.lastMs}ms p50=${state.inputRttStats.p50Ms}ms p95=${state.inputRttStats.p95Ms}ms`
      : "";
    return `session=${sessionName} rev=${rev} chunks=${chunks} ${cols}x${rows} mode=${state.widthMode}${rttSuffix}`;
  }

  function applyBufferPayload(sessionName, data) {
    if (Array.isArray(data?.lines) || typeof data?.content === "string") {
      state.bufferLines = extractBufferLines(data);
    }
    const rev = data?.revision ?? data?.head?.revision ?? 0;
    const chunks = data?.frameChunkCount ?? data?.sync?.frameChunkCount ?? 1;
    const cols = data?.cols ?? data?.head?.cols ?? 80;
    const rows = data?.rows ?? data?.head?.rows ?? 24;
    state.bufferMeta = formatBufferMeta(sessionName, rev, chunks, cols, rows);
    terminalPanel.render();
  }

  function setBanner(text, isError = false) {
    state.bannerText = text;
    state.bannerIsError = isError;
    renderBanner();
  }

  function recordIntent(slotId, intentType, payload = {}) {
    const intent = createTypedIntent(slotId, intentType, payload, { seq: state.intentSeq });
    state.intentSeq += 1;
    state.activeSlotId = slotId;
    state.lastIntentText = `${intent.intentType} @ ${intent.slotId} (#${intent.seq})`;
    return intent;
  }

  async function api(path, options = {}) {
    return requestJson(state.daemonUrl, path, options);
  }

  async function loadWasm() {
    state.wasmError = null;
    try {
      state.wasm = await loadWebWasmBridge("./zterm_v3_abi_wasm.wasm");
      if (!state.bannerIsError) {
        setBanner(`WASM ready: abi=v${state.wasm.abiVersion}, imports=${state.wasm.importsCount}`, false);
      }
    } catch (err) {
      state.wasm = null;
      state.wasmError = err instanceof Error ? err.message : String(err);
      setBanner(`WASM fail-closed: ${state.wasmError}`, true);
    }
    renderAll();
  }

  async function refreshSessions() {
    try {
      const data = await api("/v1/sessions");
      const raw = Array.isArray(data?.sessions) ? data.sessions : [];
      state.sessions = raw.map(normalizeSessionEntry).filter((s) => s.sessionName.length > 0);
      if (!state.selectedSession && state.sessions.length > 0) {
        state.selectedSession = state.sessions[0].sessionName;
        writeStorage(STORAGE_KEYS.selectedSession, state.selectedSession);
      }
      renderAll();
    } catch (err) {
      setBanner(`Sessions refresh failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function connectDaemon(rawUrl) {
    state.daemonUrl = normalizeUrl(rawUrl ?? state.daemonUrl);
    writeStorage(STORAGE_KEYS.daemonUrl, state.daemonUrl);
    try {
      const handshake = await api("/v1/handshake", {
        method: "POST",
        body: {
          protocolMajor: 3,
          rexApiRevision: 24,
          clientInstanceId: state.clientHolderId,
          capabilities: REQUIRED_CAPS,
        },
      });
      state.connectionStatus = handshake?.outcome === "accept" ? "connected" : "rejected";
      const major = handshake?.payload?.protocolMajor ?? "?";
      const rex = handshake?.payload?.rexApiRevision ?? "?";
      state.handshakeSummary = `${handshake?.outcome ?? "unknown"} (proto=${major}, rex=${rex})`;
      await refreshSessions();
      if (state.selectedSession) {
        await loadBuffer(state.selectedSession);
      }
      setBanner(`Connected to ${state.daemonUrl} (${state.handshakeSummary})`, false);
    } catch (err) {
      state.connectionStatus = "error";
      state.transportClosedCount += 1;
      state.handshakeSummary = err instanceof Error ? err.message : String(err);
      setBanner(`Daemon connect failed: ${state.handshakeSummary}`, true);
    }
    renderAll();
  }

  async function fetchRelayDirectory() {
    try {
      const data = await api("/v1/directory");
      state.relayDirectory = Array.isArray(data?.entries)
        ? data.entries
        : Array.isArray(data?.peers)
          ? data.peers
          : [];
      settingsPanel.render();
      connectionsPanel.render();
    } catch (err) {
      setBanner(`Relay directory unavailable: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  function ensureTab(sessionName) {
    if (!sessionName) {
      return;
    }
    if (!state.openTabs.some((t) => t.id === sessionName)) {
      state.openTabs = [...state.openTabs, { id: sessionName, title: sessionName }];
      writeStorage(STORAGE_KEYS.openTabs, state.openTabs);
    }
  }

  async function openSessionTab(sessionName) {
    const target = String(sessionName ?? "").trim();
    if (!target) {
      return;
    }
    ensureTab(target);
    state.selectedSession = target;
    writeStorage(STORAGE_KEYS.selectedSession, target);
    state.activeView = "workspace";
    renderAll();
    await loadBuffer(target);
    startSessionStream(target);
  }

  async function closeLocalTab(sessionName) {
    const target = String(sessionName ?? "").trim();
    state.openTabs = state.openTabs.filter((t) => t.id !== target);
    writeStorage(STORAGE_KEYS.openTabs, state.openTabs);
    try {
      await api(`/v1/sessions/${encodeURIComponent(target)}/detach`, { method: "POST", body: {} });
      state.channelClosedCount += 1;
    } catch (err) {
      console.warn("zterm-v3 detach request failed", err);
    }
    if (state.selectedSession === target) {
      stopStream();
      state.selectedSession = state.openTabs[0]?.id ?? "";
      writeStorage(STORAGE_KEYS.selectedSession, state.selectedSession);
      state.bufferLines = [];
      state.bufferMeta = "rev=0 chunks=0";
    }
    renderAll();
  }

  async function createOrOpenSession(name) {
    const target = String(name ?? "").trim();
    if (!target) {
      setBanner("Enter a session name first.", true);
      return;
    }
    try {
      await api("/v1/sessions", { method: "POST", body: { name: target, cols: 80, rows: 24 } });
      recordIntent("terminal.shell", "open-session", { session: target });
      await refreshSessions();
      await openSessionTab(target);
      setBanner(`Session "${target}" active.`, false);
    } catch (err) {
      setBanner(`Session open failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function renameActiveSession(newName) {
    const current = state.selectedSession;
    if (!current || !newName) {
      setBanner("Select a session and enter a new name.", true);
      return;
    }
    try {
      await api(`/v1/sessions/${encodeURIComponent(current)}/rename`, {
        method: "POST",
        body: { newName },
      });
      state.openTabs = state.openTabs.map((t) => (t.id === current ? { id: newName, title: newName } : t));
      writeStorage(STORAGE_KEYS.openTabs, state.openTabs);
      state.selectedSession = newName;
      writeStorage(STORAGE_KEYS.selectedSession, newName);
      await refreshSessions();
      await loadBuffer(newName);
      setBanner(`Renamed "${current}" -> "${newName}".`, false);
    } catch (err) {
      setBanner(`Rename failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function loadBuffer(sessionName) {
    const target = String(sessionName || state.selectedSession).trim();
    if (!target) {
      return;
    }
    try {
      const data = await api(`/v1/sessions/${encodeURIComponent(target)}/buffer`);
      applyBufferPayload(target, data);
    } catch (err) {
      setBanner(`Buffer load failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function sendCommand(text) {
    const target = state.selectedSession;
    if (!target || String(text ?? "").length === 0) {
      setBanner("Select a session and enter a command.", true);
      return;
    }
    const startedMs = nowMonoMs();
    try {
      const res = await api(`/v1/sessions/${encodeURIComponent(target)}/input`, {
        method: "POST",
        body: { data: `${text}\n`, includeBuffer: true },
      });
      recordInputRtt(nowMonoMs() - startedMs);
      if (res?.buffer && typeof res.buffer === "object") {
        applyBufferPayload(target, res.buffer);
      } else {
        await loadBuffer(target);
      }
      debugPanel.render();
      setBanner(`Sent command to "${target}" (${state.lastInputRttMs}ms).`, false);
    } catch (err) {
      setBanner(`Command send failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function sendQuickKey(key) {
    const target = state.selectedSession;
    if (!target) {
      setBanner("Select a session first.", true);
      return;
    }
    const startedMs = nowMonoMs();
    try {
      const res = await api(`/v1/sessions/${encodeURIComponent(target)}/keys`, {
        method: "POST",
        body: { key, includeBuffer: true },
      });
      recordInputRtt(nowMonoMs() - startedMs);
      recordIntent("terminal.quickbar", "send-key-combo", { key, session: target });
      if (res?.buffer && typeof res.buffer === "object") {
        applyBufferPayload(target, res.buffer);
      } else {
        await loadBuffer(target);
      }
      debugPanel.render();
    } catch (err) {
      setBanner(`Key "${key}" failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function setWidthMode(mode) {
    state.widthMode = mode === "mirror-fixed" ? "mirror-fixed" : "adaptive-phone";
    writeStorage(STORAGE_KEYS.widthMode, state.widthMode);
    terminalPanel.render();
    if (!state.selectedSession) {
      return;
    }
    try {
      const approxCols = Math.max(40, Math.min(160, Math.floor((window.innerWidth || 390) / 8)));
      await api(`/v1/sessions/${encodeURIComponent(state.selectedSession)}/width-lease`, {
        method: "POST",
        body: {
          holderId: state.clientHolderId,
          mode: state.widthMode,
          cols: approxCols,
          nowMs: Date.now(),
          release: false,
        },
      });
      await loadBuffer(state.selectedSession);
    } catch (err) {
      setBanner(`Width lease failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function refreshSchedules() {
    try {
      const data = await api("/v1/schedules");
      state.schedules = Array.isArray(data?.schedules) ? data.schedules : [];
      schedulePanel.render();
    } catch (err) {
      setBanner(`Schedules fetch failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function createSchedule(payload) {
    try {
      await api("/v1/schedules", { method: "POST", body: payload });
      await refreshSchedules();
      setBanner("Schedule created.", false);
    } catch (err) {
      setBanner(`Schedule create failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function toggleSchedule(id) {
    try {
      await api(`/v1/schedules/${encodeURIComponent(id)}/toggle`, { method: "POST", body: {} });
      await refreshSchedules();
    } catch (err) {
      setBanner(`Schedule toggle failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function deleteSchedule(id) {
    try {
      await api(`/v1/schedules/${encodeURIComponent(id)}`, { method: "DELETE" });
      await refreshSchedules();
    } catch (err) {
      setBanner(`Schedule delete failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function listFiles(path) {
    const raw = String(path || "uploads").trim();
    const rel = !raw || raw === "." ? "uploads" : raw;
    try {
      const data = await api(`/v1/files/list?path=${encodeURIComponent(rel)}`);
      state.filesPath = data?.path ?? rel;
      state.fileEntries = Array.isArray(data?.entries) ? data.entries : [];
      filesPanel.render();
    } catch (err) {
      setBanner(`File list failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function downloadFilePreview(relPath) {
    try {
      return await api(`/v1/files/download?path=${encodeURIComponent(relPath)}`);
    } catch (err) {
      setBanner(`Download preview failed: ${err instanceof Error ? err.message : String(err)}`, true);
      return { text: "" };
    }
  }

  async function refreshRemoteCatalog() {
    try {
      const data = await api("/v1/remote-window/catalog");
      state.remoteCatalog = Array.isArray(data?.windows) ? data.windows : [];
      if (!state.remoteWindowId && state.remoteCatalog.length > 0) {
        const first = state.remoteCatalog[0];
        state.remoteWindowId = String(first.windowId ?? first.id ?? "");
        state.remoteWindowBounds = first.windowBounds ?? first.bounds ?? null;
      }
      remotePanel.render();
    } catch (err) {
      setBanner(`Remote catalog failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function captureRemoteScreenshot() {
    const id = state.remoteWindowId;
    if (!id) {
      await refreshRemoteCatalog();
      if (!state.remoteWindowId) {
        return;
      }
    }
    try {
      const data = await api(`/v1/remote-window/screenshot?windowId=${encodeURIComponent(state.remoteWindowId)}`);
      state.remoteWindowBounds = data?.windowBounds ?? state.remoteWindowBounds;
      if (data?.pngBase64) {
        state.remoteScreenshotDataUrl = `data:image/png;base64,${data.pngBase64}`;
      }
      remotePanel.render();
    } catch (err) {
      setBanner(`Screenshot failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function startRemoteStream() {
    try {
      const data = await api("/v1/remote-window/stream/start", {
        method: "POST",
        body: { windowId: state.remoteWindowId, abrTier: state.remoteAbrTier },
      });
      state.remoteStreamActive = true;
      state.remoteGeneration = Number(data?.generation ?? state.remoteGeneration + 1);
      await captureRemoteScreenshot();
      remotePanel.render();
    } catch (err) {
      setBanner(`Remote stream start failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function stopRemoteStream() {
    try {
      await api("/v1/remote-window/stream/stop", {
        method: "POST",
        body: { windowId: state.remoteWindowId, generation: state.remoteGeneration },
      });
      state.remoteStreamActive = false;
      remotePanel.render();
    } catch (err) {
      setBanner(`Remote stream stop failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function sendRemoteTouch(normX, normY) {
    if (!state.remoteWindowId || !state.remoteWindowBounds) {
      setBanner("Select a remote window and capture a preview frame first.", true);
      return;
    }
    try {
      await api("/v1/remote-window/input", {
        method: "POST",
        body: {
          windowId: state.remoteWindowId,
          generation: state.remoteGeneration,
          normX,
          normY,
          liveBoundsFresh: true,
          windowBounds: state.remoteWindowBounds,
        },
      });
      state.remoteLastTouch = `${normX},${normY}`;
      recordIntent("terminal.remote-window", "pointer-norm-input", { normX, normY });
      remotePanel.render();
    } catch (err) {
      setBanner(`Remote touch failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function refreshClipboard() {
    try {
      const data = await api("/v1/clipboard");
      state.clipboardItems = Array.isArray(data?.entries)
        ? data.entries
        : Array.isArray(data?.items)
          ? data.items
          : [];
      settingsPanel.render();
    } catch (err) {
      setBanner(`Clipboard fetch failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function pushClipboard(text) {
    try {
      await api("/v1/clipboard", {
        method: "POST",
        body: { marker: `clip-${Date.now()}`, text },
      });
      await refreshClipboard();
      setBanner("Clipboard synced.", false);
    } catch (err) {
      setBanner(`Clipboard push failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function refreshDebugEvents() {
    try {
      const data = await api("/v1/debug/events");
      state.debugEvents = Array.isArray(data?.events) ? data.events : [];
      debugPanel.render();
    } catch (err) {
      setBanner(`Debug events fetch failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function refreshDeliveries() {
    try {
      const data = await api("/api/v1/deliveries");
      state.deliveries = Array.isArray(data?.deliveries) ? data.deliveries : [];
      state.deliveryStats = `total=${data?.totalCount ?? state.deliveries.length} dlq=${data?.dlqCount ?? 0}`;
      debugPanel.render();
    } catch (err) {
      setBanner(`Deliveries fetch failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function sendDelivery(clientRequestId, payload) {
    try {
      await api("/api/v1/deliveries", { method: "POST", body: { clientRequestId, payload } });
      await refreshDeliveries();
      setBanner(`Delivery "${clientRequestId}" queued.`, false);
    } catch (err) {
      setBanner(`Delivery send failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  const ROUTE_TIER_ORDER = Object.freeze([
    ["lan", 1, 10],
    ["udp-direct", 2, 20],
    ["rtc-direct", 3, 30],
    ["tailscale", 4, 40],
    ["rtc-relay", 5, 60],
  ]);

  function setRoutePreference(pref) {
    state.routePref = pref;
    writeStorage(STORAGE_KEYS.routePref, pref);
    if (state.wasm && typeof state.wasm.selectBestIceRoute === "function") {
      try {
        const candidates = ROUTE_TIER_ORDER.map(([tier, id, cost]) => ({
          candidate_id: id,
          tier_order: id,
          sample_cost: cost,
          enabled: pref === "auto" || pref === tier,
        }));
        const res = state.wasm.selectBestIceRoute({
          endpoint_url: state.daemonUrl,
          candidates,
        });
        state.routeVerdictText = `WASM route: ${res.selected_tier ?? "none"} (cost=${res.smoothed_cost}, feasible=${res.feasible_count})`;
      } catch (err) {
        state.routeVerdictText = `WASM route eval error: ${err instanceof Error ? err.message : String(err)}`;
      }
    } else {
      state.routeVerdictText = `Route preference: ${pref} (WASM offline)`;
    }
    settingsPanel.render();
  }

  const ctx = {
    state,
    api,
    setBanner,
    recordIntent,
    loadWasm,
    connectDaemon,
    refreshSessions,
    fetchRelayDirectory,
    openSessionTab,
    closeLocalTab,
    createOrOpenSession,
    renameActiveSession,
    loadBuffer,
    sendCommand,
    sendQuickKey,
    setWidthMode,
    refreshSchedules,
    createSchedule,
    toggleSchedule,
    deleteSchedule,
    listFiles,
    downloadFilePreview,
    refreshRemoteCatalog,
    captureRemoteScreenshot,
    startRemoteStream,
    stopRemoteStream,
    sendRemoteTouch,
    refreshClipboard,
    pushClipboard,
    refreshDebugEvents,
    refreshDeliveries,
    sendDelivery,
    setRoutePreference,
    toggleTheme: () => {
      state.theme = state.theme === "dark" ? "light" : "dark";
      applyTheme(state.theme);
      writeStorage(STORAGE_KEYS.theme, state.theme);
      renderNav();
    },
    toggleDrawer: () => {
      state.drawerOpen = !state.drawerOpen;
      drawerPanel.render();
    },
    toggleBufferWrap: () => {
      state.bufferWrap = !state.bufferWrap;
      writeStorage(STORAGE_KEYS.bufferWrap, state.bufferWrap);
      terminalPanel.render();
    },
    setFollowMode: (mode) => {
      const requested = mode === "reading" ? "reading" : "follow";
      if (state.wasm && typeof state.wasm.stepScroll === "function") {
        try {
          const eventName = requested === "reading" ? "user-scroll-up" : "user-jump-bottom";
          const total = Math.max(1, state.bufferLines.length);
          const out = state.wasm.stepScroll({
            current_mode: state.followMode,
            event: eventName,
            total_lines: total,
            visible_rows: 24,
            current_bottom_index: total - 1,
            reading_anchor_index: Math.max(0, total - 24),
          });
          state.followMode = out.next_mode === "reading" ? "reading" : "follow";
        } catch (err) {
          console.warn("zterm-v3 stepScroll failed", err);
          state.followMode = requested;
        }
      } else {
        state.followMode = requested;
      }
      terminalPanel.render();
    },
    upsertHost: (host) => {
      const idx = state.savedHosts.findIndex((h) => h.id === host.id || normalizeUrl(h.url) === normalizeUrl(host.url));
      state.savedHosts = idx >= 0
        ? state.savedHosts.map((h, i) => (i === idx ? { ...h, ...host } : h))
        : [...state.savedHosts, host];
      writeStorage(STORAGE_KEYS.savedHosts, state.savedHosts);
      connectionsPanel.render();
    },
    deleteHost: (id) => {
      state.savedHosts = state.savedHosts.filter((h) => h.id !== id);
      writeStorage(STORAGE_KEYS.savedHosts, state.savedHosts);
      connectionsPanel.render();
    },
    togglePinHost: (id) => {
      state.savedHosts = state.savedHosts.map((h) => (h.id === id ? { ...h, pinned: !h.pinned } : h));
      writeStorage(STORAGE_KEYS.savedHosts, state.savedHosts);
      connectionsPanel.render();
    },
    touchHost: (id) => {
      state.savedHosts = state.savedHosts.map((h) => (h.id === id ? { ...h, lastUsedAt: Date.now() } : h));
      writeStorage(STORAGE_KEYS.savedHosts, state.savedHosts);
    },
    addSnippet: (text) => {
      state.snippets = [...state.snippets, { id: `sn-${Date.now()}`, text }];
      writeStorage(STORAGE_KEYS.snippets, state.snippets);
      quickbarPanel.render();
    },
    deleteSnippet: (id) => {
      state.snippets = state.snippets.filter((s) => s.id !== id);
      writeStorage(STORAGE_KEYS.snippets, state.snippets);
      quickbarPanel.render();
    },
    moveSnippet: (idx, delta) => {
      const nextIdx = idx + delta;
      if (nextIdx < 0 || nextIdx >= state.snippets.length) {
        return;
      }
      const copy = [...state.snippets];
      const [item] = copy.splice(idx, 1);
      copy.splice(nextIdx, 0, item);
      state.snippets = copy;
      writeStorage(STORAGE_KEYS.snippets, state.snippets);
      quickbarPanel.render();
    },
    exportConfigJson: () =>
      JSON.stringify(
        {
          schemaVersion: 3,
          theme: state.theme,
          daemonUrl: state.daemonUrl,
          routePref: state.routePref,
          savedHosts: state.savedHosts,
          snippets: state.snippets,
        },
        null,
        2,
      ),
    importConfigJson: (raw) => {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.savedHosts)) {
          state.savedHosts = parsed.savedHosts;
          writeStorage(STORAGE_KEYS.savedHosts, state.savedHosts);
        }
        if (Array.isArray(parsed.snippets)) {
          state.snippets = parsed.snippets;
          writeStorage(STORAGE_KEYS.snippets, state.snippets);
        }
        if (parsed.theme === "light" || parsed.theme === "dark") {
          state.theme = parsed.theme;
          applyTheme(state.theme);
          writeStorage(STORAGE_KEYS.theme, state.theme);
        }
        if (typeof parsed.routePref === "string") {
          setRoutePreference(parsed.routePref);
        }
        renderAll();
        setBanner("Imported config backup JSON.", false);
      } catch (err) {
        setBanner(`Config import failed: ${String(err)}`, true);
      }
    },
    focusCommandInput: () => {
      state.activeView = "workspace";
      renderAll();
      terminalPanel.focusCommandInput();
    },
    activateSlot: (slotId) => {
      const mapped = SUBPANEL_SLOT_MAP.get(slotId) ?? "none";
      if (mapped === "drawer") {
        state.activeView = "workspace";
        state.drawerOpen = true;
      } else if (mapped === "debug" || mapped === "settings") {
        state.activeView = "diagnostics";
        state.activeSubpanel = mapped;
      } else if (mapped === "files" || mapped === "remote") {
        state.activeView = "workspace";
        state.activeSubpanel = state.activeSubpanel === mapped ? "none" : mapped;
        if (mapped === "files") {
          void listFiles(state.filesPath);
        } else if (mapped === "remote") {
          void refreshRemoteCatalog();
        }
      }
      renderAll();
    },
  };

  // ---- Build Panels & Chrome ----
  const topbar = makeEl("header", "zt-topbar");
  const brand = makeEl("span", "zt-brand", "zterm v3");
  const nav = makeEl("nav", "zt-nav");
  nav.setAttribute("role", "tablist");
  const navButtons = new Map();
  for (const [viewKey, label] of [
    ["connections", "Connections"],
    ["workspace", "Workspace"],
    ["diagnostics", "Diagnostics"],
  ]) {
    const btn = makeButton(label, "zt-btn zt-btn-nav", `nav-${viewKey}`, () => {
      state.activeView = viewKey;
      renderAll();
    });
    btn.setAttribute("role", "tab");
    navButtons.set(viewKey, btn);
    nav.append(btn);
  }
  const themeBtn = makeButton("Light", "zt-btn zt-btn-compact", "theme-toggle-btn", () => {
    ctx.toggleTheme();
  });
  topbar.append(brand, nav, themeBtn);

  const bannerEl = makeEl("div", "zt-banner zt-hidden");
  bannerEl.id = "status-banner";
  bannerEl.setAttribute("role", "status");

  const connectionsPanel = createConnectionsPanel(ctx);
  const terminalPanel = createTerminalPanel(ctx);
  const drawerPanel = createDrawerPanel(ctx);
  const quickbarPanel = createQuickbarPanel(ctx);
  const schedulePanel = createSchedulePanel(ctx);
  const filesPanel = createFilesPanel(ctx);
  const remotePanel = createRemoteWindowPanel(ctx);
  const settingsPanel = createSettingsPanel(ctx);
  const debugPanel = createDebugPanel(ctx);

  // Workspace view & sub-panel switcher row
  const viewWorkspace = makeEl("section", "zt-list zt-hidden");
  viewWorkspace.id = "view-workspace";
  const wsSwitchRow = makeEl("div", "zt-row zt-row-wrap");
  const subBtns = new Map();
  for (const [key, label] of [
    ["none", "Terminal"],
    ["schedule", "Schedules"],
    ["files", "Files"],
    ["remote", "Remote"],
  ]) {
    const btn = makeButton(label, "zt-btn zt-btn-compact zt-btn-toggle", `ws-tab-${key}`, () => {
      state.activeSubpanel = key;
      if (key === "schedule") {
        void refreshSchedules();
      } else if (key === "files") {
        void listFiles(state.filesPath);
      } else if (key === "remote") {
        void refreshRemoteCatalog();
      }
      renderWorkspace();
    });
    subBtns.set(key, btn);
    wsSwitchRow.append(btn);
  }
  viewWorkspace.append(
    wsSwitchRow,
    terminalPanel.element,
    schedulePanel.element,
    filesPanel.element,
    remotePanel.element,
    drawerPanel.element,
  );

  // Diagnostics & Settings view
  const viewDiagnostics = makeEl("section", "zt-list zt-hidden");
  viewDiagnostics.id = "view-diagnostics";
  viewDiagnostics.append(debugPanel.element, settingsPanel.element);

  const main = makeEl("main", "zt-main");
  main.append(connectionsPanel.element, viewWorkspace, viewDiagnostics);
  root.replaceChildren(topbar, bannerEl, main, quickbarPanel.element);

  function renderBanner() {
    if (!state.bannerText) {
      bannerEl.className = "zt-banner zt-hidden";
      bannerEl.textContent = "";
      return;
    }
    bannerEl.className = state.bannerIsError
      ? "zt-banner zt-banner-danger"
      : "zt-banner zt-banner-ok";
    bannerEl.textContent = state.bannerText;
  }

  function renderNav() {
    for (const [viewKey, btn] of navButtons.entries()) {
      btn.setAttribute("aria-selected", String(state.activeView === viewKey));
    }
    for (const [viewKey, elementId] of VIEW_ID_MAP.entries()) {
      const el = document.getElementById(elementId);
      if (el) {
        el.classList.toggle("zt-hidden", state.activeView !== viewKey);
      }
    }
    themeBtn.textContent = state.theme === "dark" ? "Light" : "Dark";
    quickbarPanel.render();
  }

  function renderWorkspace() {
    const sub = state.activeSubpanel;
    for (const [key, btn] of subBtns.entries()) {
      btn.setAttribute("aria-pressed", String(sub === key || (sub === "debug" && key === "none") || (sub === "settings" && key === "none")));
    }
    schedulePanel.element.classList.toggle("zt-hidden", sub !== "schedule");
    filesPanel.element.classList.toggle("zt-hidden", sub !== "files");
    remotePanel.element.classList.toggle("zt-hidden", sub !== "remote");
    terminalPanel.render();
    drawerPanel.render();
    schedulePanel.render();
    filesPanel.render();
    remotePanel.render();
    quickbarPanel.render();
  }

  function renderAll() {
    renderBanner();
    renderNav();
    connectionsPanel.render();
    renderWorkspace();
    debugPanel.render();
    settingsPanel.render();
  }

  renderAll();
  void loadWasm();
}

if (typeof document !== "undefined") {
  mountApp();
}
