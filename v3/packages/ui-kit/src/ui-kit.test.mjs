import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { loadWasmBridge } from "../../runtime/src/index.mjs";
import {
  CANONICAL_SLOT_IDS,
  DESIGN_FLOOR,
  DESIGN_TOKENS,
  UiKitError,
  WebWasmError,
  createCanonicalSlotRegistry,
  createSlotRegistry,
  createTypedIntent,
  createWorkspaceProjector,
  instantiateWebWasmBytes,
  projectLatticeCell,
  projectOpenTabs,
  projectSessionGroups,
  projectWorkspaceSnapshot,
  resolveThemeTokens,
  tokensToCssVariables,
  verifyDesignFloor,
} from "./index.mjs";

const UI_KIT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const EXPECTED_SLOTS = [
  "terminal.debug-console",
  "terminal.session-drawer",
  "terminal.file-browser",
  "settings.update",
  "terminal.remote-window",
  "terminal.quickbar",
  "terminal.shell",
];

describe("design-tokens (~/.agents/DESIGN.md floor)", () => {
  it("enforces flat, shadowless, gradient-free neutral tokens for dark and light themes", () => {
    for (const themeName of ["dark", "light"]) {
      const tokens = resolveThemeTokens(themeName);
      const report = verifyDesignFloor(tokens);
      assert.equal(report.ok, true, `${themeName} floor violations: ${report.violations.join(",")}`);
      assert.equal(tokens.elevation.boxShadow, "none");
      assert.equal(tokens.elevation.textShadow, "none");
      assert.equal(tokens.elevation.backgroundImage, "none");
      assert.equal(tokens.elevation.backdropFilter, "none");
      assert.equal(tokens.elevation.leftAccentBar, false);
      assert.equal(tokens.elevation.gradientAllowed, false);
      assert.equal(tokens.elevation.glowAllowed, false);
      assert.equal(tokens.elevation.scaleHoverAllowed, false);
      assert.equal(tokens.elevation.neutralSelectionOnly, true);
      assert.notEqual(tokens.colors.selection, tokens.colors.accent);
      assert.ok(tokens.typography.micro.fontSizePx >= DESIGN_FLOOR.minVisibleFontPx);
      assert.ok(tokens.iconPx.inline >= DESIGN_FLOOR.minInlineIconPx);
      assert.ok(tokens.iconPx.touchTargetMin >= DESIGN_FLOOR.minTouchTargetPx);
      assert.ok(tokens.spacingPx.xl <= DESIGN_FLOOR.maxSpacingPx);
    }

    assert.equal(DESIGN_TOKENS.theme, "dark");
    const cssVars = tokensToCssVariables("dark");
    assert.equal(cssVars["--zt-shadow"], "none");
    assert.equal(cssVars["--zt-bg-image"], "none");
    assert.equal(cssVars["--zt-selection"], "#25282b");
    assert.throws(() => resolveThemeTokens("neon-rainbow"), RangeError);
  });

  it("detects violations when flat/neutral/typography floors are mutated", () => {
    const base = resolveThemeTokens("dark");
    const mutated = {
      ...base,
      elevation: { ...base.elevation, boxShadow: "0 4px 12px rgba(0,0,0,0.4)", leftAccentBar: true },
      colors: { ...base.colors, selection: base.colors.accent },
      typography: { ...base.typography, micro: { ...base.typography.micro, fontSizePx: 10 } },
    };
    const report = verifyDesignFloor(mutated);
    assert.equal(report.ok, false);
    assert.ok(report.violations.includes("FLAT_FLOOR_VIOLATION:elevation.boxShadow"));
    assert.ok(report.violations.includes("FLAT_FLOOR_VIOLATION:elevation.leftAccentBar"));
    assert.ok(report.violations.includes("NEUTRAL_SELECTION_VIOLATION:selection_must_be_achromatic"));
    assert.ok(report.violations.includes("NEUTRAL_SELECTION_VIOLATION:selection_matches_accent"));
    assert.ok(report.violations.includes("TYPOGRAPHY_FLOOR_VIOLATION:micro"));
  });
});

describe("slot-registry (typed UI slots, fail-closed, no CustomEvent)", () => {
  it("declares the exact 7 canonical slots and requires all of them in createCanonicalSlotRegistry", () => {
    assert.deepEqual([...CANONICAL_SLOT_IDS], EXPECTED_SLOTS);

    const incomplete = { "terminal.shell": (snap) => ({ ok: true, id: snap.id }) };
    assert.throws(
      () => createCanonicalSlotRegistry(incomplete),
      (err) => err instanceof UiKitError && err.code === "MISSING_REQUIRED_SLOTS",
    );

    const completeMap = Object.fromEntries(
      EXPECTED_SLOTS.map((slotId) => [slotId, (snap) => ({ slotId, label: snap.label })]),
    );
    const registry = createCanonicalSlotRegistry(completeMap);
    assert.equal(registry.list().length, EXPECTED_SLOTS.length);

    const rendered = registry.renderSlot("terminal.quickbar", { label: "Ctrl+C" });
    assert.equal(rendered.slotId, "terminal.quickbar");
    assert.deepEqual(rendered.node, { slotId: "terminal.quickbar", label: "Ctrl+C" });
    assert.equal(Object.isFrozen(rendered.node), true);
  });

  it("rejects unknown, duplicate, and missing slots plus raw socket/store injection", () => {
    const registry = createSlotRegistry();

    assert.throws(
      () => registry.register("terminal.nonexistent", () => null),
      (err) => err instanceof UiKitError && err.code === "UNKNOWN_SLOT_ID",
    );
    assert.throws(
      () => registry.get("settings.update"),
      (err) => err instanceof UiKitError && err.code === "MISSING_SLOT",
    );

    registry.register("settings.update", (snap) => ({ version: snap.version }));
    assert.throws(
      () => registry.register("settings.update", () => null),
      (err) => err instanceof UiKitError && err.code === "DUPLICATE_SLOT_ID",
    );

    assert.throws(
      () => registry.renderSlot("settings.update", { version: "3.0", socket: {} }),
      (err) => err instanceof UiKitError && err.code === "FORBIDDEN_SNAPSHOT_KEY",
    );
    assert.throws(
      () => registry.renderSlot("settings.update", { version: "3.0", onClick: () => {} }),
      (err) => err instanceof UiKitError && err.code === "FORBIDDEN_SNAPSHOT_FUNCTION",
    );
  });

  it("emits strictly typed immutable intent descriptors without CustomEvent", () => {
    const registry = createSlotRegistry([
      { slotId: "terminal.shell", render: (snap) => ({ tab: snap.activeTab }) },
    ]);
    const intent = registry.emitIntent(
      "terminal.shell",
      "select-tab",
      { tabId: "tab-1" },
      { seq: 7, correlationId: "corr-42" },
    );
    assert.equal(intent.kind, "ui-intent");
    assert.equal(intent.slotId, "terminal.shell");
    assert.equal(intent.intentType, "select-tab");
    assert.deepEqual(intent.payload, { tabId: "tab-1" });
    assert.equal(intent.seq, 7);
    assert.equal(intent.correlationId, "corr-42");
    assert.equal(Object.isFrozen(intent), true);
    assert.equal(Object.isFrozen(intent.payload), true);
    assert.equal(intent instanceof Event, false);

    assert.throws(
      () => createTypedIntent("settings.update", "delete-host", {}),
      (err) => err instanceof UiKitError && err.code === "DISALLOWED_INTENT",
    );
  });
});

describe("workspace-projection (WASM-backed layout, decoupled collections, lattice)", () => {
  it("delegates compact/wide layout profile and glyph mode to the real WASM bridge", () => {
    const bridge = loadWasmBridge();
    const projector = createWorkspaceProjector(bridge);

    const compact = projector.projectCell({
      viewportW: 390,
      viewportH: 844,
      col: 1,
      row: 2,
      hasSession: true,
      stale: false,
      edgeTap: false,
    });
    assert.equal(compact.layout.compactProfile, true);
    assert.equal(compact.layout.profileName, "compact");
    assert.equal(compact.layout.activeCols, 1);

    const wide = projector.projectCell({
      viewportW: 1280,
      viewportH: 800,
      col: 1,
      row: 2,
      hasSession: true,
      stale: false,
      edgeTap: false,
    });
    assert.equal(wide.layout.compactProfile, false);
    assert.equal(wide.layout.profileName, "wide");
    assert.equal(wide.layout.activeCols, 3);

    assert.throws(
      () =>
        projectLatticeCell(null, {
          viewportW: 390,
          viewportH: 844,
          col: 0,
          row: 0,
          hasSession: false,
          stale: false,
          edgeTap: false,
        }),
      (err) => err instanceof UiKitError && err.code === "WASM_BRIDGE_REQUIRED",
    );
  });

  it("keeps OPEN_TABS and SESSION_GROUPS strictly decoupled", () => {
    const rawTabs = [{ id: "t1", title: "Shell", active: true }];
    const rawGroups = [{ id: "g1", label: "Studio", sessionIds: ["s1", "s2"] }];

    const tabsView = projectOpenTabs(rawTabs);
    const groupsView = projectSessionGroups(rawGroups);

    rawTabs.push({ id: "t2", title: "Build", active: false });
    rawGroups[0].sessionIds.push("s3");

    assert.equal(tabsView.length, 1);
    assert.equal(tabsView[0].collection, "OPEN_TABS");
    assert.equal("sessionIds" in tabsView[0], false);
    assert.equal(groupsView.length, 1);
    assert.equal(groupsView[0].collection, "SESSION_GROUPS");
    assert.deepEqual(groupsView[0].sessionIds, ["s1", "s2"]);
    assert.equal("active" in groupsView[0], false);

    const bridge = loadWasmBridge();
    const snapshot = projectWorkspaceSnapshot(bridge, {
      viewportW: 390,
      viewportH: 844,
      openTabs: [{ id: "t1", title: "Main", active: true }],
      sessionGroups: [{ id: "g1", label: "Prod", sessionIds: ["s9"] }],
      cells: [],
    });
    assert.notEqual(snapshot.openTabs, snapshot.sessionGroups);
    assert.equal(snapshot.openTabs[0].id, "t1");
    assert.equal(snapshot.sessionGroups[0].id, "g1");
  });

  it("projects coordinate-keyed preview lattice (edge tap -> shift-focus only, stale -> +, no scale)", () => {
    const bridge = loadWasmBridge();
    const snapshot = projectWorkspaceSnapshot(bridge, {
      theme: "dark",
      viewportW: 1280,
      viewportH: 800,
      cells: [
        { col: 0, row: 0, hasSession: false, stale: false, edgeTap: false },
        { col: 1, row: 0, hasSession: true, stale: true, edgeTap: false },
        { col: 2, row: 1, hasSession: true, stale: false, edgeTap: true },
        { col: 3, row: 2, hasSession: true, stale: false, edgeTap: false },
      ],
      seq: 10,
    });

    assert.equal(snapshot.lattice.length, 4);
    for (const cell of snapshot.lattice) {
      assert.equal("scale" in cell, false);
      assert.equal(cell.coordKey, `${cell.col}:${cell.row}`);
    }

    const [emptyCell, staleCell, edgeCell, liveCell] = snapshot.lattice;

    assert.equal(emptyCell.glyphKind, "empty");
    assert.equal(emptyCell.intent, null);

    assert.equal(staleCell.glyphKind, "stale");
    assert.equal(staleCell.label, "+");
    assert.equal(staleCell.isStale, true);
    assert.equal(staleCell.openSession, false);
    assert.equal(staleCell.intent, null);

    assert.equal(edgeCell.shiftFocusOnly, true);
    assert.equal(edgeCell.openSession, false);
    assert.equal(edgeCell.intent?.intentType, "shift-focus");
    assert.equal(edgeCell.intent?.slotId, "terminal.shell");
    assert.equal(edgeCell.intent?.seq, 12);

    assert.equal(liveCell.glyphKind, "live");
    assert.equal(liveCell.openSession, true);
    assert.equal(liveCell.intent?.intentType, "open-session");
  });
});

describe("web shell bundle (index.html, styles.css, wasm-web.mjs, web-app.mjs)", () => {
  it("instantiates real zero-import WASM via browser-safe loader and rejects imports", () => {
    const runtimeBridge = loadWasmBridge();
    const bytes = readFileSync(runtimeBridge.artifactPath);
    const webBridge = instantiateWebWasmBytes(bytes, "test-bytes");
    assert.equal(webBridge.importsCount, 0);
    assert.equal(webBridge.abiVersion, 1);
    assert.equal(webBridge.protocolMajor, 3);
    assert.equal(webBridge.rexApiRevision, 24);
    const frame = webBridge.projectWorkspaceFrame({
      viewport_w: 390,
      viewport_h: 844,
      col: 1,
      row: 0,
      has_session: true,
      stale: true,
      edge_tap: false,
    });
    assert.equal(frame.compact_profile, true);
    assert.equal(frame.glyph_mode, 2);

    const scroll = webBridge.stepScroll({
      current_mode: "follow",
      event: "user-scroll-up",
      total_lines: 200,
      visible_rows: 24,
      current_bottom_index: 199,
      reading_anchor_index: 140,
    });
    assert.equal(scroll.next_mode, "reading");
    assert.equal(scroll.follow_snapped, false);

    const lease = webBridge.evalWidthLease({
      mode: "mirror-fixed",
      now_mono_ms: 1000,
      granted_at_ms: 0,
      last_beat_ms: 900,
      active_generation: 1,
      caller_generation: 1,
      viewport_w: 390,
      viewport_h: 844,
      requested_cols: 48,
      peer_narrowest_cols: 80,
      baseline_cols: 80,
      remaining_holders: 1,
    });
    assert.equal(lease.action, "crop-pan-only");
    assert.equal(lease.should_resize_backend, false);

    const win = webBridge.stepFileWindow({
      queued_bytes: 131_072,
      inflight_chunks: 4,
      total_chunks: 8,
      received_chunks: [[0, 2], [4, 6]],
    });
    assert.equal(win.cumulative_ack_end, 2);
    assert.equal(win.paused, true);

    const touch = webBridge.mapRemoteTouch({
      media_w: 390,
      media_h: 220,
      window_w: 1280,
      window_h: 720,
      touch_x_px: 195,
      touch_y_px: 110,
      prev_ime_inset_px: 0,
      next_ime_inset_px: 80,
      outer_padding_bottom_px: 34,
      ime_visible: true,
      live_bounds_fresh: true,
    });
    assert.equal(touch.touch_mapped, true);
    assert.equal(touch.stable_padding_bottom_px, 34);
    assert.equal(touch.net_ime_delta_px, 80);

    const nextFire = webBridge.recomputeNextFireMs({
      last_fire_mono_ms: 10_000,
      interval_ms: 2_000,
      now_mono_ms: 12_500,
    });
    assert.ok(nextFire.next_fire_mono_ms > 12_500);

    const route = webBridge.selectBestIceRoute({
      endpoint_url: "http://100.86.84.63:18443",
      candidates: [
        { candidate_id: 1, tier_order: 1, sample_cost: 10, enabled: true },
        { candidate_id: 2, tier_order: 4, sample_cost: 40, enabled: true },
      ],
    });
    assert.equal(route.selected_tier, "lan");
    assert.equal(route.found, true);

    // Minimal valid WASM module importing env.f: () -> ()
    const wasmWithImport = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
      0x02, 0x09, 0x01, 0x03, 0x65, 0x6e, 0x76, 0x01, 0x66, 0x00, 0x00,
    ]);
    assert.throws(
      () => instantiateWebWasmBytes(wasmWithImport, "import-probe"),
      (err) => err instanceof WebWasmError && err.code === "WASM_IMPORTS_FORBIDDEN",
    );
  });

  it("keeps styles.css flat, index.html relative, and web-app.mjs free of Node builtins/CustomEvent", () => {
    const css = readFileSync(resolve(UI_KIT_ROOT, "src/styles.css"), "utf8");
    const html = readFileSync(resolve(UI_KIT_ROOT, "index.html"), "utf8");
    const app = readFileSync(resolve(UI_KIT_ROOT, "src/web-app.mjs"), "utf8");
    const wasmWeb = readFileSync(resolve(UI_KIT_ROOT, "src/wasm-web.mjs"), "utf8");

    assert.equal(/box-shadow\s*:/i.test(css), false);
    assert.equal(/text-shadow\s*:/i.test(css), false);
    assert.equal(/linear-gradient|radial-gradient|conic-gradient/i.test(css), false);
    assert.equal(/drop-shadow|backdrop-filter/i.test(css), false);
    assert.equal(/transform\s*:\s*(scale|translateY)/i.test(css), false);

    assert.equal(html.includes("./src/styles.css"), true);
    assert.equal(html.includes("./src/web-app.mjs"), true);
    assert.equal(/https?:\/\//i.test(html), false);

    for (const source of [app, wasmWeb]) {
      assert.equal(/from\s+["']node:/.test(source), false);
      assert.equal(/new\s+CustomEvent/.test(source), false);
      assert.equal(/as\s+unknown\s+as/.test(source), false);
    }
    assert.equal(app.includes("./zterm_v3_abi_wasm.wasm"), true);
    assert.equal(app.includes("adaptive-phone"), true);
    assert.equal(app.includes("mirror-fixed"), true);
    assert.equal(/white-space\s*:\s*pre-wrap/i.test(css), true);
    assert.equal(/overflow-wrap\s*:\s*anywhere/i.test(css), true);
    assert.equal(/\[data-wrap="false"\][\s\S]*white-space\s*:\s*pre/i.test(css), true);
    assert.equal(css.includes("--zt-ime-inset-px"), true);
    assert.equal(css.includes("calc(96px + var(--zt-safe-bottom-px))"), true);
    assert.equal(css.includes("#new-host-label"), true);
    assert.equal(css.includes("flex: 1 1 150px"), true);
    assert.equal(css.includes("bottom: calc(68px + var(--zt-safe-bottom-px))"), true);
    assert.equal(css.includes("overflow-wrap: anywhere"), true);
    assert.equal(css.includes("@media (max-width: 479px)"), true);
    assert.equal(/\.zt-kv-card\s*\{[\s\S]*overflow-wrap:\s*anywhere/i.test(css), true);
  });

  it("mounts web-app.mjs cleanly under a minimal DOM stub with zero ReferenceErrors", async () => {
    const byId = new Map();
    const makeStubEl = (tag) => {
      const classes = new Set();
      const listeners = new Map();
      const attrs = new Map();
      const children = [];
      let idValue = "";
      const el = {
        tagName: tag.toUpperCase(),
        type: "",
        value: "",
        placeholder: "",
        textContent: "",
        dataset: {},
        style: { setProperty() {} },
        children,
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          toggle: (c, force) => {
            const on = force === undefined ? !classes.has(c) : Boolean(force);
            if (on) {
              classes.add(c);
            } else {
              classes.delete(c);
            }
            return on;
          },
          contains: (c) => classes.has(c),
        },
        get id() {
          return idValue;
        },
        set id(v) {
          idValue = String(v);
          if (idValue) {
            byId.set(idValue, el);
          }
        },
        get className() {
          return [...classes].join(" ");
        },
        set className(v) {
          classes.clear();
          for (const part of String(v).split(/\s+/).filter(Boolean)) {
            classes.add(part);
          }
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        addEventListener: (ev, fn) => {
          const list = listeners.get(ev) ?? [];
          list.push(fn);
          listeners.set(ev, list);
        },
        click: () => {
          for (const fn of listeners.get("click") ?? []) {
            fn({ key: "" });
          }
        },
        append: (...nodes) => {
          for (const n of nodes) {
            children.push(n);
            if (n?.id) {
              byId.set(n.id, n);
            }
          }
        },
        replaceChildren: (...nodes) => {
          children.length = 0;
          el.append(...nodes);
        },
      };
      return el;
    };

    const appRoot = makeStubEl("div");
    appRoot.id = "app";
    const storage = new Map();
    const runtimeBridge = loadWasmBridge();
    const wasmBytes = readFileSync(runtimeBridge.artifactPath);

    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;
    const prevFetch = globalThis.fetch;
    globalThis.document = {
      documentElement: makeStubEl("html"),
      getElementById: (id) => byId.get(id) ?? null,
      createElement: makeStubEl,
    };
    globalThis.window = {
      innerWidth: 390,
      innerHeight: 844,
      localStorage: {
        getItem: (k) => storage.get(k) ?? null,
        setItem: (k, v) => storage.set(k, String(v)),
      },
    };
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("zterm_v3_abi_wasm.wasm")) {
        return { ok: true, status: 200, arrayBuffer: async () => wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, outcome: "accept", sessions: [], deliveries: [] }) };
    };
    try {
      await import(`./web-app.mjs?smoke=${Date.now()}`);
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(byId.get("refresh-sessions-btn"));
      assert.ok(byId.get("connect-daemon-btn"));
      assert.ok(byId.get("terminal-buffer"));
      assert.ok(byId.get("wasm-metrics-grid"));
      assert.equal(byId.get("status-banner").textContent.includes("WASM ready"), true);
      assert.equal(byId.get("delivery-id-input").placeholder, "Request ID");
      assert.equal(byId.get("buffer-wrap-btn").textContent, "Wrap");
      assert.equal(byId.get("terminal-buffer").dataset.wrap, "true");
      byId.get("buffer-wrap-btn").click();
      assert.equal(byId.get("buffer-wrap-btn").textContent, "Scroll");
      assert.equal(byId.get("terminal-buffer").dataset.wrap, "false");
      byId.get("buffer-wrap-btn").click();
      assert.equal(byId.get("buffer-wrap-btn").textContent, "Wrap");
      assert.equal(byId.get("terminal-buffer").dataset.wrap, "true");
      assert.ok(byId.get("quick-input-ball"));
      assert.ok(byId.get("ws-tab-schedule"));
      assert.ok(byId.get("ws-tab-files"));
      assert.ok(byId.get("ws-tab-remote"));
      assert.ok(byId.get("rw-viewport-outer"));
      assert.equal(byId.get("quick-input-ball").classList.contains("zt-hidden"), true);
      byId.get("nav-workspace").click();
      assert.equal(byId.get("quick-input-ball").classList.contains("zt-hidden"), false);
      byId.get("ws-tab-schedule").click();
      byId.get("ws-tab-files").click();
      byId.get("ws-tab-remote").click();
      byId.get("ws-tab-none").click();
      byId.get("nav-diagnostics").click();
      assert.equal(byId.get("quick-input-ball").classList.contains("zt-hidden"), true);
      byId.get("theme-toggle-btn").click();
    } finally {
      globalThis.document = prevDocument;
      globalThis.window = prevWindow;
      globalThis.fetch = prevFetch;
    }
  });

  it("handles Wave 10 single-RTT includeBuffer, SSE backoff reset, RTT stats, and localStorage restore", async () => {
    const byId = new Map();
    const makeStubEl = (tag) => {
      const classes = new Set();
      const listeners = new Map();
      const attrs = new Map();
      const children = [];
      let idValue = "";
      const el = {
        tagName: tag.toUpperCase(),
        type: "",
        value: "",
        placeholder: "",
        textContent: "",
        dataset: {},
        style: { setProperty() {} },
        children,
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          toggle: (c, force) => {
            const on = force === undefined ? !classes.has(c) : Boolean(force);
            if (on) {
              classes.add(c);
            } else {
              classes.delete(c);
            }
            return on;
          },
          contains: (c) => classes.has(c),
        },
        get id() {
          return idValue;
        },
        set id(v) {
          idValue = String(v);
          if (idValue) {
            byId.set(idValue, el);
          }
        },
        get className() {
          return [...classes].join(" ");
        },
        set className(v) {
          classes.clear();
          for (const part of String(v).split(/\s+/).filter(Boolean)) {
            classes.add(part);
          }
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        addEventListener: (ev, fn) => {
          const list = listeners.get(ev) ?? [];
          list.push(fn);
          listeners.set(ev, list);
        },
        click: () => {
          for (const fn of listeners.get("click") ?? []) {
            fn({ key: "" });
          }
        },
        append: (...nodes) => {
          for (const n of nodes) {
            children.push(n);
            if (n?.id) {
              byId.set(n.id, n);
            }
          }
        },
        replaceChildren: (...nodes) => {
          children.length = 0;
          el.append(...nodes);
        },
      };
      return el;
    };

    const appRoot = makeStubEl("div");
    appRoot.id = "app";
    const storage = new Map([
      ["zterm.v3.daemonUrl", JSON.stringify("http://127.0.0.1:18333")],
      ["zterm.v3.savedHosts", JSON.stringify([{ id: "legacy-local", label: "Old Local", url: "http://127.0.0.1:18333", kind: "direct", pinned: true, lastUsedAt: 10 }])],
      ["zterm.v3.selectedSession", JSON.stringify("persist-sess")],
      ["zterm.v3.openTabs", JSON.stringify([{ id: "persist-sess", title: "persist-sess" }])],
      ["zterm.v3.widthMode", JSON.stringify("mirror-fixed")],
      ["zterm.v3.theme", JSON.stringify("light")],
    ]);
    const calls = [];
    const sseInstances = [];
    const timeoutDelays = [];
    const intervalDelays = [];
    const runtimeBridge = loadWasmBridge();
    const wasmBytes = readFileSync(runtimeBridge.artifactPath);

    class StubEventSource {
      constructor(url) {
        this.url = url;
        this.closed = false;
        this.onopen = null;
        this.onerror = null;
        this.onmessage = null;
        sseInstances.push(this);
      }
      addEventListener() {}
      close() {
        this.closed = true;
      }
    }

    const prevDocument = globalThis.document;
    const prevWindow = globalThis.window;
    const prevFetch = globalThis.fetch;
    const prevEventSource = globalThis.EventSource;
    const prevSetTimeout = globalThis.setTimeout;
    const prevClearTimeout = globalThis.clearTimeout;
    const prevSetInterval = globalThis.setInterval;
    const prevClearInterval = globalThis.clearInterval;

    globalThis.document = {
      documentElement: makeStubEl("html"),
      getElementById: (id) => byId.get(id) ?? null,
      createElement: makeStubEl,
    };
    globalThis.window = {
      innerWidth: 390,
      innerHeight: 844,
      localStorage: {
        getItem: (k) => storage.get(k) ?? null,
        setItem: (k, v) => storage.set(k, String(v)),
      },
    };
    globalThis.EventSource = StubEventSource;
    const pendingTimeouts = [];
    globalThis.setTimeout = (fn, delay) => {
      timeoutDelays.push(delay);
      const id = pendingTimeouts.length + 1;
      pendingTimeouts.push({ id, fn, cleared: false });
      return id;
    };
    globalThis.clearTimeout = (id) => {
      const entry = pendingTimeouts.find((t) => t.id === id);
      if (entry) {
        entry.cleared = true;
      }
    };
    globalThis.setInterval = (_fn, delay) => {
      intervalDelays.push(delay);
      return 1;
    };
    globalThis.clearInterval = () => {};

    let inlineBufferEnabled = true;
    globalThis.fetch = async (url, options = {}) => {
      const u = String(url);
      if (u.endsWith("zterm_v3_abi_wasm.wasm")) {
        return {
          ok: true,
          status: 200,
          arrayBuffer: async () =>
            wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
        };
      }
      calls.push({ url: u, method: options.method ?? "GET", body: options.body ? JSON.parse(options.body) : null });
      if (u.endsWith("/v1/handshake")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ outcome: "accept", payload: { protocolMajor: 3, rexApiRevision: 24 } }),
        };
      }
      if (u.endsWith("/v1/sessions")) {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, sessions: [{ sessionName: "persist-sess", backend: "tmux" }] }),
        };
      }
      if (u.endsWith("/input") || u.endsWith("/keys")) {
        const resp = { ok: true };
        if (inlineBufferEnabled) {
          resp.buffer = {
            head: { revision: 9, cols: 80, rows: 24 },
            sync: { frameChunkCount: 1 },
            lines: ["INLINE_OK_1"],
          };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify(resp) };
      }
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            head: { revision: 10, cols: 80, rows: 24 },
            sync: { frameChunkCount: 1 },
            lines: ["FALLBACK_OK_2"],
          }),
      };
    };

    try {
      await import(`./web-app.mjs?w10=${Date.now()}`);
      await new Promise((r) => prevSetTimeout(r, 20));

      // Restored persisted settings (beta.3 daemonUrl preserved, Mac Studio Persistent v3 merged)
      assert.equal(byId.get("daemon-url-input").value, "http://127.0.0.1:18333");
      assert.equal(byId.get("session-name-input").value, "persist-sess");
      assert.equal(byId.get("width-mirror-btn").getAttribute("aria-pressed"), "true");
      assert.equal(byId.get("theme-toggle-btn").textContent, "Dark");

      // Upgraded savedHosts preserve existing entry AND merge Mac Studio Persistent v3
      const hostsText = JSON.stringify(byId.get("saved-hosts-list").children);
      assert.equal(hostsText.includes("Old Local"), true);
      assert.equal(hostsText.includes("Mac Studio Persistent v3"), true);
      assert.equal(hostsText.includes("http://100.66.1.82:18333"), true);

      // Single-RTT includeBuffer on sendCommand -> zero second GET /buffer
      calls.length = 0;
      byId.get("terminal-cmd-input").value = "echo hi";
      byId.get("send-cmd-btn").click();
      await new Promise((r) => prevSetTimeout(r, 20));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].method, "POST");
      assert.equal(calls[0].body.includeBuffer, true);
      assert.equal(byId.get("terminal-buffer").textContent, "INLINE_OK_1");
      assert.equal(byId.get("buffer-meta").textContent.includes("rtt="), true);
      assert.equal(byId.get("buffer-meta").textContent.includes("p50="), true);
      assert.equal(byId.get("buffer-meta").textContent.includes("p95="), true);

      // Single-RTT includeBuffer on sendQuickKey -> zero second GET /buffer
      calls.length = 0;
      byId.get("qb-key-enter")?.click?.();
      byId.get("qb-key-tab").click();
      await new Promise((r) => prevSetTimeout(r, 20));
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url.endsWith("/keys"), true);
      assert.equal(calls[0].body.includeBuffer, true);

      // Fallback GET /buffer when server omits inline buffer
      calls.length = 0;
      inlineBufferEnabled = false;
      byId.get("terminal-cmd-input").value = "echo fallback";
      byId.get("send-cmd-btn").click();
      await new Promise((r) => prevSetTimeout(r, 20));
      assert.equal(calls.length, 2);
      assert.equal(calls[1].url.endsWith("/buffer"), true);
      assert.equal(byId.get("terminal-buffer").textContent, "FALLBACK_OK_2");

      // Trigger SSE open -> error (300ms backoff + 250ms poll) -> reconnect -> error (600ms) -> open resets (300ms)
      const tabBtn = byId.get("open-tabs-bar").children[0].children[0];
      tabBtn.click();
      await new Promise((r) => prevSetTimeout(r, 20));
      assert.equal(sseInstances.length, 1);
      sseInstances[0].onopen();
      sseInstances[0].onerror();
      assert.equal(timeoutDelays.at(-1), 300);
      assert.equal(intervalDelays.at(-1), 250);
      pendingTimeouts.at(-1).fn();
      assert.equal(sseInstances.length, 2);
      sseInstances[1].onerror();
      assert.equal(timeoutDelays.at(-1), 600);
      pendingTimeouts.at(-1).fn();
      assert.equal(sseInstances.length, 3);
      sseInstances[2].onopen();
      sseInstances[2].onerror();
      assert.equal(timeoutDelays.at(-1), 300);

      // Diagnostics renders Input RTT KPI cards
      const diagText = JSON.stringify(byId.get("wasm-metrics-grid").children);
      assert.equal(diagText.includes("Input RTT Last"), true);
      assert.equal(diagText.includes("Input RTT P50"), true);
      assert.equal(diagText.includes("Input RTT P95"), true);

      // Width mode persistence written to localStorage
      byId.get("width-adaptive-btn").click();
      assert.equal(JSON.parse(storage.get("zterm.v3.widthMode")), "adaptive-phone");
      assert.equal(JSON.parse(storage.get("zterm.v3.selectedSession")), "persist-sess");
    } finally {
      globalThis.document = prevDocument;
      globalThis.window = prevWindow;
      globalThis.fetch = prevFetch;
      globalThis.EventSource = prevEventSource;
      globalThis.setTimeout = prevSetTimeout;
      globalThis.clearTimeout = prevClearTimeout;
      globalThis.setInterval = prevSetInterval;
      globalThis.clearInterval = prevClearInterval;
    }
  });
});
