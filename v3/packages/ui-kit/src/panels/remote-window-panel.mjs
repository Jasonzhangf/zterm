/**
 * Remote Window Overlay panel (`terminal.remote-window` slot).
 *
 * Implements 3-layer IME-safe viewport decoupling:
 * - Outer container keeps stable `paddingBottom` from `--zt-ime-inset-px`.
 * - Pan layer applies net keyboard delta only (zero scale drift).
 * - Touch layer maps normalized [0..10000] pointer coordinates against visible media DOM rect
 *   and submits live `windowBounds` + monotonic `generation` fencing (never stale `windowBoundsTopLeftPx`).
 */

import { badgeClass, makeButton, makeEl, makePanelHeader } from "./shared.mjs";

const ABR_TIERS = Object.freeze(["auto", "720p", "480p", "low"]);

export function createRemoteWindowPanel(ctx) {
  const root = makeEl("div", "zt-panel");
  root.id = "remote-window-panel";

  const statusBadge = makeEl("span", "zt-badge", "idle");
  statusBadge.id = "rw-stream-badge";
  root.append(makePanelHeader("Remote Window Overlay", statusBadge));

  const ctrlRow = makeEl("div", "zt-row zt-row-wrap");
  const catalogBtn = makeButton("Load Catalog", "zt-btn zt-btn-compact", "rw-catalog-btn", () => {
    void ctx.refreshRemoteCatalog();
  });
  const shotBtn = makeButton("Preview Frame", "zt-btn zt-btn-compact", "rw-screenshot-btn", () => {
    void ctx.captureRemoteScreenshot();
  });
  const startBtn = makeButton("Start Stream", "zt-btn zt-btn-primary zt-btn-compact", "rw-start-btn", () => {
    void ctx.startRemoteStream();
  });
  const stopBtn = makeButton("Stop", "zt-btn zt-btn-compact", "rw-stop-btn", () => {
    void ctx.stopRemoteStream();
  });
  ctrlRow.append(catalogBtn, shotBtn, startBtn, stopBtn);

  const abrRow = makeEl("div", "zt-row zt-row-wrap");
  abrRow.append(makeEl("span", "zt-micro", "ABR:"));
  const abrButtons = new Map();
  for (const tier of ABR_TIERS) {
    const btn = makeButton(tier, "zt-btn zt-btn-compact zt-btn-toggle", `rw-abr-${tier}`, () => {
      ctx.state.remoteAbrTier = tier;
      render();
    });
    abrButtons.set(tier, btn);
    abrRow.append(btn);
  }

  const catalogListEl = makeEl("div", "zt-list");
  catalogListEl.id = "rw-catalog-list";

  // 3-layer IME-safe viewport container
  const outerLayer = makeEl("div", "zt-rw-outer");
  outerLayer.id = "rw-viewport-outer";
  const panLayer = makeEl("div", "zt-rw-pan");
  const previewImg = makeEl("img", "zt-rw-media");
  previewImg.id = "rw-preview-img";
  previewImg.alt = "Remote window preview frame";
  previewImg.addEventListener("click", (event) => {
    const rect = previewImg.getBoundingClientRect?.();
    const normX = rect && rect.width > 0 ? Math.round(((event.clientX - rect.left) / rect.width) * 10_000) : 5000;
    const normY = rect && rect.height > 0 ? Math.round(((event.clientY - rect.top) / rect.height) * 10_000) : 5000;
    void ctx.sendRemoteTouch(
      Math.max(0, Math.min(10_000, normX)),
      Math.max(0, Math.min(10_000, normY)),
    );
  });
  panLayer.append(previewImg);
  outerLayer.append(panLayer);

  const boundsMetaEl = makeEl("div", "zt-micro zt-mono", "windowBounds: none · generation=0");
  boundsMetaEl.id = "rw-bounds-meta";

  root.append(ctrlRow, abrRow, catalogListEl, outerLayer, boundsMetaEl);

  function render() {
    const streaming = Boolean(ctx.state.remoteStreamActive);
    statusBadge.className = badgeClass(streaming ? "success" : "neutral");
    statusBadge.textContent = streaming ? `streaming (${ctx.state.remoteAbrTier})` : "idle";
    for (const [tier, btn] of abrButtons.entries()) {
      btn.setAttribute("aria-pressed", String(ctx.state.remoteAbrTier === tier));
    }

    const items = ctx.state.remoteCatalog.map((win) => {
      const id = String(win.windowId ?? win.id ?? "");
      const row = makeButton("", "zt-list-row", "", () => {
        ctx.state.remoteWindowId = id;
        ctx.state.remoteWindowBounds = win.windowBounds ?? win.bounds ?? null;
        render();
        void ctx.captureRemoteScreenshot();
      });
      row.dataset.active = String(id === ctx.state.remoteWindowId);
      const b = win.windowBounds ?? win.bounds;
      const dim = b ? `${b.width}x${b.height}` : "—";
      row.append(makeEl("span", "zt-mono", String(win.title ?? id)), makeEl("span", "zt-micro", dim));
      return row;
    });
    catalogListEl.replaceChildren(
      ...(items.length > 0 ? items : [makeEl("div", "zt-meta", "Click Load Catalog to list safe preview targets.")]),
    );

    if (ctx.state.remoteScreenshotDataUrl) {
      previewImg.src = ctx.state.remoteScreenshotDataUrl;
    }
    const b = ctx.state.remoteWindowBounds;
    const bLabel = b ? `${b.x},${b.y} ${b.width}x${b.height}` : "none";
    boundsMetaEl.textContent = `windowBounds: ${bLabel} · gen=${ctx.state.remoteGeneration} · lastTouch=${ctx.state.remoteLastTouch}`;
  }

  return Object.freeze({ element: root, render });
}
