/**
 * Multi-Tab Terminal + SSE + Reading/Follow + Copy Mode + Width Lease panel.
 *
 * Keeps `OPEN_TABS` strictly decoupled from `SESSION_GROUPS`.
 * Reading mode locks scroll position on scroll-up so incoming output never snaps back.
 */

import { badgeClass, copySystemClipboard, makeButton, makeEl, makeInput, makePanelHeader } from "./shared.mjs";

export function createTerminalPanel(ctx) {
  const root = makeEl("div", "zt-panel");
  root.id = "terminal-panel";

  const widthModeRow = makeEl("div", "zt-row");
  const adaptiveBtn = makeButton("adaptive-phone", "zt-btn zt-btn-compact zt-btn-toggle", "width-adaptive-btn", () => {
    void ctx.setWidthMode("adaptive-phone");
  });
  const mirrorBtn = makeButton("mirror-fixed", "zt-btn zt-btn-compact zt-btn-toggle", "width-mirror-btn", () => {
    void ctx.setWidthMode("mirror-fixed");
  });
  const drawerBtn = makeButton("Drawer", "zt-btn zt-btn-compact", "toggle-drawer-btn", () => {
    ctx.toggleDrawer();
  });
  widthModeRow.append(drawerBtn, adaptiveBtn, mirrorBtn);
  root.append(makePanelHeader("Terminal Workspace", widthModeRow));

  // Decoupled OPEN_TABS pill bar
  const tabBar = makeEl("div", "zt-tab-bar");
  tabBar.id = "open-tabs-bar";
  tabBar.setAttribute("role", "tablist");

  // Session open/create & controls row
  const sessionCtrlRow = makeEl("div", "zt-row zt-row-wrap");
  const sessionNameInput = makeInput("text", "zt-input zt-input-mono", "session name", "session-name-input");
  sessionNameInput.setAttribute("aria-label", "Session name");
  const createSessionBtn = makeButton("Open / Create", "zt-btn", "create-session-btn", () => {
    void ctx.createOrOpenSession(sessionNameInput.value.trim());
  });
  const refreshBufferBtn = makeButton("Refresh", "zt-btn", "refresh-buffer-btn", () => {
    void ctx.loadBuffer(sessionNameInput.value.trim() || ctx.state.selectedSession);
  });
  const copyModeBtn = makeButton("Copy Mode", "zt-btn zt-btn-compact zt-btn-toggle", "copy-mode-btn", () => {
    ctx.state.copyMode = !ctx.state.copyMode;
    render();
  });
  sessionCtrlRow.append(sessionNameInput, createSessionBtn, refreshBufferBtn, copyModeBtn);

  // Buffer status & wrap/scroll bar
  const bufferBar = makeEl("div", "zt-buffer-bar");
  const bufferMetaEl = makeEl("div", "zt-meta zt-mono zt-buffer-meta", "rev=0 chunks=0");
  bufferMetaEl.id = "buffer-meta";
  const streamBadge = makeEl("span", "zt-badge", "poll");
  streamBadge.id = "stream-mode-badge";
  const followBadge = makeEl("span", badgeClass("success"), "Follow");
  followBadge.id = "follow-mode-badge";
  const jumpBottomBtn = makeButton("Jump bottom", "zt-btn zt-btn-compact zt-hidden", "jump-bottom-btn", () => {
    ctx.setFollowMode("follow");
    termScreen.scrollTop = termScreen.scrollHeight;
  });
  const wrapToggleBtn = makeButton("Wrap", "zt-btn zt-btn-compact zt-btn-toggle", "buffer-wrap-btn", () => {
    ctx.toggleBufferWrap();
  });
  wrapToggleBtn.setAttribute("aria-label", "Toggle buffer line wrap");
  bufferBar.append(bufferMetaEl, streamBadge, followBadge, jumpBottomBtn, wrapToggleBtn);

  // Live terminal buffer screen
  const termScreen = makeEl("pre", "zt-terminal-screen", "(no session buffer loaded)");
  termScreen.id = "terminal-buffer";
  termScreen.dataset.wrap = "true";
  termScreen.addEventListener("scroll", () => {
    const gapFromBottom = termScreen.scrollHeight - termScreen.scrollTop - termScreen.clientHeight;
    if (gapFromBottom > 24 && ctx.state.followMode !== "reading") {
      ctx.setFollowMode("reading");
    } else if (gapFromBottom <= 8 && ctx.state.followMode !== "follow") {
      ctx.setFollowMode("follow");
    }
  });

  // Copy mode selectable overlay
  const copyOverlay = makeEl("div", "zt-copy-overlay zt-hidden");
  copyOverlay.id = "copy-mode-overlay";
  const copyArea = makeEl("textarea", "zt-input zt-input-mono zt-copy-area");
  copyArea.id = "copy-mode-textarea";
  copyArea.readOnly = true;
  const copyAllBtn = makeButton("Copy All", "zt-btn zt-btn-primary zt-btn-compact", "copy-mode-copy-btn", () => {
    void copySystemClipboard(copyArea.value).then((ok) => {
      ctx.setBanner(ok ? "Buffer copied to clipboard." : "Select text manually to copy.", !ok);
    });
  });
  copyOverlay.append(copyArea, copyAllBtn);

  // Command input bar
  const cmdRow = makeEl("div", "zt-row");
  const cmdInput = makeInput("text", "zt-input zt-input-mono", "Enter command…", "terminal-cmd-input");
  cmdInput.setAttribute("aria-label", "Terminal command");
  const sendCmdBtn = makeButton("Send", "zt-btn zt-btn-primary", "send-cmd-btn", () => {
    const text = cmdInput.value;
    cmdInput.value = "";
    ctx.setFollowMode("follow");
    void ctx.sendCommand(text);
  });
  cmdInput.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      const text = cmdInput.value;
      cmdInput.value = "";
      ctx.setFollowMode("follow");
      void ctx.sendCommand(text);
    }
  });
  cmdRow.append(cmdInput, sendCmdBtn);

  root.append(tabBar, sessionCtrlRow, bufferBar, termScreen, copyOverlay, cmdRow);

  function render() {
    adaptiveBtn.setAttribute("aria-pressed", String(ctx.state.widthMode === "adaptive-phone"));
    mirrorBtn.setAttribute("aria-pressed", String(ctx.state.widthMode === "mirror-fixed"));
    copyModeBtn.setAttribute("aria-pressed", String(ctx.state.copyMode));
    wrapToggleBtn.setAttribute("aria-pressed", String(ctx.state.bufferWrap));
    wrapToggleBtn.textContent = ctx.state.bufferWrap ? "Wrap" : "Scroll";
    termScreen.dataset.wrap = String(ctx.state.bufferWrap);

    if (ctx.state.selectedSession && sessionNameInput.value !== ctx.state.selectedSession) {
      sessionNameInput.value = ctx.state.selectedSession;
    }

    const tabNodes = ctx.state.openTabs.map((tab) => {
      const pill = makeEl("div", "zt-tab-pill");
      pill.dataset.active = String(tab.id === ctx.state.selectedSession);
      const openBtn = makeButton(tab.title, "zt-tab-btn", "", () => {
        void ctx.openSessionTab(tab.id);
      });
      const closeBtn = makeButton("×", "zt-tab-close", "", () => {
        void ctx.closeLocalTab(tab.id);
      });
      closeBtn.setAttribute("aria-label", `Detach tab ${tab.title}`);
      pill.append(openBtn, closeBtn);
      return pill;
    });
    tabBar.replaceChildren(...tabNodes);

    bufferMetaEl.textContent = ctx.state.bufferMeta;
    streamBadge.className = badgeClass(ctx.state.sseConnected ? "success" : "neutral");
    streamBadge.textContent = ctx.state.sseConnected ? "SSE" : "poll";

    const isReading = ctx.state.followMode === "reading";
    followBadge.className = badgeClass(isReading ? "warning" : "success");
    followBadge.textContent = isReading ? "Reading" : "Follow";
    jumpBottomBtn.classList.toggle("zt-hidden", !isReading);

    const renderedText = ctx.state.bufferLines.length > 0 ? ctx.state.bufferLines.join("\n") : "(buffer empty)";
    termScreen.textContent = renderedText;
    if (!isReading) {
      termScreen.scrollTop = termScreen.scrollHeight;
    }
    copyOverlay.classList.toggle("zt-hidden", !ctx.state.copyMode);
    if (ctx.state.copyMode) {
      copyArea.value = renderedText;
    }
  }

  return Object.freeze({
    element: root,
    render,
    focusCommandInput: () => cmdInput.focus?.(),
  });
}
