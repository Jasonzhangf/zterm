/**
 * Connections Home + Connection Properties + QR/Link Share + Legacy Importer panel.
 *
 * Keeps saved direct/Tailscale hosts visible independently of optional Relay directory.
 * All host CRUD persists locally without mutating remote daemon client state.
 */

import {
  badgeClass,
  buildShareLinkUri,
  buildShareMatrixSvg,
  copySystemClipboard,
  makeButton,
  makeEl,
  makeInput,
  makePanelHeader,
  normalizeUrl,
  parseShareLinkUri,
  previewLegacyConfigJson,
  sortHostsPinnedRecent,
} from "./shared.mjs";

export function createConnectionsPanel(ctx) {
  const root = makeEl("section", "zt-list");
  root.id = "view-connections";

  // Active sessions card
  const sessionsPanel = makeEl("div", "zt-panel");
  const refreshSessionsBtn = makeButton("Refresh", "zt-btn zt-btn-compact", "refresh-sessions-btn", () => {
    void ctx.refreshSessions();
  });
  sessionsPanel.append(makePanelHeader("Active Sessions", refreshSessionsBtn));
  const sessionsListEl = makeEl("div", "zt-list");
  sessionsListEl.id = "sessions-list";
  sessionsPanel.append(sessionsListEl);

  // Saved hosts & connect card
  const hostsPanel = makeEl("div", "zt-panel");
  const connBadge = makeEl("span", "zt-badge", "disconnected");
  connBadge.id = "connection-badge";
  hostsPanel.append(makePanelHeader("Saved Direct & Tailscale Hosts", connBadge));

  const endpointRow = makeEl("div", "zt-row");
  const daemonInput = makeInput("url", "zt-input zt-input-mono", "http://127.0.0.1:18333", "daemon-url-input");
  daemonInput.setAttribute("aria-label", "Daemon endpoint URL");
  const connectBtn = makeButton("Connect", "zt-btn zt-btn-primary", "connect-daemon-btn", () => {
    void ctx.connectDaemon(daemonInput.value);
  });
  endpointRow.append(daemonInput, connectBtn);

  const handshakeMeta = makeEl("div", "zt-meta zt-mono", "handshake: not negotiated");
  handshakeMeta.id = "handshake-meta";

  const savedHostsListEl = makeEl("div", "zt-list");
  savedHostsListEl.id = "saved-hosts-list";

  const actionRow = makeEl("div", "zt-row zt-row-wrap");
  const hostLabelInput = makeInput("text", "zt-input", "Host label", "new-host-label");
  const saveHostBtn = makeButton("Save Host", "zt-btn", "save-host-btn", () => {
    ctx.upsertHost({
      id: `host-${Date.now()}`,
      label: hostLabelInput.value.trim() || normalizeUrl(daemonInput.value),
      url: normalizeUrl(daemonInput.value),
      kind: daemonInput.value.includes("100.") ? "tailscale" : "direct",
      authMode: "token",
      terminalMode: ctx.state.widthMode,
      themePref: ctx.state.theme,
      pinned: false,
      lastUsedAt: Date.now(),
    });
    hostLabelInput.value = "";
  });
  const propsToggleBtn = makeButton("Properties", "zt-btn zt-btn-compact", "host-props-toggle-btn", () => {
    propsPanel.classList.toggle("zt-hidden");
  });
  const shareToggleBtn = makeButton("Share / Import", "zt-btn zt-btn-compact", "host-share-toggle-btn", () => {
    sharePanel.classList.toggle("zt-hidden");
  });
  const legacyToggleBtn = makeButton("Legacy Import", "zt-btn zt-btn-compact", "legacy-import-toggle-btn", () => {
    legacyPanel.classList.toggle("zt-hidden");
  });
  actionRow.append(hostLabelInput, saveHostBtn, propsToggleBtn, shareToggleBtn, legacyToggleBtn);
  hostsPanel.append(endpointRow, handshakeMeta, savedHostsListEl, actionRow);

  // Connection Properties grouped form (General / Auth / Terminal / Appearance)
  const propsPanel = makeEl("div", "zt-panel zt-hidden");
  propsPanel.id = "connection-props-panel";
  propsPanel.append(makePanelHeader("Connection Properties"));
  const propLabel = makeInput("text", "zt-input", "Display label", "prop-label");
  const propUrl = makeInput("url", "zt-input zt-input-mono", "Daemon URL", "prop-url");
  const propAuth = makeInput("text", "zt-input", "Auth mode (token / relay-signal)", "prop-auth", "token");
  const propKind = makeInput("text", "zt-input", "Route kind (direct / tailscale / relay)", "prop-kind", "direct");
  const propTerm = makeInput("text", "zt-input", "Width mode (adaptive-phone / mirror-fixed)", "prop-term", "adaptive-phone");
  const propTheme = makeInput("text", "zt-input", "Theme (dark / light)", "prop-theme", "dark");
  const propSaveBtn = makeButton("Save Properties", "zt-btn zt-btn-primary", "prop-save-btn", () => {
    ctx.upsertHost({
      id: ctx.state.editingHostId || `host-${Date.now()}`,
      label: propLabel.value.trim() || normalizeUrl(propUrl.value),
      url: normalizeUrl(propUrl.value),
      kind: propKind.value.trim() || "direct",
      authMode: propAuth.value.trim() || "token",
      terminalMode: propTerm.value.trim() === "mirror-fixed" ? "mirror-fixed" : "adaptive-phone",
      themePref: propTheme.value.trim() === "light" ? "light" : "dark",
      pinned: false,
      lastUsedAt: Date.now(),
    });
    propsPanel.classList.add("zt-hidden");
    ctx.setBanner("Host properties saved.", false);
  });
  propsPanel.append(
    makeEl("div", "zt-micro", "General"),
    propLabel,
    propUrl,
    makeEl("div", "zt-micro", "Auth & Route"),
    propAuth,
    propKind,
    makeEl("div", "zt-micro", "Terminal & Appearance"),
    propTerm,
    propTheme,
    propSaveBtn,
  );

  // Share / URI import card
  const sharePanel = makeEl("div", "zt-panel zt-hidden");
  sharePanel.id = "host-share-panel";
  sharePanel.append(makePanelHeader("QR / Link Share"));
  const shareUriEl = makeEl("div", "zt-meta zt-mono", "");
  shareUriEl.id = "share-uri-preview";
  const shareMatrixHost = makeEl("div", "zt-row", "");
  shareMatrixHost.id = "share-matrix-box";
  const copyShareBtn = makeButton("Copy URI", "zt-btn zt-btn-compact", "copy-share-uri-btn", () => {
    void copySystemClipboard(shareUriEl.textContent).then((ok) => {
      ctx.setBanner(ok ? "Copied share URI." : "Clipboard unavailable; copy URI manually.", !ok);
    });
  });
  const importRow = makeEl("div", "zt-row");
  const importUriInput = makeInput("text", "zt-input zt-input-mono", "zterm://connect?url=…", "import-share-uri-input");
  const importUriBtn = makeButton("Import URI", "zt-btn", "import-share-uri-btn", () => {
    const parsed = parseShareLinkUri(importUriInput.value);
    if (!parsed) {
      ctx.setBanner("Invalid zterm://connect URI.", true);
      return;
    }
    ctx.upsertHost({ id: `host-${Date.now()}`, ...parsed, pinned: false, lastUsedAt: Date.now() });
    importUriInput.value = "";
    ctx.setBanner(`Imported host "${parsed.label}".`, false);
  });
  importRow.append(importUriInput, importUriBtn);
  sharePanel.append(shareMatrixHost, shareUriEl, copyShareBtn, importRow);

  // One-shot read-only legacy config importer modal card
  const legacyPanel = makeEl("div", "zt-panel zt-hidden");
  legacyPanel.id = "legacy-import-panel";
  legacyPanel.append(makePanelHeader("One-Shot Legacy Config Import (Read-Only)"));
  const legacyTextarea = makeEl("textarea", "zt-input zt-input-mono zt-textarea");
  legacyTextarea.id = "legacy-json-input";
  legacyTextarea.placeholder = '{"hosts":[{"name":"Studio","address":"100.64.0.10:18333"}],"legacyCompat":true}';
  const legacyPreviewEl = makeEl("div", "zt-meta zt-mono", "Paste legacy JSON to validate before import.");
  legacyPreviewEl.id = "legacy-import-preview";
  const legacyApplyBtn = makeButton("Validate & Import Hosts", "zt-btn zt-btn-primary", "legacy-import-apply-btn", () => {
    const res = previewLegacyConfigJson(legacyTextarea.value);
    if (!res.ok) {
      legacyPreviewEl.textContent = `REJECTED (fail-closed): ${res.error}`;
      ctx.setBanner(res.error, true);
      return;
    }
    for (const h of res.imported.hosts) {
      const addr = String(h.url ?? h.address ?? "");
      const url = addr.startsWith("http") ? normalizeUrl(addr) : `http://${addr}`;
      ctx.upsertHost({
        id: `legacy-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        label: String(h.name ?? h.id ?? url),
        url,
        kind: url.includes("100.") ? "tailscale" : "direct",
        authMode: "token",
        terminalMode: "adaptive-phone",
        pinned: false,
        lastUsedAt: Date.now(),
      });
    }
    legacyPreviewEl.textContent = `Imported ${res.imported.hosts.length} host(s); dropped unknown keys: ${res.droppedKeys.join(", ") || "none"}.`;
    ctx.setBanner(`Imported ${res.imported.hosts.length} legacy host(s) read-only.`, false);
  });
  legacyPanel.append(legacyTextarea, legacyPreviewEl, legacyApplyBtn);

  // Optional Relay Directory (never hides saved hosts)
  const relayPanel = makeEl("div", "zt-panel");
  const relayBtn = makeButton("Fetch Directory", "zt-btn zt-btn-compact", "fetch-relay-dir-btn", () => {
    void ctx.fetchRelayDirectory();
  });
  relayPanel.append(makePanelHeader("Relay Directory (Optional)", relayBtn));
  const relayListEl = makeEl("div", "zt-list");
  relayListEl.id = "relay-directory-list";
  relayPanel.append(relayListEl);

  root.append(sessionsPanel, hostsPanel, propsPanel, sharePanel, legacyPanel, relayPanel);

  function render() {
    daemonInput.value = ctx.state.daemonUrl;
    const tone = ctx.state.connectionStatus === "connected"
      ? "success"
      : ctx.state.connectionStatus === "error" || ctx.state.connectionStatus === "rejected"
        ? "danger"
        : "neutral";
    connBadge.className = badgeClass(tone);
    connBadge.textContent = ctx.state.connectionStatus;
    handshakeMeta.textContent = `handshake: ${ctx.state.handshakeSummary}`;

    const sessionNodes = ctx.state.sessions.length === 0
      ? [makeEl("div", "zt-meta", "No active sessions yet. Connect to daemon to list sessions.")]
      : ctx.state.sessions.map((entry) => {
          const name = typeof entry === "string" ? entry : entry.sessionName;
          const row = makeButton("", "zt-list-row", "", () => {
            void ctx.openSessionTab(name);
          });
          row.dataset.active = String(name === ctx.state.selectedSession);
          const right = makeEl("span", "zt-meta", entry.backend === "rex" ? "Rex RO" : "Open");
          row.append(makeEl("span", "zt-mono", name), right);
          return row;
        });
    sessionsListEl.replaceChildren(...sessionNodes);

    const orderedHosts = sortHostsPinnedRecent(ctx.state.savedHosts);
    const hostNodes = orderedHosts.map((host) => {
      const row = makeEl("div", "zt-host-row");
      row.dataset.active = String(normalizeUrl(host.url) === ctx.state.daemonUrl);
      const selectBtn = makeButton("", "zt-list-row zt-host-select", "", () => {
        ctx.touchHost(host.id);
        void ctx.connectDaemon(host.url);
      });
      const left = makeEl("div", "");
      left.append(
        makeEl("div", "", `${host.pinned ? "★ " : ""}${host.label}`),
        makeEl("div", "zt-micro zt-mono", host.url),
      );
      selectBtn.append(left, makeEl("span", badgeClass("info"), host.kind ?? "direct"));

      const pinBtn = makeButton(host.pinned ? "Unpin" : "Pin", "zt-btn zt-btn-compact", "", () => {
        ctx.togglePinHost(host.id);
      });
      const editBtn = makeButton("Edit", "zt-btn zt-btn-compact", "", () => {
        ctx.state.editingHostId = host.id;
        propLabel.value = host.label;
        propUrl.value = host.url;
        propAuth.value = host.authMode ?? "token";
        propKind.value = host.kind ?? "direct";
        propTerm.value = host.terminalMode ?? "adaptive-phone";
        propTheme.value = host.themePref ?? ctx.state.theme;
        propsPanel.classList.remove("zt-hidden");
      });
      const delBtn = makeButton("Del", "zt-btn zt-btn-compact", "", () => {
        ctx.deleteHost(host.id);
      });
      const controls = makeEl("div", "zt-row");
      controls.append(pinBtn, editBtn, delBtn);
      row.append(selectBtn, controls);
      return row;
    });
    savedHostsListEl.replaceChildren(...hostNodes);

    const shareUri = buildShareLinkUri({
      url: ctx.state.daemonUrl,
      label: orderedHosts.find((h) => normalizeUrl(h.url) === ctx.state.daemonUrl)?.label ?? "zterm Host",
      kind: "direct",
      authMode: "token",
      terminalMode: ctx.state.widthMode,
    });
    shareUriEl.textContent = shareUri;
    shareMatrixHost.replaceChildren(buildShareMatrixSvg(shareUri));

    const relayNodes = ctx.state.relayDirectory.length === 0
      ? [makeEl("div", "zt-meta", "Relay directory empty (saved hosts stay visible).")]
      : ctx.state.relayDirectory.map((peer) => {
          const item = makeEl("div", "zt-list-row zt-list-row-static");
          item.append(
            makeEl("span", "zt-mono", String(peer.hostId ?? peer.deviceId ?? "peer")),
            makeEl("span", badgeClass("info"), String(peer.route ?? "relay")),
          );
          return item;
        });
    relayListEl.replaceChildren(...relayNodes);
  }

  return Object.freeze({ element: root, render });
}
