/**
 * Typed UI Slot Registry for zterm v3 shared interface.
 *
 * Enforces:
 * - Closed set of canonical slot IDs declared in `SLOT_SPECS`.
 * - Fail-closed rejection of unknown, duplicate, or missing slots.
 * - Immutable snapshot input (rejects raw socket/store/transport injection).
 * - Typed frozen intent descriptors out (zero DOM `CustomEvent` bypasses).
 */

export class UiKitError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {unknown} [detail]
   */
  constructor(code, message, detail = null) {
    super(message);
    this.name = "UiKitError";
    this.code = code;
    this.detail = detail;
  }
}

export const CANONICAL_SLOT_IDS = Object.freeze([
  "terminal.debug-console",
  "terminal.session-drawer",
  "terminal.file-browser",
  "settings.update",
  "terminal.remote-window",
  "terminal.quickbar",
  "terminal.shell",
]);

const SLOT_SPEC_LIST = Object.freeze([
  Object.freeze({
    id: "terminal.debug-console",
    region: "drawer-bottom",
    surfaceRole: "surface",
    allowedIntents: Object.freeze(["clear-log", "toggle-filter", "copy-diagnostic", "close-slot"]),
  }),
  Object.freeze({
    id: "terminal.session-drawer",
    region: "sidebar-left",
    surfaceRole: "surface",
    allowedIntents: Object.freeze([
      "select-session",
      "create-session",
      "archive-session",
      "toggle-group",
      "close-slot",
    ]),
  }),
  Object.freeze({
    id: "terminal.file-browser",
    region: "drawer-right",
    surfaceRole: "surface",
    allowedIntents: Object.freeze(["navigate-path", "request-transfer", "refresh-dir", "close-slot"]),
  }),
  Object.freeze({
    id: "settings.update",
    region: "modal",
    surfaceRole: "surfaceRaised",
    allowedIntents: Object.freeze(["check-update", "apply-ota", "dismiss-update"]),
  }),
  Object.freeze({
    id: "terminal.remote-window",
    region: "stage-main",
    surfaceRole: "background",
    allowedIntents: Object.freeze([
      "pointer-norm-input",
      "keyboard-input",
      "resize-viewport",
      "release-focus",
    ]),
  }),
  Object.freeze({
    id: "terminal.quickbar",
    region: "bar-bottom",
    surfaceRole: "surfaceRaised",
    allowedIntents: Object.freeze(["send-key-combo", "toggle-ime", "open-slot"]),
  }),
  Object.freeze({
    id: "terminal.shell",
    region: "root",
    surfaceRole: "background",
    allowedIntents: Object.freeze([
      "select-tab",
      "close-tab",
      "shift-focus",
      "open-session",
      "open-slot",
      "close-slot",
    ]),
  }),
]);

export const SLOT_SPECS = new Map(SLOT_SPEC_LIST.map((spec) => [spec.id, spec]));

const FORBIDDEN_SNAPSHOT_KEYS = new Set([
  "socket",
  "ws",
  "webrtc",
  "transport",
  "store",
  "dispatch",
  "customEvent",
  "eventBus",
  "rawClient",
]);

function deepFreezeValue(value, seen = new WeakSet()) {
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return value;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    return Object.freeze(value.map((item) => deepFreezeValue(item, seen)));
  }
  const out = {};
  for (const key of Object.keys(value)) {
    out[key] = deepFreezeValue(value[key], seen);
  }
  return Object.freeze(out);
}

function assertSnapshotPurity(snapshot) {
  if (snapshot === null || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new UiKitError("INVALID_SNAPSHOT", "slot snapshot must be a plain object");
  }
  for (const key of Object.keys(snapshot)) {
    if (FORBIDDEN_SNAPSHOT_KEYS.has(key)) {
      throw new UiKitError(
        "FORBIDDEN_SNAPSHOT_KEY",
        `slot snapshot must not expose raw IO/store key "${key}"`,
        { key },
      );
    }
    if (typeof snapshot[key] === "function") {
      throw new UiKitError(
        "FORBIDDEN_SNAPSHOT_FUNCTION",
        `slot snapshot must contain immutable data only, found function at "${key}"`,
        { key },
      );
    }
  }
}

function assertCanonicalSlotId(slotId) {
  const spec = SLOT_SPECS.get(slotId);
  if (!spec) {
    throw new UiKitError("UNKNOWN_SLOT_ID", `unrecognized UI slot id: "${String(slotId)}"`, {
      slotId,
    });
  }
  return spec;
}

/**
 * Construct a strict typed intent descriptor (never emits DOM `CustomEvent`).
 *
 * @param {string} slotId
 * @param {string} intentType
 * @param {Record<string, unknown>} [payload={}]
 * @param {{ seq?: number, correlationId?: string | null }} [meta={}]
 */
export function createTypedIntent(slotId, intentType, payload = {}, meta = {}) {
  const spec = assertCanonicalSlotId(slotId);
  if (!spec.allowedIntents.includes(intentType)) {
    throw new UiKitError(
      "DISALLOWED_INTENT",
      `intent "${String(intentType)}" is not permitted for slot "${slotId}"`,
      { slotId, intentType, allowed: spec.allowedIntents },
    );
  }
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
    throw new UiKitError("INVALID_INTENT_PAYLOAD", "intent payload must be a plain object", {
      slotId,
      intentType,
    });
  }
  const seq = meta.seq ?? 0;
  if (typeof seq !== "number" || !Number.isInteger(seq) || seq < 0) {
    throw new UiKitError("INVALID_INTENT_SEQ", "intent seq must be a non-negative integer", { seq });
  }
  return Object.freeze({
    kind: "ui-intent",
    slotId,
    intentType,
    payload: deepFreezeValue(payload),
    seq,
    correlationId: meta.correlationId ?? null,
  });
}

/**
 * Create a Typed UI Slot Registry.
 * Rejects unknown slots, duplicate registrations, missing lookups, and raw store/socket props.
 *
 * @param {Array<{ slotId: string, render: (snapshot: Readonly<Record<string, unknown>>) => unknown }>} [initialEntries=[]]
 */
export function createSlotRegistry(initialEntries = []) {
  const entries = new Map();

  function register(slotId, renderFn) {
    const spec = assertCanonicalSlotId(slotId);
    if (entries.has(slotId)) {
      throw new UiKitError("DUPLICATE_SLOT_ID", `UI slot "${slotId}" is already registered`, {
        slotId,
      });
    }
    if (typeof renderFn !== "function") {
      throw new UiKitError(
        "INVALID_SLOT_RENDERER",
        `UI slot "${slotId}" requires a render function`,
        { slotId },
      );
    }
    const record = Object.freeze({
      slotId: spec.id,
      region: spec.region,
      surfaceRole: spec.surfaceRole,
      allowedIntents: spec.allowedIntents,
      render: renderFn,
    });
    entries.set(slotId, record);
    return record;
  }

  function get(slotId) {
    assertCanonicalSlotId(slotId);
    const record = entries.get(slotId);
    if (!record) {
      throw new UiKitError("MISSING_SLOT", `UI slot "${slotId}" is not registered`, { slotId });
    }
    return record;
  }

  function has(slotId) {
    return entries.has(slotId);
  }

  function list() {
    return Object.freeze(
      [...entries.values()].map((record) =>
        Object.freeze({
          slotId: record.slotId,
          region: record.region,
          surfaceRole: record.surfaceRole,
          allowedIntents: record.allowedIntents,
        }),
      ),
    );
  }

  function renderSlot(slotId, snapshot) {
    const record = get(slotId);
    assertSnapshotPurity(snapshot);
    const frozenSnapshot = deepFreezeValue(snapshot);
    const node = record.render(frozenSnapshot);
    return Object.freeze({
      slotId: record.slotId,
      region: record.region,
      surfaceRole: record.surfaceRole,
      node: deepFreezeValue(node),
    });
  }

  function emitIntent(slotId, intentType, payload = {}, meta = {}) {
    get(slotId);
    return createTypedIntent(slotId, intentType, payload, meta);
  }

  for (const item of initialEntries) {
    if (!item || typeof item !== "object") {
      throw new UiKitError("INVALID_SLOT_ENTRY", "slot entry must be an object");
    }
    register(item.slotId, item.render);
  }

  return Object.freeze({
    register,
    get,
    has,
    list,
    renderSlot,
    emitIntent,
  });
}

/**
 * Build a registry requiring every canonical UI slot to be supplied exactly once.
 *
 * @param {Record<string, (snapshot: Readonly<Record<string, unknown>>) => unknown>} rendererMap
 */
export function createCanonicalSlotRegistry(rendererMap) {
  if (!rendererMap || typeof rendererMap !== "object" || Array.isArray(rendererMap)) {
    throw new UiKitError("INVALID_RENDERER_MAP", "rendererMap must be a plain object");
  }
  const registry = createSlotRegistry();
  for (const key of Object.keys(rendererMap)) {
    registry.register(key, rendererMap[key]);
  }
  const missing = CANONICAL_SLOT_IDS.filter((slotId) => !registry.has(slotId));
  if (missing.length > 0) {
    throw new UiKitError(
      "MISSING_REQUIRED_SLOTS",
      `canonical slot registry missing required slot(s): ${missing.join(", ")}`,
      { missing },
    );
  }
  return registry;
}
