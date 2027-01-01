/**
 * Shared pure browser helpers for all zterm v3 UI panels.
 *
 * Strictly zero Node builtins, zero third-party deps, zero CustomEvent.
 * Centralizes DOM creation, storage, HTTP JSON fetch, badge lookup,
 * clipboard bridge access, and deterministic SVG share-code matrix rendering.
 */

export const STORAGE_KEYS = Object.freeze({
  theme: "zterm.v3.theme",
  daemonUrl: "zterm.v3.daemonUrl",
  selectedSession: "zterm.v3.selectedSession",
  widthMode: "zterm.v3.widthMode",
  savedHosts: "zterm.v3.savedHosts",
  snippets: "zterm.v3.snippets",
  routePref: "zterm.v3.routePref",
  openTabs: "zterm.v3.openTabs",
  bufferWrap: "zterm.v3.bufferWrap",
});

export const DEFAULT_DAEMON_URL = "http://127.0.0.1:18333";
export const MAC_STUDIO_PERSISTENT_URL = "http://100.66.1.82:18333";
export const SSE_BACKOFF_SCHEDULE_MS = Object.freeze([300, 600, 1200, 2500]);
export const TRANSIENT_POLL_MS = 250;
export const MAX_RTT_SAMPLES = 64;

export function nextSseBackoffMs(attempt) {
  const safe = Math.max(0, Number.isInteger(attempt) ? attempt : 0);
  const idx = Math.min(safe, SSE_BACKOFF_SCHEDULE_MS.length - 1);
  return SSE_BACKOFF_SCHEDULE_MS[idx];
}

export function computeLatencyStats(samples) {
  const valid = Array.isArray(samples)
    ? samples.filter((v) => typeof v === "number" && Number.isFinite(v) && v >= 0)
    : [];
  if (valid.length === 0) {
    return Object.freeze({ lastMs: null, p50Ms: null, p95Ms: null, count: 0 });
  }
  const sorted = [...valid].sort((a, b) => a - b);
  const lastMs = Math.round(valid[valid.length - 1] * 10) / 10;
  const p50Idx = Math.max(0, Math.ceil(sorted.length * 0.5) - 1);
  const p95Idx = Math.max(0, Math.ceil(sorted.length * 0.95) - 1);
  return Object.freeze({
    lastMs,
    p50Ms: Math.round(sorted[p50Idx] * 10) / 10,
    p95Ms: Math.round(sorted[p95Idx] * 10) / 10,
    count: sorted.length,
  });
}

export const BADGE_CLASS_MAP = new Map([
  ["success", "zt-badge zt-badge-success"],
  ["warning", "zt-badge zt-badge-warning"],
  ["danger", "zt-badge zt-badge-danger"],
  ["info", "zt-badge zt-badge-info"],
  ["waiting", "zt-badge zt-badge-waiting"],
  ["neutral", "zt-badge"],
]);

export function badgeClass(tone = "neutral") {
  return BADGE_CLASS_MAP.get(tone) ?? "zt-badge";
}

export function makeEl(tag, className, text) {
  const node = document.createElement(tag);
  if (className) {
    node.className = className;
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

export function makeButton(label, className = "zt-btn", id = "", onClick = null) {
  const btn = makeEl("button", className, label);
  btn.type = "button";
  if (id) {
    btn.id = id;
  }
  if (typeof onClick === "function") {
    btn.addEventListener("click", onClick);
  }
  return btn;
}

export function makeInput(type, className, placeholder = "", id = "", value = "") {
  const input = makeEl("input", className);
  input.type = type;
  if (id) {
    input.id = id;
  }
  if (placeholder) {
    input.placeholder = placeholder;
  }
  if (value !== undefined && value !== null) {
    input.value = String(value);
  }
  return input;
}

export function makePanelHeader(title, rightNode = null) {
  const header = makeEl("div", "zt-panel-header");
  header.append(makeEl("h2", "zt-section-title", title));
  if (rightNode) {
    header.append(rightNode);
  }
  return header;
}

export function readStorage(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    console.warn("zterm-v3 storage read failed", key, err);
    return fallback;
  }
}

export function writeStorage(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.warn("zterm-v3 storage write failed", key, err);
  }
}

export function normalizeUrl(raw) {
  const trimmed = String(raw ?? "").trim().replace(/\/+$/, "");
  return trimmed || DEFAULT_DAEMON_URL;
}

export async function requestJson(baseUrl, path, options = {}) {
  const url = `${normalizeUrl(baseUrl)}${path}`;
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
    const detail = data?.message ?? data?.error ?? `HTTP ${res.status}`;
    const error = new Error(`${path} -> ${res.status}: ${detail}`);
    error.status = res.status;
    error.code = data?.error ?? data?.code ?? "HTTP_ERROR";
    throw error;
  }
  return data;
}

export function formatBytes(bytes) {
  const n = Number(bytes ?? 0);
  if (n < 1024) {
    return `${n} B`;
  }
  if (n < 1024 * 1024) {
    return `${(n / 1024).toFixed(1)} KiB`;
  }
  return `${(n / (1024 * 1024)).toFixed(2)} MiB`;
}

export function formatRelMs(ms) {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) {
    return "—";
  }
  if (ms < 1000) {
    return `${ms}ms`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1)}s`;
  }
  return `${Math.round(ms / 60_000)}m`;
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function uint8ToBase64(bytes) {
  const chars = [];
  for (let idx = 0; idx < bytes.length; idx += 3) {
    const a = bytes[idx];
    const b = idx + 1 < bytes.length ? bytes[idx + 1] : 0;
    const c = idx + 2 < bytes.length ? bytes[idx + 2] : 0;
    const triplet = (a << 16) | (b << 8) | c;
    chars.push(
      B64_ALPHABET[(triplet >> 18) & 63],
      B64_ALPHABET[(triplet >> 12) & 63],
      idx + 1 < bytes.length ? B64_ALPHABET[(triplet >> 6) & 63] : "=",
      idx + 2 < bytes.length ? B64_ALPHABET[triplet & 63] : "=",
    );
  }
  return chars.join("");
}

export function base64ToText(b64) {
  try {
    const binary = atob(String(b64 ?? ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch (err) {
    console.warn("zterm-v3 base64 decode failed", err);
    return "";
  }
}

export async function copySystemClipboard(text) {
  const value = String(text ?? "");
  if (typeof window !== "undefined" && typeof window.ZTermV3Clipboard?.writeText === "function") {
    window.ZTermV3Clipboard.writeText(value);
    return true;
  }
  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (err) {
      console.warn("zterm-v3 clipboard write fallback", err);
    }
  }
  return false;
}

export async function readSystemClipboard() {
  if (typeof window !== "undefined" && typeof window.ZTermV3Clipboard?.readText === "function") {
    return String(window.ZTermV3Clipboard.readText() ?? "");
  }
  if (typeof navigator !== "undefined" && typeof navigator.clipboard?.readText === "function") {
    try {
      return await navigator.clipboard.readText();
    } catch (err) {
      console.warn("zterm-v3 clipboard read failed", err);
    }
  }
  return "";
}

/**
 * Render a compact deterministic 15x15 flat SVG data matrix representing a share link.
 * Pure visual fingerprint (zero third-party QR dependency).
 */
export function buildShareMatrixSvg(text) {
  const size = 15;
  const cell = 6;
  const dim = size * cell;
  let hash = 2166136261;
  const str = String(text ?? "");
  for (let i = 0; i < str.length; i += 1) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  const svgNs = "http://www.w3.org/2000/svg";
  if (typeof document.createElementNS !== "function") {
    return makeEl("div", "zt-micro zt-mono", `matrix:${hash.toString(16)}`);
  }
  const svg = document.createElementNS(svgNs, "svg");
  svg.setAttribute("viewBox", `0 0 ${dim} ${dim}`);
  svg.setAttribute("width", String(dim));
  svg.setAttribute("height", String(dim));
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", "Connection share matrix");
  svg.setAttribute("class", "zt-share-svg");

  let state = hash || 0x9e3779b9;
  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      const corner =
        (r < 4 && c < 4) ||
        (r < 4 && c >= size - 4) ||
        (r >= size - 4 && c < 4);
      const border = corner && (r === 0 || r === 3 || r === size - 1 || r === size - 4 || c === 0 || c === 3 || c === size - 1 || c === size - 4);
      state = (Math.imul(state ^ (r * 31 + c), 1664525) + 1013904223) >>> 0;
      const filled = border || (!corner && (state & 1) === 1);
      if (filled) {
        const rect = document.createElementNS(svgNs, "rect");
        rect.setAttribute("x", String(c * cell));
        rect.setAttribute("y", String(r * cell));
        rect.setAttribute("width", String(cell - 1));
        rect.setAttribute("height", String(cell - 1));
        rect.setAttribute("fill", "currentColor");
        svg.append(rect);
      }
    }
  }
  return svg;
}

export function sortHostsPinnedRecent(hosts) {
  return [...hosts].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) {
      return a.pinned ? -1 : 1;
    }
    return Number(b.lastUsedAt ?? 0) - Number(a.lastUsedAt ?? 0);
  });
}

export function parseShareLinkUri(raw) {
  const value = String(raw ?? "").trim();
  if (!value.startsWith("zterm://connect")) {
    return null;
  }
  try {
    const parsed = new URL(value);
    const targetUrl = parsed.searchParams.get("url");
    if (!targetUrl) {
      return null;
    }
    return {
      label: parsed.searchParams.get("label") || targetUrl,
      url: normalizeUrl(targetUrl),
      kind: parsed.searchParams.get("kind") || "direct",
      authMode: parsed.searchParams.get("auth") || "token",
      terminalMode: parsed.searchParams.get("mode") || "adaptive-phone",
    };
  } catch (err) {
    console.warn("zterm-v3 share link parse failed", err);
    return null;
  }
}

export function buildShareLinkUri(host) {
  const params = new URLSearchParams({
    url: normalizeUrl(host.url),
    label: String(host.label ?? host.url),
    kind: String(host.kind ?? "direct"),
    auth: String(host.authMode ?? "token"),
    mode: String(host.terminalMode ?? "adaptive-phone"),
  });
  return `zterm://connect?${params.toString()}`;
}

export function previewLegacyConfigJson(rawText) {
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    return { ok: false, error: `Invalid JSON: ${String(err)}`, imported: null, droppedKeys: [] };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Root value must be a JSON object.", imported: null, droppedKeys: [] };
  }
  const allowed = new Set(["hosts", "relayAccounts", "tmuxSockets"]);
  const droppedKeys = Object.keys(parsed).filter((k) => !allowed.has(k));
  const hosts = Array.isArray(parsed.hosts) ? parsed.hosts : [];
  const relayAccounts = Array.isArray(parsed.relayAccounts) ? parsed.relayAccounts : [];
  const tmuxSockets = Array.isArray(parsed.tmuxSockets) ? parsed.tmuxSockets : [];
  return {
    ok: true,
    error: "",
    droppedKeys,
    imported: {
      hosts: hosts.filter((h) => h && typeof h === "object" && (h.address || h.url)),
      relayAccounts,
      tmuxSockets,
    },
  };
}
