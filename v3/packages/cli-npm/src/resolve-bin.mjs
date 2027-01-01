import { accessSync, constants, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PLATFORM_BINARY_TABLE = new Map([
  ["darwin-arm64", { dir: "darwin-arm64", bin: "zterm" }],
  ["darwin-x64", { dir: "darwin-x64", bin: "zterm" }],
  ["linux-arm64", { dir: "linux-arm64", bin: "zterm" }],
  ["linux-x64", { dir: "linux-x64", bin: "zterm" }],
  ["win32-x64", { dir: "win32-x64", bin: "zterm.exe" }],
  ["win32-arm64", { dir: "win32-arm64", bin: "zterm.exe" }],
]);

const DEFAULT_PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function isExecutable(candidate, platform) {
  if (!existsSync(candidate)) {
    return false;
  }
  if (platform === "win32") {
    return true;
  }
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch (err) {
    return typeof err?.code === "string" && err.code === "EEXIST";
  }
}

export function lookupPlatformTarget(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`;
  const entry = PLATFORM_BINARY_TABLE.get(key);
  if (!entry) {
    throw new Error(`Unsupported platform target for @jsonstudio/zterm-cli: ${key}`);
  }
  return entry;
}

export function resolveNativeBinary({
  env = process.env,
  platform = process.platform,
  arch = process.arch,
  packageRoot = DEFAULT_PACKAGE_ROOT,
} = {}) {
  const explicit = typeof env.ZTERM_V3_BIN === "string" ? env.ZTERM_V3_BIN.trim() : "";
  if (explicit.length > 0) {
    if (!isExecutable(explicit, platform)) {
      throw new Error(`ZTERM_V3_BIN does not point to an executable binary: ${explicit}`);
    }
    return { path: explicit, source: "env" };
  }

  const target = lookupPlatformTarget(platform, arch);
  const candidates = [
    { path: path.join(packageRoot, "native", target.dir, target.bin), source: "bundled" },
    { path: path.resolve(packageRoot, "..", "..", "target", "release", target.bin), source: "workspace-release" },
    { path: path.resolve(packageRoot, "..", "..", "target", "debug", target.bin), source: "workspace-debug" },
  ];

  const found = candidates.find((item) => isExecutable(item.path, platform));
  if (found) {
    return found;
  }

  const searched = candidates.map((item) => item.path).join(", ");
  throw new Error(
    `Native zterm binary not found for ${target.dir}. Checked: ${searched}. Set ZTERM_V3_BIN or build v3/apps/zterm-bin.`
  );
}
