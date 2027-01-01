/**
 * Runnable zero-dependency shared 3-view shell for Browser, Android WebView,
 * and Electron hosts.
 *
 * Strictly obeys `~/.agents/DESIGN.md` (flat neutral surfaces, zero shadows,
 * zero gradients, compact spacing, crisp typography).
 * Fails closed if zero-import `zterm_v3_abi_wasm.wasm` is unavailable.
 */

import { tokensToCssVariables } from "./design-tokens.mjs";
import { CANONICAL_SLOT_IDS, createTypedIntent } from "./slot-registry.mjs";
import { loadWebWasmBridge } from "./wasm-web.mjs";

const DEFAULT_DAEMON_URL = "http://127.0.0.1:18333";
const SAVED_HOSTS_KEY = "zterm.v3.savedHosts";
const ACTIVE_DAEMON_KEY = "zterm.v3.daemonUrl";
const THEME_KEY = "zterm.v3.theme";
const REQUIRED_CAPS = ["mux-v3", "typed-errors", "control-data-split"];

const OTA_BATCHES = Object.freeze([
  Object.freeze({ id: "Batch 0", label: "Emulator L5 Required", status: "active", tone: "warning" }),
  Object.freeze({ id: "Batch 1", label: "Daemon / CLI / Relay Cutover", status: "queued", tone: "info" }),
  Object.freeze({ id: "Batch 2", label: "Android Canary OTA (.1 rollback)", status: "gated", tone: "neutral" }),
  Object.freeze({ id: "Batch 3", label: "Desktop Mac Signed & Win Packages", status: "gated", tone: "neutral" }),
  Object.freeze({ id: "Batch 4", label: "Phase 2 iOS/Harmony & Legacy Delete", status: "gated", tone: "neutral" }),
]);

const INITIAL_LATTICE = Object.freeze([
  Object.freeze({ col: 0, row: 0, hasSession: false, stale: false, edgeTap: false }),
  Object.freeze({ col: 1, row: 0, hasSession: true, stale: true, edgeTap: false }),
  Object.freeze({ col: 2, row: 0, hasSession: true, stale: false, edgeTap: true }),
  Object.freeze({ col: 3, row: 0, hasSession: true, stale: false, edgeTap: false }),
]);

const BADGE_CLASS_TABLE = new Map([
  ["success", "zt-badge zt-badge-success"],
  ["warning", "zt-badge zt-badge-warning"],
  ["danger", "zt-badge zt-badge-danger"],
  ["info", "zt-badge zt-badge-info"],
  ["neutral", "zt-badge"],
]);

const VIEW_ID_TABLE = new Map([
  ["connections", "view-connections"],
  ["workspace", "view-workspace"],
  ["diagnostics", "view-diagnostics"],
]);

function readStorageJson(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    console.warn("zterm-v3 storage read failed", key, err);
    return fallback;
  }
}

function writeStorageJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn("zterm-v3 storage write failed", key, err);
  }
}

function normalizeBaseUrl(raw) {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_DAEMON_URL;
}

function makeEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function applyThemeTokens(themeName) {
  const vars = tokensToCssVariables(themeName);
  const root = document.documentElement;
  root.style.colorScheme = themeName;
  for (const [prop, val] of Object.entries(vars)) {
    root.style.setProperty(prop, val);
  }
}

function extractSessionName(entry) {
  if (typeof entry === "string") {
    return entry;
  }
  if (entry && typeof entry === "object") {
    return String(entry.name ?? entry.sessionName ?? entry.id ?? "");
  }
  return "";
}

function extractBufferLines(payload) {
  if (Array.isArray(payload?.lines)) {
    return payload.lines.map((line) => String(line));
  }
  if (typeof payload?.content === "string") {
    return payload.content.split("\n");
  }
  if (typeof payload?.buffer === "string") {
    return payload.buffer.split("\n");
  }
  return [];
}

function mountApp() {
  const root = document.getElementById("app");
  if (!root) {
    return;
  }

  const savedTheme = readStorageJson(THEME_KEY, "dark");
  const initialTheme = savedTheme === "light" ? "light" : "dark";
  applyThemeTokens(initialTheme);

  const initialDaemon = normalizeBaseUrl(readStorageJson(ACTIVE_DAEMON_KEY, DEFAULT_DAEMON_URL));
  const storedHosts = readStorageJson(SAVED_HOSTS_KEY, null);
  const initialHosts = Array.isArray(storedHosts) && storedHosts.length > 0
    ? storedHosts
    : [
        { label: "Local Loopback Daemon", url: DEFAULT_DAEMON_URL, kind: "direct" },
        { label: "Tailscale Host (Editable)", url: "http://100.64.0.10:18333", kind: "tailscale" },
      ];

  const state = {
    theme: initialTheme,
    activeView: "connections",
    wasm: null,
    wasmError: null,
    daemonUrl: initialDaemon,
    savedHosts: initialHosts,
    connectionStatus: "disconnected",
    handshakeSummary: "not negotiated",
    sessions: [],
    selectedSession: "",
    widthMode: "adaptive-phone",
    bufferWrap: true,
    bufferLines: [],
    bufferMeta: "rev=0 chunks=0",
    activeSlotId: "terminal.shell",
    lastIntentText: "none",
    focusCoord: "0:0",
    deliveries: [],
    deliveryStats: "total=0 dlq=0",
    bannerText: "",
    bannerIsError: false,
    intentSeq: 1,
  };

  function recordIntent(slotId, intentType, payload) {
    const intent = createTypedIntent(slotId, intentType, payload, { seq: state.intentSeq });
    state.intentSeq += 1;
    state.activeSlotId = slotId;
    state.lastIntentText = `${intent.intentType} @ ${intent.slotId} (#${intent.seq})`;
    return intent;
  }

  function setBanner(text, isError = false) {
    state.bannerText = text;
    state.bannerIsError = isError;
    renderBanner();
  }

  async function apiJson(path, options = {}) {
    const url = `${normalizeBaseUrl(state.daemonUrl)}${path}`;
    const res = await fetch(url, {
      method: options.method ?? "GET",
      headers: {
        "Content-Type": "application/json",
        ...(options.headers ?? {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const text = await res.text();
    let data = {};
    if (text.length > 0) {
      try {
        data = JSON.parse(text);
      } catch (err) {
        console.warn("zterm-v3 non-JSON response", url, err);
        data = { raw: text };
      }
    }
    if (!res.ok) {
      const msg = data?.message ?? data?.error ?? `HTTP ${res.status}`;
      throw new Error(`${path} -> ${res.status}: ${msg}`);
    }
    return data;
  }

  // ---- Build Static Shell Frame ----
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
    const btn = makeEl("button", "zt-btn zt-btn-nav", label);
    btn.type = "button";
    btn.id = `nav-${viewKey}`;
    btn.setAttribute("role", "tab");
    btn.addEventListener("click", () => {
      state.activeView = viewKey;
      renderAll();
    });
    navButtons.set(viewKey, btn);
    nav.append(btn);
  }

  const themeBtn = makeEl("button", "zt-btn zt-btn-compact", "Light");
  themeBtn.type = "button";
  themeBtn.id = "theme-toggle-btn";
  themeBtn.addEventListener("click", () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    applyThemeTokens(state.theme);
    writeStorageJson(THEME_KEY, state.theme);
    themeBtn.textContent = state.theme === "dark" ? "Light" : "Dark";
  });

  topbar.append(brand, nav, themeBtn);

  const bannerEl = makeEl("div", "zt-banner zt-hidden");
  bannerEl.id = "status-banner";
  bannerEl.setAttribute("role", "status");

  const main = makeEl("main", "zt-main");

  // ---- View 1: Connections Home ----
  const viewConnections = makeEl("section", "zt-list");
  viewConnections.id = "view-connections";

  const activeSessionsPanel = makeEl("div", "zt-panel");
  const activeSessionsHeader = makeEl("div", "zt-panel-header");
  activeSessionsHeader.append(makeEl("h2", "zt-section-title", "Active Sessions"));
  const refreshSessionsBtn = makeEl("button", "zt-btn zt-btn-compact", "Refresh");
  refreshSessionsBtn.type = "button";
  refreshSessionsBtn.id = "refresh-sessions-btn";
  activeSessionsHeader.append(refreshSessionsBtn);
  const sessionsListEl = makeEl("div", "zt-list");
  sessionsListEl.id = "sessions-list";
  activeSessionsPanel.append(activeSessionsHeader, sessionsListEl);

  const hostsPanel = makeEl("div", "zt-panel");
  const hostsHeader = makeEl("div", "zt-panel-header");
  hostsHeader.append(makeEl("h2", "zt-section-title", "Saved Direct & Tailscale Hosts"));
  const connBadge = makeEl("span", "zt-badge", "disconnected");
  connBadge.id = "connection-badge";
  hostsHeader.append(connBadge);

  const endpointRow = makeEl("div", "zt-row");
  const daemonInput = makeEl("input", "zt-input zt-input-mono");
  daemonInput.type = "url";
  daemonInput.id = "daemon-url-input";
  daemonInput.value = state.daemonUrl;
  daemonInput.placeholder = DEFAULT_DAEMON_URL;
  daemonInput.setAttribute("aria-label", "Daemon endpoint URL");

  const connectBtn = makeEl("button", "zt-btn zt-btn-primary", "Connect");
  connectBtn.type = "button";
  connectBtn.id = "connect-daemon-btn";
  endpointRow.append(daemonInput, connectBtn);

  const handshakeMeta = makeEl("div", "zt-meta zt-mono", "handshake: not negotiated");
  handshakeMeta.id = "handshake-meta";

  const savedHostsListEl = makeEl("div", "zt-list");
  savedHostsListEl.id = "saved-hosts-list";

  const addHostRow = makeEl("div", "zt-row");
  const hostLabelInput = makeEl("input", "zt-input");
  hostLabelInput.type = "text";
  hostLabelInput.id = "new-host-label";
  hostLabelInput.placeholder = "Host label";
  const saveHostBtn = makeEl("button", "zt-btn", "Save Host");
  saveHostBtn.type = "button";
  saveHostBtn.id = "save-host-btn";
  addHostRow.append(hostLabelInput, saveHostBtn);

  hostsPanel.append(hostsHeader, endpointRow, handshakeMeta, savedHostsListEl, addHostRow);
  viewConnections.append(activeSessionsPanel, hostsPanel);

  // ---- View 2: Terminal Workspace ----
  const viewWorkspace = makeEl("section", "zt-list zt-hidden");
  viewWorkspace.id = "view-workspace";

  const termPanel = makeEl("div", "zt-panel");
  const termHeader = makeEl("div", "zt-panel-header");
  termHeader.append(makeEl("h2", "zt-section-title", "Terminal Workspace"));
  const widthModeRow = makeEl("div", "zt-row");
  const adaptiveBtn = makeEl("button", "zt-btn zt-btn-compact zt-btn-toggle", "adaptive-phone");
  adaptiveBtn.type = "button";
  adaptiveBtn.id = "width-adaptive-btn";
  const mirrorBtn = makeEl("button", "zt-btn zt-btn-compact zt-btn-toggle", "mirror-fixed");
  mirrorBtn.type = "button";
  mirrorBtn.id = "width-mirror-btn";
  widthModeRow.append(adaptiveBtn, mirrorBtn);
  termHeader.append(widthModeRow);

  const sessionCtrlRow = makeEl("div", "zt-row");
  const sessionNameInput = makeEl("input", "zt-input zt-input-mono");
  sessionNameInput.type = "text";
  sessionNameInput.id = "session-name-input";
  sessionNameInput.placeholder = "session name";
  sessionNameInput.setAttribute("aria-label", "Session name");
  const createSessionBtn = makeEl("button", "zt-btn", "Open / Create");
  createSessionBtn.type = "button";
  createSessionBtn.id = "create-session-btn";
  const refreshBufferBtn = makeEl("button", "zt-btn", "Refresh");
  refreshBufferBtn.type = "button";
  refreshBufferBtn.id = "refresh-buffer-btn";
  sessionCtrlRow.append(sessionNameInput, createSessionBtn, refreshBufferBtn);

  const bufferBar = makeEl("div", "zt-buffer-bar");
  const bufferMetaEl = makeEl("div", "zt-meta zt-mono zt-buffer-meta", state.bufferMeta);
  bufferMetaEl.id = "buffer-meta";
  const wrapToggleBtn = makeEl("button", "zt-btn zt-btn-compact zt-btn-toggle", "Wrap");
  wrapToggleBtn.type = "button";
  wrapToggleBtn.id = "buffer-wrap-btn";
  wrapToggleBtn.setAttribute("aria-label", "Toggle buffer line wrap");
  bufferBar.append(bufferMetaEl, wrapToggleBtn);

  const termScreen = makeEl("pre", "zt-terminal-screen", "(no session buffer loaded)");
  termScreen.id = "terminal-buffer";
  termScreen.dataset.wrap = "true";

  const cmdRow = makeEl("div", "zt-row");
  const cmdInput = makeEl("input", "zt-input zt-input-mono");
  cmdInput.type = "text";
  cmdInput.id = "terminal-cmd-input";
  cmdInput.placeholder = "Enter command…";
  cmdInput.setAttribute("aria-label", "Terminal command");
  const sendCmdBtn = makeEl("button", "zt-btn zt-btn-primary", "Send");
  sendCmdBtn.type = "button";
  sendCmdBtn.id = "send-cmd-btn";
  cmdRow.append(cmdInput, sendCmdBtn);

  termPanel.append(termHeader, sessionCtrlRow, bufferBar, termScreen, cmdRow);

  const latticePanel = makeEl("div", "zt-panel");
  const latticeHeader = makeEl("div", "zt-panel-header");
  latticeHeader.append(makeEl("h2", "zt-section-title", "Preview Lattice (WASM, no scale)"));
  const focusMetaEl = makeEl("span", "zt-meta zt-mono", `focus=${state.focusCoord}`);
  focusMetaEl.id = "focus-meta";
  latticeHeader.append(focusMetaEl);
  const latticeGridEl = makeEl("div", "zt-lattice-grid");
  latticeGridEl.id = "lattice-grid";
  latticePanel.append(latticeHeader, latticeGridEl);

  const slotsPanel = makeEl("div", "zt-panel");
  const slotsHeader = makeEl("div", "zt-panel-header");
  slotsHeader.append(makeEl("h2", "zt-section-title", "Typed UI Slots"));
  const intentMetaEl = makeEl("span", "zt-micro zt-mono", "intent: none");
  intentMetaEl.id = "intent-meta";
  slotsHeader.append(intentMetaEl);
  const slotStripEl = makeEl("div", "zt-slot-strip");
  slotStripEl.id = "slot-strip";
  slotsPanel.append(slotsHeader, slotStripEl);

  viewWorkspace.append(termPanel, latticePanel, slotsPanel);

  // ---- View 3: Diagnostics & OTA ----
  const viewDiagnostics = makeEl("section", "zt-list zt-hidden");
  viewDiagnostics.id = "view-diagnostics";

  const wasmPanel = makeEl("div", "zt-panel");
  const wasmHeader = makeEl("div", "zt-panel-header");
  wasmHeader.append(makeEl("h2", "zt-section-title", "WASM ABI & Layout Profile"));
  const retryWasmBtn = makeEl("button", "zt-btn zt-btn-compact", "Reload WASM");
  retryWasmBtn.type = "button";
  retryWasmBtn.id = "reload-wasm-btn";
  wasmHeader.append(retryWasmBtn);
  const wasmGrid = makeEl("div", "zt-kv-grid");
  wasmGrid.id = "wasm-metrics-grid";
  wasmPanel.append(wasmHeader, wasmGrid);

  const deliveryPanel = makeEl("div", "zt-panel");
  const deliveryHeader = makeEl("div", "zt-panel-header");
  deliveryHeader.append(makeEl("h2", "zt-section-title", "Deliveries Outbox"));
  const refreshDeliveriesBtn = makeEl("button", "zt-btn zt-btn-compact", "Refresh");
  refreshDeliveriesBtn.type = "button";
  refreshDeliveriesBtn.id = "refresh-deliveries-btn";
  deliveryHeader.append(refreshDeliveriesBtn);

  const deliveryFormRow = makeEl("div", "zt-row zt-row-wrap");
  const deliveryIdInput = makeEl("input", "zt-input zt-input-mono");
  deliveryIdInput.type = "text";
  deliveryIdInput.id = "delivery-id-input";
  deliveryIdInput.placeholder = "Request ID";
  const deliveryPayloadInput = makeEl("input", "zt-input");
  deliveryPayloadInput.type = "text";
  deliveryPayloadInput.id = "delivery-payload-input";
  deliveryPayloadInput.placeholder = "payload text";
  const sendDeliveryBtn = makeEl("button", "zt-btn zt-btn-primary", "Send Delivery");
  sendDeliveryBtn.type = "button";
  sendDeliveryBtn.id = "send-delivery-btn";
  deliveryFormRow.append(deliveryIdInput, deliveryPayloadInput, sendDeliveryBtn);

  const deliveryStatsEl = makeEl("div", "zt-meta zt-mono", state.deliveryStats);
  deliveryStatsEl.id = "delivery-stats";
  const deliveriesListEl = makeEl("div", "zt-list");
  deliveriesListEl.id = "deliveries-list";
  deliveryPanel.append(deliveryHeader, deliveryFormRow, deliveryStatsEl, deliveriesListEl);

  const otaPanel = makeEl("div", "zt-panel");
  const otaHeader = makeEl("div", "zt-panel-header");
  otaHeader.append(makeEl("h2", "zt-section-title", "Batched OTA Status"));
  const otaBadge = makeEl("span", "zt-badge zt-badge-warning", "Batch 0");
  otaHeader.append(otaBadge);
  const otaListEl = makeEl("div", "zt-list");
  for (const row of OTA_BATCHES) {
    const item = makeEl("div", "zt-list-row zt-list-row-static");
    const left = makeEl("span", "", `${row.id}: ${row.label}`);
    const badge = makeEl("span", BADGE_CLASS_TABLE.get(row.tone) ?? "zt-badge", row.status);
    item.append(left, badge);
    otaListEl.append(item);
  }
  otaPanel.append(otaHeader, otaListEl);

  viewDiagnostics.append(wasmPanel, deliveryPanel, otaPanel);
  main.append(viewConnections, viewWorkspace, viewDiagnostics);
  root.replaceChildren(topbar, bannerEl, main);

  // ---- Actions ----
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
    const data = await apiJson("/v1/sessions");
    const raw = Array.isArray(data?.sessions) ? data.sessions : [];
    state.sessions = raw.map(extractSessionName).filter((name) => name.length > 0);
    if (!state.selectedSession && state.sessions.length > 0) {
      state.selectedSession = state.sessions[0];
      sessionNameInput.value = state.selectedSession;
    }
    renderConnections();
  }

  async function loadBuffer(sessionName) {
    const target = String(sessionName || state.selectedSession).trim();
    if (!target) {
      return;
    }
    state.selectedSession = target;
    sessionNameInput.value = target;
    const data = await apiJson(`/v1/sessions/${encodeURIComponent(target)}/buffer`);
    state.bufferLines = extractBufferLines(data);
    const rev = data?.revision ?? data?.head?.revision ?? 0;
    const chunks = data?.frameChunkCount ?? data?.sync?.frameChunkCount ?? data?.chunks ?? 1;
    const cols = data?.cols ?? data?.head?.cols ?? 80;
    const rows = data?.rows ?? data?.head?.rows ?? 24;
    state.bufferMeta = `session=${target} rev=${rev} chunks=${chunks} ${cols}x${rows} mode=${state.widthMode}`;
    renderWorkspace();
  }

  async function connectDaemon() {
    state.daemonUrl = normalizeBaseUrl(daemonInput.value);
    daemonInput.value = state.daemonUrl;
    writeStorageJson(ACTIVE_DAEMON_KEY, state.daemonUrl);
    try {
      const handshake = await apiJson("/v1/handshake", {
        method: "POST",
        body: {
          protocolMajor: 3,
          rexApiRevision: 24,
          clientInstanceId: "ui-kit-web-shell",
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
      state.handshakeSummary = err instanceof Error ? err.message : String(err);
      setBanner(`Daemon connect failed: ${state.handshakeSummary}`, true);
    }
    renderAll();
  }

  async function createOrOpenSession() {
    const name = sessionNameInput.value.trim();
    if (!name) {
      setBanner("Enter a session name first.", true);
      return;
    }
    try {
      await apiJson("/v1/sessions", {
        method: "POST",
        body: { name, cols: 80, rows: 24 },
      });
      state.selectedSession = name;
      await refreshSessions();
      await loadBuffer(name);
      recordIntent("terminal.shell", "open-session", { session: name });
      setBanner(`Session "${name}" active.`, false);
    } catch (err) {
      setBanner(`Session open failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
    renderAll();
  }

  async function sendCommand() {
    const target = sessionNameInput.value.trim() || state.selectedSession;
    const cmd = cmdInput.value;
    if (!target || cmd.length === 0) {
      setBanner("Select a session and enter a command.", true);
      return;
    }
    try {
      await apiJson(`/v1/sessions/${encodeURIComponent(target)}/input`, {
        method: "POST",
        body: { data: `${cmd}\n` },
      });
      cmdInput.value = "";
      await loadBuffer(target);
      setBanner(`Sent command to "${target}".`, false);
    } catch (err) {
      setBanner(`Command send failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
    renderWorkspace();
  }

  async function refreshDeliveries() {
    try {
      const data = await apiJson("/api/v1/deliveries");
      state.deliveries = Array.isArray(data?.deliveries) ? data.deliveries : [];
      state.deliveryStats = `total=${data?.totalCount ?? state.deliveries.length} dlq=${data?.dlqCount ?? 0}`;
      renderDiagnostics();
    } catch (err) {
      setBanner(`Deliveries fetch failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  async function sendDelivery() {
    const clientRequestId = deliveryIdInput.value.trim() || `ui-${Date.now()}`;
    const payload = deliveryPayloadInput.value.trim() || "ping";
    try {
      await apiJson("/api/v1/deliveries", {
        method: "POST",
        body: { clientRequestId, payload },
      });
      deliveryIdInput.value = "";
      deliveryPayloadInput.value = "";
      await refreshDeliveries();
      setBanner(`Delivery "${clientRequestId}" queued.`, false);
    } catch (err) {
      setBanner(`Delivery send failed: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  // ---- Wire Controls ----
  connectBtn.addEventListener("click", () => {
    void connectDaemon();
  });
  refreshSessionsBtn.addEventListener("click", () => {
    void refreshSessions().catch((err) => {
      setBanner(`Sessions refresh failed: ${err instanceof Error ? err.message : String(err)}`, true);
    });
  });
  saveHostBtn.addEventListener("click", () => {
    const url = normalizeBaseUrl(daemonInput.value);
    const label = hostLabelInput.value.trim() || url;
    state.savedHosts = [...state.savedHosts, { label, url, kind: "direct" }];
    writeStorageJson(SAVED_HOSTS_KEY, state.savedHosts);
    hostLabelInput.value = "";
    renderConnections();
  });
  adaptiveBtn.addEventListener("click", () => {
    state.widthMode = "adaptive-phone";
    renderWorkspace();
  });
  mirrorBtn.addEventListener("click", () => {
    state.widthMode = "mirror-fixed";
    renderWorkspace();
  });
  wrapToggleBtn.addEventListener("click", () => {
    state.bufferWrap = !state.bufferWrap;
    renderWorkspace();
  });
  createSessionBtn.addEventListener("click", () => {
    void createOrOpenSession();
  });
  refreshBufferBtn.addEventListener("click", () => {
    void loadBuffer(sessionNameInput.value.trim() || state.selectedSession).catch((err) => {
      setBanner(`Buffer refresh failed: ${err instanceof Error ? err.message : String(err)}`, true);
    });
  });
  sendCmdBtn.addEventListener("click", () => {
    void sendCommand();
  });
  cmdInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      void sendCommand();
    }
  });
  retryWasmBtn.addEventListener("click", () => {
    void loadWasm();
  });
  refreshDeliveriesBtn.addEventListener("click", () => {
    void refreshDeliveries();
  });
  sendDeliveryBtn.addEventListener("click", () => {
    void sendDelivery();
  });

  // ---- Renderers ----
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
    for (const [viewKey, elementId] of VIEW_ID_TABLE.entries()) {
      const el = document.getElementById(elementId);
      if (el) {
        el.classList.toggle("zt-hidden", state.activeView !== viewKey);
      }
    }
    themeBtn.textContent = state.theme === "dark" ? "Light" : "Dark";
  }

  function renderConnections() {
    const tone = state.connectionStatus === "connected"
      ? "success"
      : state.connectionStatus === "error" || state.connectionStatus === "rejected"
        ? "danger"
        : "neutral";
    connBadge.className = BADGE_CLASS_TABLE.get(tone) ?? "zt-badge";
    connBadge.textContent = state.connectionStatus;
    handshakeMeta.textContent = `handshake: ${state.handshakeSummary}`;

    const sessionNodes = state.sessions.length === 0
      ? [makeEl("div", "zt-meta", "No active sessions yet. Connect to daemon to list sessions.")]
      : state.sessions.map((name) => {
          const row = makeEl("button", "zt-list-row");
          row.type = "button";
          row.dataset.active = String(name === state.selectedSession);
          row.append(makeEl("span", "zt-mono", name), makeEl("span", "zt-meta", "Open"));
          row.addEventListener("click", () => {
            state.selectedSession = name;
            state.activeView = "workspace";
            renderAll();
            void loadBuffer(name).catch((err) => {
              setBanner(`Buffer load failed: ${err instanceof Error ? err.message : String(err)}`, true);
            });
          });
          return row;
        });
    sessionsListEl.replaceChildren(...sessionNodes);

    const hostNodes = state.savedHosts.map((host) => {
      const row = makeEl("button", "zt-list-row");
      row.type = "button";
      row.dataset.active = String(normalizeBaseUrl(host.url) === state.daemonUrl);
      const left = makeEl("div", "", "");
      left.append(
        makeEl("div", "", host.label),
        makeEl("div", "zt-micro zt-mono", host.url),
      );
      row.append(left, makeEl("span", "zt-badge zt-badge-info", host.kind ?? "direct"));
      row.addEventListener("click", () => {
        daemonInput.value = host.url;
        void connectDaemon();
      });
      return row;
    });
    savedHostsListEl.replaceChildren(...hostNodes);
  }

  function renderWorkspace() {
    adaptiveBtn.setAttribute("aria-pressed", String(state.widthMode === "adaptive-phone"));
    mirrorBtn.setAttribute("aria-pressed", String(state.widthMode === "mirror-fixed"));
    wrapToggleBtn.setAttribute("aria-pressed", String(state.bufferWrap));
    wrapToggleBtn.textContent = state.bufferWrap ? "Wrap" : "Scroll";
    termScreen.dataset.wrap = String(state.bufferWrap);
    bufferMetaEl.textContent = state.bufferMeta;
    termScreen.textContent = state.bufferLines.length > 0
      ? state.bufferLines.join("\n")
      : "(buffer empty)";
    focusMetaEl.textContent = `focus=${state.focusCoord}`;
    intentMetaEl.textContent = `intent: ${state.lastIntentText}`;

    const latticeNodes = INITIAL_LATTICE.map((cell) => {
      const coordKey = `${cell.col}:${cell.row}`;
      const btn = makeEl("button", "zt-lattice-cell");
      btn.type = "button";
      btn.dataset.focused = String(state.focusCoord === coordKey);

      const frame = state.wasm
        ? state.wasm.projectWorkspaceFrame({
            viewport_w: window.innerWidth || 390,
            viewport_h: window.innerHeight || 844,
            col: cell.col,
            row: cell.row,
            has_session: cell.hasSession,
            stale: cell.stale,
            edge_tap: cell.edgeTap,
          })
        : null;

      const label = frame?.glyph_mode === 2 ? "+" : frame?.glyph_mode === 1 ? (cell.edgeTap ? "edge" : "live") : "·";
      btn.append(makeEl("span", "", label), makeEl("span", "zt-micro", coordKey));
      btn.addEventListener("click", () => {
        if (!frame) {
          setBanner("WASM unavailable: lattice policy disabled fail-closed.", true);
          return;
        }
        state.focusCoord = `${frame.next_focus_col}:${frame.next_focus_row}`;
        if (frame.shift_focus_only) {
          recordIntent("terminal.shell", "shift-focus", { coordKey });
        } else if (frame.open_session) {
          recordIntent("terminal.shell", "open-session", { coordKey });
        }
        renderWorkspace();
      });
      return btn;
    });
    latticeGridEl.replaceChildren(...latticeNodes);

    const slotNodes = CANONICAL_SLOT_IDS.map((slotId) => {
      const chip = makeEl("button", "zt-slot-chip", slotId);
      chip.type = "button";
      chip.dataset.active = String(state.activeSlotId === slotId);
      chip.addEventListener("click", () => {
        recordIntent("terminal.shell", "open-slot", { targetSlot: slotId });
        renderWorkspace();
      });
      return chip;
    });
    slotStripEl.replaceChildren(...slotNodes);
  }

  function renderDiagnostics() {
    const layout = state.wasm
      ? state.wasm.projectWorkspaceFrame({
          viewport_w: window.innerWidth || 390,
          viewport_h: window.innerHeight || 844,
          col: 0,
          row: 0,
          has_session: false,
          stale: false,
          edge_tap: false,
        })
      : null;

    const metrics = state.wasm
      ? [
          ["WASM ABI", `v${state.wasm.abiVersion}`],
          ["WASM Imports", String(state.wasm.importsCount)],
          ["Protocol Major", String(state.wasm.protocolMajor)],
          ["Rex API Revision", String(state.wasm.rexApiRevision)],
          ["Layout Profile", layout?.compact_profile ? "compact" : "wide"],
          ["Active Cols", String(layout?.active_cols ?? 0)],
        ]
      : [
          ["WASM Status", "FAIL-CLOSED"],
          ["Error", state.wasmError ?? "not loaded"],
        ];

    const kvNodes = metrics.map(([k, v]) => {
      const card = makeEl("div", "zt-kv-card");
      card.append(makeEl("span", "zt-micro", k), makeEl("span", "zt-kv-value", v));
      return card;
    });
    wasmGrid.replaceChildren(...kvNodes);

    deliveryStatsEl.textContent = state.deliveryStats;
    const deliveryNodes = state.deliveries.length === 0
      ? [makeEl("div", "zt-meta", "No deliveries recorded yet.")]
      : state.deliveries.map((item) => {
          const row = makeEl("div", "zt-list-row zt-list-row-static");
          const left = makeEl("div", "", "");
          left.append(
            makeEl("div", "zt-mono", String(item.clientRequestId ?? item.messageId ?? "item")),
            makeEl("div", "zt-micro", String(item.payload ?? "")),
          );
          const badge = makeEl("span", "zt-badge zt-badge-info", String(item.state ?? "received"));
          row.append(left, badge);
          return row;
        });
    deliveriesListEl.replaceChildren(...deliveryNodes);
  }

  function renderAll() {
    renderBanner();
    renderNav();
    renderConnections();
    renderWorkspace();
    renderDiagnostics();
  }

  renderAll();
  void loadWasm();
}

if (typeof document !== "undefined") {
  mountApp();
}
