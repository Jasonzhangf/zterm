/**
 * Debug Console panel (`terminal.debug-console` slot).
 *
 * Shows bounded `/v1/debug/events` log with filter & JSON export, live WASM metrics,
 * separated `TRANSPORT_CLOSED` vs `TERMINAL_CHANNEL_CLOSED` typed error counters,
 * and Transactional Outbox `/api/v1/deliveries` controls.
 */

import { badgeClass, makeButton, makeEl, makeInput, makePanelHeader } from "./shared.mjs";

export function createDebugPanel(ctx) {
  const root = makeEl("div", "zt-list");
  root.id = "debug-panel";

  // WASM ABI & Typed Error Counters card
  const wasmPanel = makeEl("div", "zt-panel");
  const reloadBtn = makeButton("Reload WASM", "zt-btn zt-btn-compact", "reload-wasm-btn", () => {
    void ctx.loadWasm();
  });
  wasmPanel.append(makePanelHeader("WASM ABI & Layout Profile", reloadBtn));
  const wasmGrid = makeEl("div", "zt-kv-grid");
  wasmGrid.id = "wasm-metrics-grid";
  wasmPanel.append(wasmGrid);

  // Bounded Debug Event Stream
  const eventsPanel = makeEl("div", "zt-panel");
  const refreshEventsBtn = makeButton("Refresh", "zt-btn zt-btn-compact", "refresh-debug-events-btn", () => {
    void ctx.refreshDebugEvents();
  });
  eventsPanel.append(makePanelHeader("Debug Event Stream", refreshEventsBtn));
  const filterRow = makeEl("div", "zt-row");
  const filterInput = makeInput("text", "zt-input zt-input-mono", "Filter events…", "debug-filter-input");
  filterInput.addEventListener("input", () => render());
  const exportBtn = makeButton("Export JSON", "zt-btn zt-btn-compact", "debug-export-btn", () => {
    exportOut.value = JSON.stringify(ctx.state.debugEvents, null, 2);
    exportOut.classList.remove("zt-hidden");
  });
  filterRow.append(filterInput, exportBtn);
  const eventsListEl = makeEl("div", "zt-list");
  eventsListEl.id = "debug-events-list";
  const exportOut = makeEl("textarea", "zt-input zt-input-mono zt-textarea zt-hidden");
  exportOut.id = "debug-export-output";
  exportOut.readOnly = true;
  eventsPanel.append(filterRow, eventsListEl, exportOut);

  // Deliveries Outbox card
  const deliveryPanel = makeEl("div", "zt-panel");
  const refreshDelBtn = makeButton("Refresh", "zt-btn zt-btn-compact", "refresh-deliveries-btn", () => {
    void ctx.refreshDeliveries();
  });
  deliveryPanel.append(makePanelHeader("Deliveries Outbox", refreshDelBtn));
  const formRow = makeEl("div", "zt-row zt-row-wrap");
  const deliveryIdInput = makeInput("text", "zt-input zt-input-mono", "Request ID", "delivery-id-input");
  const deliveryPayloadInput = makeInput("text", "zt-input", "payload text", "delivery-payload-input");
  const sendDelBtn = makeButton("Send Delivery", "zt-btn zt-btn-primary", "send-delivery-btn", () => {
    const id = deliveryIdInput.value.trim() || `ui-${Date.now()}`;
    const payload = deliveryPayloadInput.value.trim() || "ping";
    deliveryIdInput.value = "";
    deliveryPayloadInput.value = "";
    void ctx.sendDelivery(id, payload);
  });
  formRow.append(deliveryIdInput, deliveryPayloadInput, sendDelBtn);
  const deliveryStatsEl = makeEl("div", "zt-meta zt-mono", "total=0 dlq=0");
  deliveryStatsEl.id = "delivery-stats";
  const deliveriesListEl = makeEl("div", "zt-list");
  deliveriesListEl.id = "deliveries-list";
  deliveryPanel.append(formRow, deliveryStatsEl, deliveriesListEl);

  root.append(wasmPanel, eventsPanel, deliveryPanel);

  function render() {
    const layout = ctx.state.wasm
      ? ctx.state.wasm.projectWorkspaceFrame({
          viewport_w: window.innerWidth || 390,
          viewport_h: window.innerHeight || 844,
          col: 0,
          row: 0,
          has_session: false,
          stale: false,
          edge_tap: false,
        })
      : null;

    const rtt = ctx.state.inputRttStats ?? { lastMs: null, p50Ms: null, p95Ms: null, count: 0 };
    const fmtRtt = (v) => (typeof v === "number" ? `${v}ms` : "—");
    const rttCards = [
      ["Input RTT Last", fmtRtt(rtt.lastMs)],
      ["Input RTT P50", fmtRtt(rtt.p50Ms)],
      ["Input RTT P95", fmtRtt(rtt.p95Ms)],
    ];

    const metrics = ctx.state.wasm
      ? [
          ["WASM ABI", `v${ctx.state.wasm.abiVersion}`],
          ["WASM Imports", String(ctx.state.wasm.importsCount)],
          ["Protocol Major", String(ctx.state.wasm.protocolMajor)],
          ["Rex API Revision", String(ctx.state.wasm.rexApiRevision)],
          ["Layout Profile", layout?.compact_profile ? "compact" : "wide"],
          ["Active Cols", String(layout?.active_cols ?? 0)],
          ...rttCards,
          ["TRANSPORT_CLOSED", String(ctx.state.transportClosedCount)],
          ["TERMINAL_CHANNEL_CLOSED", String(ctx.state.channelClosedCount)],
        ]
      : [
          ["WASM Status", "FAIL-CLOSED"],
          ["Error", ctx.state.wasmError ?? "not loaded"],
          ...rttCards,
          ["TRANSPORT_CLOSED", String(ctx.state.transportClosedCount)],
          ["TERMINAL_CHANNEL_CLOSED", String(ctx.state.channelClosedCount)],
        ];

    const kvNodes = metrics.map(([k, v]) => {
      const card = makeEl("div", "zt-kv-card");
      card.append(makeEl("span", "zt-micro", k), makeEl("span", "zt-kv-value", v));
      return card;
    });
    wasmGrid.replaceChildren(...kvNodes);

    const query = filterInput.value.trim().toLowerCase();
    const filtered = ctx.state.debugEvents.filter((ev) =>
      query.length === 0 ? true : JSON.stringify(ev).toLowerCase().includes(query),
    );
    const evNodes = filtered.slice(-30).map((ev) => {
      const row = makeEl("div", "zt-list-row zt-list-row-static");
      row.append(
        makeEl("span", "zt-mono zt-micro", String(ev.kind ?? ev.event ?? ev.path ?? "event")),
        makeEl("span", "zt-micro", String(ev.message ?? ev.status ?? "")),
      );
      return row;
    });
    eventsListEl.replaceChildren(
      ...(evNodes.length > 0 ? evNodes : [makeEl("div", "zt-meta", "No debug events match filter.")]),
    );

    deliveryStatsEl.textContent = ctx.state.deliveryStats;
    const delNodes = ctx.state.deliveries.map((item) => {
      const row = makeEl("div", "zt-list-row zt-list-row-static");
      const left = makeEl("div", "");
      left.append(
        makeEl("div", "zt-mono", String(item.clientRequestId ?? item.messageId ?? "item")),
        makeEl("div", "zt-micro", String(item.payload ?? "")),
      );
      row.append(left, makeEl("span", badgeClass("info"), String(item.state ?? "received")));
      return row;
    });
    deliveriesListEl.replaceChildren(
      ...(delNodes.length > 0 ? delNodes : [makeEl("div", "zt-meta", "No deliveries recorded yet.")]),
    );
  }

  return Object.freeze({ element: root, render });
}
