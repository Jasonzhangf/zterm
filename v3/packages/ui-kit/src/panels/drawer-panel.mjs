/**
 * Session Drawer + Tmux Picker + Junction Preview Lattice + PaneStage panel.
 *
 * Strictly delegates layout profile & lattice glyph/focus policy to WASM `projectWorkspaceFrame`.
 * Never renders a `scale` transform; edge taps shift focus only; stale cells render `+`.
 */

import { CANONICAL_SLOT_IDS } from "../slot-registry.mjs";
import { badgeClass, makeButton, makeEl, makeInput, makePanelHeader } from "./shared.mjs";

const INITIAL_LATTICE = Object.freeze([
  Object.freeze({ col: 0, row: 0, hasSession: false, stale: false, edgeTap: false }),
  Object.freeze({ col: 1, row: 0, hasSession: true, stale: true, edgeTap: false }),
  Object.freeze({ col: 2, row: 0, hasSession: true, stale: false, edgeTap: true }),
  Object.freeze({ col: 3, row: 0, hasSession: true, stale: false, edgeTap: false }),
]);

const PANE_STAGE_MAP = new Map([
  ["1:true", "phone-single"],
  ["2:true", "phone-vertical-split"],
  ["2:false", "tablet-2pane"],
  ["3:false", "desktop-3pane"],
]);

function resolvePaneStage(wasm) {
  if (!wasm) {
    return "phone-single";
  }
  const frame = wasm.projectWorkspaceFrame({
    viewport_w: window.innerWidth || 390,
    viewport_h: window.innerHeight || 844,
    col: 0,
    row: 0,
    has_session: false,
    stale: false,
    edge_tap: false,
  });
  return PANE_STAGE_MAP.get(`${frame.active_cols}:${Boolean(frame.compact_profile)}`) ?? "desktop-3pane";
}

export function createDrawerPanel(ctx) {
  const root = makeEl("div", "zt-list");
  root.id = "drawer-panel";

  // Left-reveal Session Drawer
  const drawerCard = makeEl("div", "zt-panel");
  drawerCard.id = "session-drawer-card";
  const stageBadge = makeEl("span", badgeClass("info"), "phone-single");
  stageBadge.id = "pane-stage-badge";
  drawerCard.append(makePanelHeader("Session Groups & Tmux Picker", stageBadge));

  const renameRow = makeEl("div", "zt-row");
  const renameInput = makeInput("text", "zt-input zt-input-mono", "New session name", "rename-session-input");
  const renameBtn = makeButton("Rename", "zt-btn zt-btn-compact", "rename-session-btn", () => {
    void ctx.renameActiveSession(renameInput.value.trim());
    renameInput.value = "";
  });
  renameRow.append(renameInput, renameBtn);

  const groupsListEl = makeEl("div", "zt-list");
  groupsListEl.id = "session-groups-list";
  drawerCard.append(groupsListEl, renameRow);

  // Coordinate-keyed Junction Preview Lattice
  const latticePanel = makeEl("div", "zt-panel");
  const focusMetaEl = makeEl("span", "zt-meta zt-mono", "focus=0:0");
  focusMetaEl.id = "focus-meta";
  latticePanel.append(makePanelHeader("Junction Preview Lattice (no scale)", focusMetaEl));
  const latticeGridEl = makeEl("div", "zt-lattice-grid");
  latticeGridEl.id = "lattice-grid";
  latticePanel.append(latticeGridEl);

  // 7 Canonical Typed UI Slots strip
  const slotsPanel = makeEl("div", "zt-panel");
  const intentMetaEl = makeEl("span", "zt-micro zt-mono", "intent: none");
  intentMetaEl.id = "intent-meta";
  slotsPanel.append(makePanelHeader("Typed UI Slots", intentMetaEl));
  const slotStripEl = makeEl("div", "zt-slot-strip");
  slotStripEl.id = "slot-strip";
  slotsPanel.append(slotStripEl);

  root.append(drawerCard, latticePanel, slotsPanel);

  function render() {
    stageBadge.textContent = resolvePaneStage(ctx.state.wasm);
    drawerCard.classList.toggle("zt-hidden", !ctx.state.drawerOpen);

    // Opened-first order strictly from decoupled SESSION_GROUPS
    const openSet = new Set(ctx.state.openTabs.map((t) => t.id));
    const orderedSessions = [...ctx.state.sessions].sort((a, b) => {
      const aName = typeof a === "string" ? a : a.sessionName;
      const bName = typeof b === "string" ? b : b.sessionName;
      const aOpen = openSet.has(aName);
      const bOpen = openSet.has(bName);
      if (aOpen !== bOpen) {
        return aOpen ? -1 : 1;
      }
      return aName.localeCompare(bName);
    });

    const groupNodes = orderedSessions.length === 0
      ? [makeEl("div", "zt-meta", "No tmux/Rex sessions loaded.")]
      : orderedSessions.map((entry) => {
          const name = typeof entry === "string" ? entry : entry.sessionName;
          const isRex = typeof entry === "object" && entry.backend === "rex";
          const row = makeEl("div", "zt-host-row");
          const openBtn = makeButton("", "zt-list-row zt-host-select", "", () => {
            void ctx.openSessionTab(name);
          });
          openBtn.dataset.active = String(name === ctx.state.selectedSession);
          const metaText = `${ctx.state.daemonUrl} · ${openSet.has(name) ? "open" : "detached"}`;
          const left = makeEl("div", "");
          left.append(makeEl("div", "zt-mono", name), makeEl("div", "zt-micro", metaText));
          openBtn.append(left, makeEl("span", badgeClass(isRex ? "waiting" : "info"), isRex ? "Rex RO" : "tmux"));
          const detachBtn = makeButton("Close Tab", "zt-btn zt-btn-compact", "", () => {
            void ctx.closeLocalTab(name);
          });
          row.append(openBtn, detachBtn);
          return row;
        });
    groupsListEl.replaceChildren(...groupNodes);

    focusMetaEl.textContent = `focus=${ctx.state.focusCoord}`;
    intentMetaEl.textContent = `intent: ${ctx.state.lastIntentText}`;

    const latticeNodes = INITIAL_LATTICE.map((cell) => {
      const coordKey = `${cell.col}:${cell.row}`;
      const btn = makeButton("", "zt-lattice-cell");
      btn.dataset.focused = String(ctx.state.focusCoord === coordKey);
      const frame = ctx.state.wasm
        ? ctx.state.wasm.projectWorkspaceFrame({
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
          ctx.setBanner("WASM unavailable: lattice policy disabled fail-closed.", true);
          return;
        }
        ctx.state.focusCoord = `${frame.next_focus_col}:${frame.next_focus_row}`;
        if (frame.shift_focus_only) {
          ctx.recordIntent("terminal.shell", "shift-focus", { coordKey });
        } else if (frame.open_session) {
          ctx.recordIntent("terminal.shell", "open-session", { coordKey });
          const fallback = ctx.state.sessions[0];
          const targetName = typeof fallback === "string" ? fallback : fallback?.sessionName;
          if (targetName) {
            void ctx.openSessionTab(targetName);
          }
        }
        render();
      });
      return btn;
    });
    latticeGridEl.replaceChildren(...latticeNodes);

    const slotNodes = CANONICAL_SLOT_IDS.map((slotId) => {
      const chip = makeButton(slotId, "zt-slot-chip", "", () => {
        ctx.recordIntent("terminal.shell", "open-slot", { targetSlot: slotId });
        ctx.activateSlot(slotId);
      });
      chip.dataset.active = String(ctx.state.activeSlotId === slotId);
      return chip;
    });
    slotStripEl.replaceChildren(...slotNodes);
  }

  return Object.freeze({ element: root, render });
}
