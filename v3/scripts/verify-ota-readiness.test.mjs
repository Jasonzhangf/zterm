import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { evaluateOtaReadiness } from "./verify-ota-readiness.mjs";

const SCRIPT_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "verify-ota-readiness.mjs");
const MINIMAL_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function makeTempFixture(mutateFn) {
  const root = mkdtempSync(join(tmpdir(), "zterm-v3-ota-gate-"));
  const l5Dir = join(root, "evidence/android-emulator-l5");
  const m3Dir = join(root, "evidence/verify-zterm-v3-m3");
  mkdirSync(l5Dir, { recursive: true });
  mkdirSync(m3Dir, { recursive: true });

  const shotA = join(l5Dir, "01-home.png");
  const shotB = join(l5Dir, "02-terminal.png");
  writeFileSync(shotA, MINIMAL_PNG);
  writeFileSync(shotB, MINIMAL_PNG);

  const state = {
    l5Report: {
      emulatorSerial: "emulator-5582",
      packageName: "com.zterm.v3",
      versionName: "0.1.0",
      versionCode: 1,
      wasmImportsCount: 0,
      daemonSessionVerified: true,
      commandRoundTripVerified: true,
      logcatCrashCount: 0,
      webConsoleErrorCount: 0,
      screenshots: ["01-home.png", shotB],
      cleanupVerified: true,
    },
    m3Proof: {
      schema: "verify-zterm-v3.m3-proof.v1",
      status: "pass",
      checks: {
        cliVersion: true,
        daemonHealthZeroClientState: true,
        relayHealthCredentialIsolation: true,
      },
      cleanup: {
        daemonPortClosed: true,
        relayPortClosed: true,
      },
    },
    writeL5: true,
    writeM3: true,
    l5Dir,
    m3Dir,
    shotA,
    shotB,
  };

  if (typeof mutateFn === "function") {
    mutateFn(state);
  }
  if (state.writeL5) {
    writeFileSync(join(l5Dir, "l5-report.json"), JSON.stringify(state.l5Report, null, 2));
  }
  if (state.writeM3) {
    writeFileSync(join(m3Dir, "proof.json"), JSON.stringify(state.m3Proof, null, 2));
  }
  return root;
}

function withFixture(mutateFn, assertFn) {
  const root = makeTempFixture(mutateFn);
  try {
    assertFn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

describe("verify-ota-readiness Batch 0 read-only gate", () => {
  it("passes when emulator L5 report, PNG screenshots, and M3 proof are all valid", () => {
    withFixture(null, (root) => {
      const result = evaluateOtaReadiness({ v3Root: root });
      assert.equal(result.ok, true);
      assert.equal(result.readOnly, true);
      assert.equal(result.failures.length, 0);

      const cli = spawnSync(process.execPath, [SCRIPT_PATH, "--v3-root", root, "--json"], {
        encoding: "utf8",
      });
      assert.equal(cli.status, 0);
      assert.equal(JSON.parse(cli.stdout).ok, true);
    });
  });

  it("rejects physical device serials and wrong package names fail-closed", () => {
    withFixture(
      (s) => {
        s.l5Report.emulatorSerial = "100.104.163.65:5555";
        s.l5Report.packageName = "com.zterm.android";
      },
      (root) => {
        const result = evaluateOtaReadiness({ v3Root: root });
        assert.equal(result.ok, false);
        const failedIds = result.failures.map((f) => f.id);
        assert.ok(failedIds.includes("l5.emulatorSerial"));
        assert.ok(failedIds.includes("l5.packageName"));
      },
    );
  });

  it("rejects non-zero wasm imports, crashes, console errors, unverified flags, and missing cleanup", () => {
    withFixture(
      (s) => {
        s.l5Report.wasmImportsCount = 1;
        s.l5Report.daemonSessionVerified = false;
        s.l5Report.commandRoundTripVerified = false;
        s.l5Report.logcatCrashCount = 1;
        s.l5Report.webConsoleErrorCount = 2;
        s.l5Report.cleanupVerified = false;
      },
      (root) => {
        const result = evaluateOtaReadiness({ v3Root: root });
        assert.equal(result.ok, false);
        const failedIds = result.failures.map((f) => f.id);
        for (const expected of [
          "l5.wasmImportsCount",
          "l5.daemonSessionVerified",
          "l5.commandRoundTripVerified",
          "l5.logcatCrashCount",
          "l5.webConsoleErrorCount",
          "l5.cleanupVerified",
        ]) {
          assert.ok(failedIds.includes(expected), `expected failure ${expected}`);
        }
      },
    );
  });

  it("rejects fewer than 2 screenshots, empty files, or non-PNG bytes", () => {
    withFixture(
      (s) => {
        s.l5Report.screenshots = ["01-home.png"];
      },
      (root) => {
        const result = evaluateOtaReadiness({ v3Root: root });
        assert.equal(result.ok, false);
        assert.ok(result.failures.some((f) => f.id === "l5.screenshots"));
      },
    );

    withFixture(
      (s) => {
        writeFileSync(s.shotB, Buffer.from("not-a-png-file-content"));
      },
      (root) => {
        const result = evaluateOtaReadiness({ v3Root: root });
        assert.equal(result.ok, false);
        assert.ok(result.failures.some((f) => f.id === "l5.screenshots"));
      },
    );

    withFixture(
      (s) => {
        writeFileSync(s.shotA, Buffer.alloc(0));
      },
      (root) => {
        const result = evaluateOtaReadiness({ v3Root: root });
        assert.equal(result.ok, false);
        assert.ok(result.failures.some((f) => f.id === "l5.screenshots"));
      },
    );
  });

  it("rejects missing reports and failing M3 proof checks", () => {
    withFixture(
      (s) => {
        s.writeL5 = false;
        s.m3Proof.checks.daemonHealthZeroClientState = false;
        s.m3Proof.cleanup.relayPortClosed = false;
      },
      (root) => {
        const result = evaluateOtaReadiness({ v3Root: root });
        assert.equal(result.ok, false);
        const failedIds = result.failures.map((f) => f.id);
        assert.ok(failedIds.includes("l5.exists"));
        assert.ok(failedIds.includes("m3.checks"));
        assert.ok(failedIds.includes("m3.cleanup"));

        const cli = spawnSync(process.execPath, [SCRIPT_PATH, "--v3-root", root], {
          encoding: "utf8",
        });
        assert.equal(cli.status, 1);
      },
    );
  });
});
