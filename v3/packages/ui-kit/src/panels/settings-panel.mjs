/**
 * Settings / Clipboard Hub / Config Backup / Route Preference / OTA panel (`settings.update` slot).
 *
 * Delegates ICE route selection to WASM `selectIceRoute` when available.
 */

import { badgeClass, makeButton, makeEl, makeInput, makePanelHeader } from "./shared.mjs";

const OTA_BATCHES = Object.freeze([
  Object.freeze({ id: "Batch 0", label: "Emulator L5 Gate", status: "verified", tone: "success" }),
  Object.freeze({ id: "Batch 1", label: "Daemon / CLI / Relay Cutover", status: "verified", tone: "success" }),
  Object.freeze({ id: "Batch 2", label: "Android Canary OTA (.1 rollback)", status: "verified", tone: "success" }),
  Object.freeze({ id: "Batch 3", label: "Desktop Dual-Host Live Proof", status: "active", tone: "warning" }),
  Object.freeze({ id: "Batch 4", label: "Phase 2 iOS/Harmony & Legacy Delete", status: "gated", tone: "neutral" }),
]);

const ROUTE_PREFS = Object.freeze(["auto", "lan", "udp-direct", "rtc-direct", "tailscale", "rtc-relay"]);

export function createSettingsPanel(ctx) {
  const root = makeEl("div", "zt-list");
  root.id = "settings-panel";

  // Appearance & Route Preference
  const prefPanel = makeEl("div", "zt-panel");
  const themeBtn = makeButton("Toggle Theme", "zt-btn zt-btn-compact", "settings-theme-btn", () => {
    ctx.toggleTheme();
  });
  prefPanel.append(makePanelHeader("Appearance & ICE Route Policy", themeBtn));
  const routeRow = makeEl("div", "zt-row zt-row-wrap");
  const routeButtons = new Map();
  for (const pref of ROUTE_PREFS) {
    const btn = makeButton(pref, "zt-btn zt-btn-compact zt-btn-toggle", `route-pref-${pref}`, () => {
      ctx.setRoutePreference(pref);
    });
    routeButtons.set(pref, btn);
    routeRow.append(btn);
  }
  const routeVerdictEl = makeEl("div", "zt-micro zt-mono", "WASM route order: LAN -> UDP direct -> rtc-direct -> Tailscale -> rtc-relay");
  routeVerdictEl.id = "route-verdict-meta";
  prefPanel.append(routeRow, routeVerdictEl);

  // Clipboard Hub Sync
  const clipPanel = makeEl("div", "zt-panel");
  const clipRefreshBtn = makeButton("Refresh", "zt-btn zt-btn-compact", "refresh-clip-btn", () => {
    void ctx.refreshClipboard();
  });
  clipPanel.append(makePanelHeader("Clipboard Hub", clipRefreshBtn));
  const clipRow = makeEl("div", "zt-row");
  const clipInput = makeInput("text", "zt-input zt-input-mono", "Clipboard text to sync", "clip-text-input");
  const clipSendBtn = makeButton("Push", "zt-btn zt-btn-primary zt-btn-compact", "clip-push-btn", () => {
    const text = clipInput.value.trim();
    if (!text) {
      return;
    }
    void ctx.pushClipboard(text);
    clipInput.value = "";
  });
  clipRow.append(clipInput, clipSendBtn);
  const clipListEl = makeEl("div", "zt-list");
  clipListEl.id = "clipboard-list";
  clipPanel.append(clipRow, clipListEl);

  // JSON Config Backup Export / Import
  const backupPanel = makeEl("div", "zt-panel");
  backupPanel.append(makePanelHeader("Config Backup (Export / Import)"));
  const backupArea = makeEl("textarea", "zt-input zt-input-mono zt-textarea");
  backupArea.id = "config-backup-textarea";
  backupArea.placeholder = "Exported JSON config appears here…";
  const backupBtns = makeEl("div", "zt-row");
  backupBtns.append(
    makeButton("Export JSON", "zt-btn", "config-export-btn", () => {
      backupArea.value = ctx.exportConfigJson();
      ctx.setBanner("Exported v3 client config JSON.", false);
    }),
    makeButton("Import JSON", "zt-btn zt-btn-primary", "config-import-btn", () => {
      ctx.importConfigJson(backupArea.value);
    }),
  );
  backupPanel.append(backupArea, backupBtns);

  // Batched OTA status
  const otaPanel = makeEl("div", "zt-panel");
  otaPanel.append(makePanelHeader("Batched OTA Status", makeEl("span", badgeClass("warning"), "Batch 3")));
  const otaListEl = makeEl("div", "zt-list");
  for (const row of OTA_BATCHES) {
    const item = makeEl("div", "zt-list-row zt-list-row-static");
    item.append(makeEl("span", "", `${row.id}: ${row.label}`), makeEl("span", badgeClass(row.tone), row.status));
    otaListEl.append(item);
  }
  otaPanel.append(otaListEl);

  root.append(prefPanel, clipPanel, backupPanel, otaPanel);

  function render() {
    for (const [pref, btn] of routeButtons.entries()) {
      btn.setAttribute("aria-pressed", String(ctx.state.routePref === pref));
    }
    routeVerdictEl.textContent = ctx.state.routeVerdictText;

    const clipNodes = ctx.state.clipboardItems.map((item) => {
      const row = makeEl("div", "zt-list-row zt-list-row-static");
      row.append(
        makeEl("span", "zt-mono", String(item.text ?? "")),
        makeEl("span", "zt-micro zt-mono", String(item.marker ?? "")),
      );
      return row;
    });
    clipListEl.replaceChildren(
      ...(clipNodes.length > 0 ? clipNodes : [makeEl("div", "zt-meta", "No clipboard entries synced yet.")]),
    );
  }

  return Object.freeze({ element: root, render });
}
