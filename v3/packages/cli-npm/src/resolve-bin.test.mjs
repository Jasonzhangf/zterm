import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { lookupPlatformTarget, resolveNativeBinary } from "./resolve-bin.mjs";

const BIN_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "bin", "zterm.mjs");

function withTempDir(fn) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "zterm-cli-npm-test-"));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("lookupPlatformTarget maps supported platforms and rejects unknown targets", () => {
  assert.deepEqual(lookupPlatformTarget("darwin", "arm64"), { dir: "darwin-arm64", bin: "zterm" });
  assert.deepEqual(lookupPlatformTarget("win32", "x64"), { dir: "win32-x64", bin: "zterm.exe" });
  assert.throws(() => lookupPlatformTarget("plan9", "mips"), /Unsupported platform target/);
});

test("resolveNativeBinary honors ZTERM_V3_BIN override and fails closed when missing", () => {
  withTempDir((dir) => {
    const fakeBin = path.join(dir, "zterm");
    writeFileSync(fakeBin, "#!/bin/sh\necho '{\"ok\":true}'\n", "utf8");
    chmodSync(fakeBin, 0o755);

    const resolved = resolveNativeBinary({ env: { ZTERM_V3_BIN: fakeBin }, packageRoot: dir });
    assert.deepEqual(resolved, { path: fakeBin, source: "env" });

    assert.throws(
      () => resolveNativeBinary({ env: { ZTERM_V3_BIN: path.join(dir, "missing") }, packageRoot: dir }),
      /ZTERM_V3_BIN does not point to an executable binary/
    );
  });
});

test("resolveNativeBinary discovers bundled native binary and forwards argv cleanly", () => {
  withTempDir((dir) => {
    const nativeDir = path.join(dir, "native", "darwin-arm64");
    mkdirSync(nativeDir, { recursive: true });
    const fakeBin = path.join(nativeDir, "zterm");
    writeFileSync(fakeBin, "#!/bin/sh\nprintf 'args:%s\\n' \"$*\"\n", "utf8");
    chmodSync(fakeBin, 0o755);

    const resolved = resolveNativeBinary({
      env: {},
      platform: "darwin",
      arch: "arm64",
      packageRoot: dir,
    });
    assert.equal(resolved.source, "bundled");
    assert.equal(resolved.path, fakeBin);

    const proc = spawnSync(process.execPath, [BIN_SCRIPT, "version", "--json"], {
      env: { ...process.env, ZTERM_V3_BIN: fakeBin },
      encoding: "utf8",
    });
    assert.equal(proc.status, 0);
    assert.equal(proc.stdout.trim(), "args:version --json");
  });
});

test("resolveNativeBinary fails closed when no native binary exists", () => {
  withTempDir((dir) => {
    assert.throws(
      () => resolveNativeBinary({ env: {}, platform: "linux", arch: "x64", packageRoot: dir }),
      /Native zterm binary not found/
    );
  });
});
