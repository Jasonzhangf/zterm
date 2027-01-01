/**
 * Dumb PEP workspace view-model projector for zterm v3.
 *
 * Strictly delegates all layout-profile and preview-lattice policy decisions
 * to the `v3/packages/runtime` WASM bridge (`bridge.projectWorkspaceFrame`).
 * - Zero JS policy fallbacks if the bridge is missing or fails.
 * - Keeps `OPEN_TABS` and `SESSION_GROUPS` completely decoupled.
 * - Emits coordinate-keyed lattice cells with NO `scale` property.
 * - Edge tap emits `shift-focus` intent only; stale cells render `+`.
 */

import { loadWasmBridge } from "../../runtime/src/index.mjs";
import { resolveThemeTokens } from "./design-tokens.mjs";
import { UiKitError, createTypedIntent } from "./slot-registry.mjs";

export const LATTICE_GLYPH_TABLE = new Map([
  [0, Object.freeze({ code: 0, kind: "empty", label: "", isStale: false })],
  [1, Object.freeze({ code: 1, kind: "live", label: "", isStale: false })],
  [2, Object.freeze({ code: 2, kind: "stale", label: "+", isStale: true })],
]);

const PROFILE_NAME_TABLE = new Map([
  [true, "compact"],
  [false, "wide"],
]);

const CELL_INTENT_TABLE = new Map([
  ["true:false", "shift-focus"],
  ["false:true", "open-session"],
  ["false:false", null],
]);

function assertWasmBridge(bridge) {
  if (!bridge || typeof bridge.projectWorkspaceFrame !== "function") {
    throw new UiKitError(
      "WASM_BRIDGE_REQUIRED",
      "workspace projector requires a runtime WASM bridge with projectWorkspaceFrame()",
    );
  }
  return bridge;
}

function assertNonNegInt(value, fieldName) {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new UiKitError("INVALID_PROJECTION_INPUT", `${fieldName} must be a non-negative integer`, {
      fieldName,
      value,
    });
  }
  return value;
}

/**
 * Project `OPEN_TABS` independently from `SESSION_GROUPS`.
 * Returns a fresh frozen view array without mutating the source list.
 *
 * @param {Array<{ id: string, title: string, active?: boolean, pinned?: boolean }>} tabs
 */
export function projectOpenTabs(tabs = []) {
  if (!Array.isArray(tabs)) {
    throw new UiKitError("INVALID_OPEN_TABS", "openTabs must be an array");
  }
  const projected = tabs.map((tab, index) => {
    if (!tab || typeof tab.id !== "string" || tab.id.length === 0) {
      throw new UiKitError("INVALID_TAB_ITEM", `openTabs[${index}] requires a non-empty string id`, {
        index,
      });
    }
    return Object.freeze({
      collection: "OPEN_TABS",
      id: tab.id,
      title: typeof tab.title === "string" ? tab.title : tab.id,
      active: Boolean(tab.active),
      pinned: Boolean(tab.pinned),
      order: index,
    });
  });
  return Object.freeze(projected);
}

/**
 * Project `SESSION_GROUPS` independently from `OPEN_TABS`.
 * Returns a fresh frozen view array without mutating the source list.
 *
 * @param {Array<{ id: string, label: string, collapsed?: boolean, sessionIds?: string[] }>} groups
 */
export function projectSessionGroups(groups = []) {
  if (!Array.isArray(groups)) {
    throw new UiKitError("INVALID_SESSION_GROUPS", "sessionGroups must be an array");
  }
  const projected = groups.map((group, index) => {
    if (!group || typeof group.id !== "string" || group.id.length === 0) {
      throw new UiKitError(
        "INVALID_GROUP_ITEM",
        `sessionGroups[${index}] requires a non-empty string id`,
        { index },
      );
    }
    const members = Array.isArray(group.sessionIds) ? Object.freeze([...group.sessionIds]) : Object.freeze([]);
    return Object.freeze({
      collection: "SESSION_GROUPS",
      id: group.id,
      label: typeof group.label === "string" ? group.label : group.id,
      collapsed: Boolean(group.collapsed),
      sessionIds: members,
      order: index,
    });
  });
  return Object.freeze(projected);
}

function buildCellViewFromFrame(cell, frame, seq) {
  const glyph = LATTICE_GLYPH_TABLE.get(frame.glyph_mode);
  if (!glyph) {
    throw new UiKitError(
      "UNKNOWN_GLYPH_MODE",
      `WASM returned unsupported lattice glyph_mode: ${String(frame.glyph_mode)}`,
      { glyphMode: frame.glyph_mode },
    );
  }
  const intentKey = `${Boolean(frame.shift_focus_only)}:${Boolean(frame.open_session)}`;
  const intentType = CELL_INTENT_TABLE.get(intentKey) ?? null;
  const intent = intentType
    ? createTypedIntent(
        "terminal.shell",
        intentType,
        {
          coordKey: `${cell.col}:${cell.row}`,
          col: frame.next_focus_col,
          row: frame.next_focus_row,
        },
        { seq },
      )
    : null;

  return Object.freeze({
    coordKey: `${cell.col}:${cell.row}`,
    col: cell.col,
    row: cell.row,
    glyphMode: glyph.code,
    glyphKind: glyph.kind,
    label: glyph.label,
    isStale: glyph.isStale,
    shiftFocusOnly: Boolean(frame.shift_focus_only),
    openSession: Boolean(frame.open_session),
    nextFocusCol: frame.next_focus_col,
    nextFocusRow: frame.next_focus_row,
    intent,
  });
}

/**
 * Evaluate one coordinate-keyed preview lattice cell through the runtime WASM bridge.
 * Never emits a `scale` transform property.
 *
 * @param {ReturnType<typeof loadWasmBridge>} bridge
 * @param {{
 *   viewportW: number,
 *   viewportH: number,
 *   col: number,
 *   row: number,
 *   hasSession: boolean,
 *   stale: boolean,
 *   edgeTap: boolean,
 *   seq?: number
 * }} input
 */
export function projectLatticeCell(bridge, input) {
  const checkedBridge = assertWasmBridge(bridge);
  const viewportW = assertNonNegInt(input?.viewportW, "viewportW");
  const viewportH = assertNonNegInt(input?.viewportH, "viewportH");
  const col = assertNonNegInt(input?.col, "col");
  const row = assertNonNegInt(input?.row, "row");
  const seq = assertNonNegInt(input?.seq ?? 0, "seq");

  const frame = checkedBridge.projectWorkspaceFrame({
    viewport_w: viewportW,
    viewport_h: viewportH,
    col,
    row,
    has_session: Boolean(input.hasSession),
    stale: Boolean(input.stale),
    edge_tap: Boolean(input.edgeTap),
  });

  return Object.freeze({
    layout: Object.freeze({
      activeCols: frame.active_cols,
      compactProfile: Boolean(frame.compact_profile),
      profileName: PROFILE_NAME_TABLE.get(Boolean(frame.compact_profile)),
    }),
    cell: buildCellViewFromFrame({ col, row }, frame, seq),
  });
}

/**
 * Project a full immutable workspace view-model backed by the real WASM bridge.
 *
 * @param {ReturnType<typeof loadWasmBridge>} bridge
 * @param {{
 *   theme?: "dark" | "light",
 *   viewportW: number,
 *   viewportH: number,
 *   openTabs?: Array<{ id: string, title: string, active?: boolean, pinned?: boolean }>,
 *   sessionGroups?: Array<{ id: string, label: string, collapsed?: boolean, sessionIds?: string[] }>,
 *   cells?: Array<{ col: number, row: number, hasSession: boolean, stale: boolean, edgeTap: boolean }>,
 *   seq?: number
 * }} input
 */
export function projectWorkspaceSnapshot(bridge, input) {
  const checkedBridge = assertWasmBridge(bridge);
  const viewportW = assertNonNegInt(input?.viewportW, "viewportW");
  const viewportH = assertNonNegInt(input?.viewportH, "viewportH");
  const seq = assertNonNegInt(input?.seq ?? 0, "seq");
  const theme = resolveThemeTokens(input?.theme ?? "dark");
  const openTabs = projectOpenTabs(input?.openTabs ?? []);
  const sessionGroups = projectSessionGroups(input?.sessionGroups ?? []);
  const rawCells = input?.cells ?? [];
  if (!Array.isArray(rawCells)) {
    throw new UiKitError("INVALID_CELLS_LIST", "cells must be an array");
  }

  const baseFrame = checkedBridge.projectWorkspaceFrame({
    viewport_w: viewportW,
    viewport_h: viewportH,
    col: 0,
    row: 0,
    has_session: false,
    stale: false,
    edge_tap: false,
  });

  const lattice = rawCells.map((cell, index) => {
    const res = projectLatticeCell(checkedBridge, {
      viewportW,
      viewportH,
      col: cell.col,
      row: cell.row,
      hasSession: cell.hasSession,
      stale: cell.stale,
      edgeTap: cell.edgeTap,
      seq: seq + index,
    });
    return res.cell;
  });

  return Object.freeze({
    theme,
    layout: Object.freeze({
      viewportWidth: viewportW,
      viewportHeight: viewportH,
      activeCols: baseFrame.active_cols,
      compactProfile: Boolean(baseFrame.compact_profile),
      profileName: PROFILE_NAME_TABLE.get(Boolean(baseFrame.compact_profile)),
    }),
    openTabs,
    sessionGroups,
    lattice: Object.freeze(lattice),
  });
}

/**
 * Convenience factory binding a runtime WASM bridge instance (loaded fail-closed
 * via `@zterm/v3-runtime` when omitted).
 *
 * @param {ReturnType<typeof loadWasmBridge>} [bridge]
 */
export function createWorkspaceProjector(bridge = loadWasmBridge()) {
  const checkedBridge = assertWasmBridge(bridge);
  return Object.freeze({
    projectCell: (input) => projectLatticeCell(checkedBridge, input),
    projectSnapshot: (input) => projectWorkspaceSnapshot(checkedBridge, input),
    projectOpenTabs,
    projectSessionGroups,
  });
}
