import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_DAEMON_URL,
  MAC_STUDIO_PERSISTENT_URL,
  SSE_BACKOFF_SCHEDULE_MS,
  STORAGE_KEYS,
  TRANSIENT_POLL_MS,
  buildShareLinkUri,
  computeLatencyStats,
  nextSseBackoffMs,
  parseShareLinkUri,
  previewLegacyConfigJson,
  sortHostsPinnedRecent,
  uint8ToBase64,
} from "./shared.mjs";
import { DEFAULT_FILES_ROOT, WIRE_CHUNK_BYTES } from "./files-panel.mjs";

const PANELS_DIR = dirname(fileURLToPath(import.meta.url));
const PANEL_FILES = readdirSync(PANELS_DIR).filter((name) => name.endsWith(".mjs") && !name.endsWith(".test.mjs"));

describe("Wave 8 modular ui-kit panels hygiene & helpers", () => {
  it("contains zero Node builtins, zero CustomEvent, zero as-unknown-as across all panel modules", () => {
    assert.ok(PANEL_FILES.length >= 10, `expected >= 10 panel modules, got ${PANEL_FILES.length}`);
    for (const file of PANEL_FILES) {
      const source = readFileSync(resolve(PANELS_DIR, file), "utf8");
      assert.equal(/from\s+["']node:/.test(source), false, `node builtin in ${file}`);
      assert.equal(/new\s+CustomEvent/.test(source), false, `CustomEvent in ${file}`);
      assert.equal(/as\s+unknown\s+as/.test(source), false, `as unknown as in ${file}`);
    }
  });

  it("round-trips connection share URIs and sorts pinned/recent hosts deterministically", () => {
    const uri = buildShareLinkUri({
      url: "http://100.86.84.63:18443/",
      label: "MacBook Air",
      kind: "tailscale",
      authMode: "token",
      terminalMode: "mirror-fixed",
    });
    const parsed = parseShareLinkUri(uri);
    assert.deepEqual(parsed, {
      label: "MacBook Air",
      url: "http://100.86.84.63:18443",
      kind: "tailscale",
      authMode: "token",
      terminalMode: "mirror-fixed",
    });
    assert.equal(parseShareLinkUri("https://evil.example/connect"), null);

    const sorted = sortHostsPinnedRecent([
      { id: "a", pinned: false, lastUsedAt: 500 },
      { id: "b", pinned: true, lastUsedAt: 10 },
      { id: "c", pinned: false, lastUsedAt: 900 },
      { id: "d", pinned: true, lastUsedAt: 200 },
    ]);
    assert.deepEqual(sorted.map((h) => h.id), ["d", "b", "c", "a"]);
  });

  it("validates read-only legacy config JSON preview and drops unknown compat fields", () => {
    const bad = previewLegacyConfigJson("{broken");
    assert.equal(bad.ok, false);

    const good = previewLegacyConfigJson(
      JSON.stringify({
        hosts: [{ name: "Studio", address: "100.64.0.10:18333" }, { bogus: true }],
        relayAccounts: [{ accountId: "r1" }],
        tmuxSockets: ["/tmp/t.sock"],
        legacyCompat: true,
        sessionTransportToken: "drop-me",
      }),
    );
    assert.equal(good.ok, true);
    assert.equal(good.imported.hosts.length, 1);
    assert.deepEqual(good.droppedKeys, ["legacyCompat", "sessionTransportToken"]);
  });

  it("enforces 16 KiB wire chunk size, uploads scope default, and encodes binary payloads cleanly", () => {
    assert.equal(WIRE_CHUNK_BYTES, 16_384);
    assert.equal(DEFAULT_FILES_ROOT, "uploads");
    assert.equal(uint8ToBase64(new Uint8Array([])), "");
    assert.equal(uint8ToBase64(new Uint8Array([90])), "Wg==");
    assert.equal(uint8ToBase64(new Uint8Array([90, 84])), "WlQ=");
    assert.equal(uint8ToBase64(new Uint8Array([90, 84, 86, 51])), "WlRWMw==");
  });

  it("computes SSE backoff schedule, transient poll cadence, and rolling RTT P50/P95 stats", () => {
    assert.deepEqual([...SSE_BACKOFF_SCHEDULE_MS], [300, 600, 1200, 2500]);
    assert.equal(TRANSIENT_POLL_MS, 250);
    assert.equal(nextSseBackoffMs(0), 300);
    assert.equal(nextSseBackoffMs(1), 600);
    assert.equal(nextSseBackoffMs(2), 1200);
    assert.equal(nextSseBackoffMs(3), 2500);
    assert.equal(nextSseBackoffMs(99), 2500);

    assert.equal(DEFAULT_DAEMON_URL, "http://127.0.0.1:18333");
    assert.equal(MAC_STUDIO_PERSISTENT_URL, "http://100.66.1.82:18333");
    assert.equal(STORAGE_KEYS.selectedSession, "zterm.v3.selectedSession");
    assert.equal(STORAGE_KEYS.widthMode, "zterm.v3.widthMode");

    assert.deepEqual(computeLatencyStats([]), { lastMs: null, p50Ms: null, p95Ms: null, count: 0 });
    assert.deepEqual(computeLatencyStats([42]), { lastMs: 42, p50Ms: 42, p95Ms: 42, count: 1 });
    assert.deepEqual(computeLatencyStats([10, 20, 30, 40, 100]), {
      lastMs: 100,
      p50Ms: 30,
      p95Ms: 100,
      count: 5,
    });
  });
});
