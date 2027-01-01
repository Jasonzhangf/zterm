/**
 * One-shot read-only legacy configuration importer.
 *
 * Contract:
 * - Reads legacy host list, Relay accounts, and `zterm.android.daemon.tmux` sockets.
 * - NEVER modifies or deletes the input file.
 * - Ignores unknown legacy compat fields instead of polluting v3 config state.
 * - Fails closed on malformed JSON or invalid fields with exact field-path diagnostics.
 * - Writes the clean v3 config atomically (`temp + fsync + rename`) into a new v3 target directory.
 */

import { randomBytes } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const KNOWN_ROOT_KEYS = new Set(["hosts", "relayAccounts", "tmuxSockets"]);
const ALLOWED_RELAY_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);

export const V3_CONFIG_FILENAME = "v3-config.json";

export class LegacyImportError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Array<{ field: string, message: string }>} errors
   */
  constructor(code, message, errors = []) {
    super(message);
    this.name = "LegacyImportError";
    this.code = code;
    this.errors = Object.freeze(errors.map((entry) => Object.freeze({ ...entry })));
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function validateHosts(rawHosts, errors) {
  if (rawHosts === undefined) {
    return [];
  }
  if (!Array.isArray(rawHosts)) {
    errors.push({ field: "hosts", message: "must be an array" });
    return [];
  }
  const normalized = [];
  for (let i = 0; i < rawHosts.length; i += 1) {
    const item = rawHosts[i];
    const base = `hosts[${i}]`;
    if (!isPlainObject(item)) {
      errors.push({ field: base, message: "must be an object" });
      continue;
    }
    if (!isNonEmptyString(item.id)) {
      errors.push({ field: `${base}.id`, message: "must be a non-empty string" });
    }
    if (!isNonEmptyString(item.address)) {
      errors.push({ field: `${base}.address`, message: "must be a non-empty string" });
    }
    const port = item.port ?? 22;
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      errors.push({ field: `${base}.port`, message: "must be an integer in range 1..65535" });
    }
    if (isNonEmptyString(item.id) && isNonEmptyString(item.address) && Number.isInteger(port) && port >= 1 && port <= 65535) {
      const entry = {
        id: item.id.trim(),
        address: item.address.trim(),
        port,
      };
      if (isNonEmptyString(item.name)) {
        entry.name = item.name.trim();
      }
      if (isNonEmptyString(item.user)) {
        entry.user = item.user.trim();
      }
      normalized.push(entry);
    }
  }
  return normalized;
}

function validateRelayUrl(rawUrl) {
  if (!isNonEmptyString(rawUrl)) {
    return false;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    return ALLOWED_RELAY_SCHEMES.has(parsed.protocol) && parsed.hostname.length > 0;
  } catch (urlErr) {
    return urlErr === null;
  }
}

function validateRelayAccounts(rawAccounts, errors) {
  if (rawAccounts === undefined) {
    return [];
  }
  if (!Array.isArray(rawAccounts)) {
    errors.push({ field: "relayAccounts", message: "must be an array" });
    return [];
  }
  const normalized = [];
  for (let i = 0; i < rawAccounts.length; i += 1) {
    const item = rawAccounts[i];
    const base = `relayAccounts[${i}]`;
    if (!isPlainObject(item)) {
      errors.push({ field: base, message: "must be an object" });
      continue;
    }
    const idOk = isNonEmptyString(item.accountId);
    const urlOk = validateRelayUrl(item.relayUrl);
    if (!idOk) {
      errors.push({ field: `${base}.accountId`, message: "must be a non-empty string" });
    }
    if (!urlOk) {
      errors.push({
        field: `${base}.relayUrl`,
        message: "must be a valid http(s) or ws(s) URL with hostname",
      });
    }
    if (idOk && urlOk) {
      const entry = {
        accountId: item.accountId.trim(),
        relayUrl: item.relayUrl.trim(),
      };
      if (isNonEmptyString(item.label)) {
        entry.label = item.label.trim();
      }
      normalized.push(entry);
    }
  }
  return normalized;
}

function validateTmuxSockets(rawSockets, errors) {
  if (rawSockets === undefined) {
    return [];
  }
  if (!Array.isArray(rawSockets)) {
    errors.push({ field: "tmuxSockets", message: "must be an array" });
    return [];
  }
  const normalized = [];
  for (let i = 0; i < rawSockets.length; i += 1) {
    const item = rawSockets[i];
    const base = `tmuxSockets[${i}]`;
    const rawPath = typeof item === "string" ? item : isPlainObject(item) ? item.path : null;
    if (!isNonEmptyString(rawPath) || rawPath.includes("\0")) {
      errors.push({
        field: base,
        message: "must be a non-empty socket path string without NUL bytes",
      });
      continue;
    }
    const entry = { path: rawPath.trim() };
    if (isPlainObject(item) && isNonEmptyString(item.name)) {
      entry.name = item.name.trim();
    }
    normalized.push(entry);
  }
  return normalized;
}

function parseLegacyObject(rawText) {
  try {
    return JSON.parse(rawText);
  } catch (parseErr) {
    throw new LegacyImportError(
      "MALFORMED_LEGACY_JSON",
      `failed to parse legacy config JSON: ${parseErr.message}`,
      [{ field: "$root", message: parseErr.message }],
    );
  }
}

async function writeFileAtomic(targetPath, contents) {
  const targetDir = dirname(targetPath);
  await mkdir(targetDir, { recursive: true });
  const nonce = randomBytes(6).toString("hex");
  const tempPath = join(targetDir, `.${V3_CONFIG_FILENAME}.tmp-${process.pid}-${nonce}`);
  let handle = null;
  try {
    handle = await open(tempPath, "wx", 0o600);
    await handle.writeFile(contents, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    await rename(tempPath, targetPath);
  } catch (ioErr) {
    if (handle !== null) {
      await handle.close();
    }
    await unlink(tempPath).catch((unlinkErr) => {
      return unlinkErr?.code === "ENOENT" ? undefined : Promise.reject(unlinkErr);
    });
    throw ioErr;
  }
}

/**
 * Parse and validate a legacy JSON config text without performing any disk writes.
 *
 * @param {string} rawText
 */
export function parseLegacyConfigText(rawText) {
  const parsed = parseLegacyObject(rawText);
  if (!isPlainObject(parsed)) {
    throw new LegacyImportError("INVALID_LEGACY_SCHEMA", "legacy config root must be a JSON object", [
      { field: "$root", message: "must be an object" },
    ]);
  }
  const errors = [];
  const hosts = validateHosts(parsed.hosts, errors);
  const relayAccounts = validateRelayAccounts(parsed.relayAccounts, errors);
  const tmuxSockets = validateTmuxSockets(parsed.tmuxSockets, errors);
  if (errors.length > 0) {
    throw new LegacyImportError(
      "INVALID_LEGACY_SCHEMA",
      `legacy config validation failed on ${errors.map((e) => e.field).join(", ")}`,
      errors,
    );
  }
  const ignoredUnknownFields = Object.keys(parsed)
    .filter((key) => !KNOWN_ROOT_KEYS.has(key))
    .sort();
  return Object.freeze({
    config: Object.freeze({
      schemaVersion: 3,
      protocolMajor: 3,
      hosts,
      relayAccounts,
      tmuxSockets,
    }),
    ignoredUnknownFields: Object.freeze(ignoredUnknownFields),
  });
}

/**
 * One-shot read-only import from `inputPath` into a new v3 directory `targetDir`.
 *
 * @param {{ inputPath: string, targetDir: string, filename?: string }} options
 */
export async function importLegacyConfig(options) {
  if (!options || !isNonEmptyString(options.inputPath) || !isNonEmptyString(options.targetDir)) {
    throw new LegacyImportError(
      "INVALID_IMPORT_OPTIONS",
      "importLegacyConfig requires non-empty inputPath and targetDir",
      [{ field: "options", message: "inputPath and targetDir are required" }],
    );
  }
  const inputPath = resolve(options.inputPath);
  const targetDir = resolve(options.targetDir);
  const targetPath = join(targetDir, options.filename ?? V3_CONFIG_FILENAME);
  if (targetPath === inputPath) {
    throw new LegacyImportError(
      "REFUSE_OVERWRITE_INPUT",
      "refusing to write imported v3 config over the legacy input file",
      [{ field: "targetDir", message: "target output must not match inputPath" }],
    );
  }

  const rawText = await readFile(inputPath, "utf8");
  const { config, ignoredUnknownFields } = parseLegacyConfigText(rawText);
  await writeFileAtomic(targetPath, `${JSON.stringify(config, null, 2)}\n`);

  return Object.freeze({
    inputPath,
    targetPath,
    importedCounts: Object.freeze({
      hosts: config.hosts.length,
      relayAccounts: config.relayAccounts.length,
      tmuxSockets: config.tmuxSockets.length,
    }),
    ignoredUnknownFields,
  });
}
