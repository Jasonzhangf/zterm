import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import {
  MAC_MENU_SHORTCUTS,
  MAC_SIGN_PRECEDENCE,
  MAC_SIGN_RESOLVER_PATH,
  MAC_TRAY_ENTRIES,
  MAC_WINDOW_PROFILE,
  assertPersistentMacIdentity,
  createMacHostPlan,
} from "./shell-contract.mjs";

function runResolver({ envOverrides = {}, securityOutput = "", provideSecurity = true }) {
  const binDir = mkdtempSync(join(tmpdir(), "zterm-v3-mac-sign-test-"));
  try {
    if (provideSecurity) {
      const stub = join(binDir, "security");
      writeFileSync(
        stub,
        `#!/usr/bin/env bash\ncat <<'EOF'\n${securityOutput}\nEOF\n`,
        "utf8",
      );
      chmodSync(stub, 0o755);
    }
    const basePath = provideSecurity ? `${binDir}:/usr/bin:/bin` : "/nonexistent";
    const env = {
      PATH: basePath,
      HOME: binDir,
      ...envOverrides,
    };
    return spawnSync("/bin/bash", [MAC_SIGN_RESOLVER_PATH], {
      env,
      encoding: "utf8",
    });
  } finally {
    rmSync(binDir, { recursive: true, force: true });
  }
}

describe("macOS thin host shell contract", () => {
  it("declares flat DESIGN.md-aligned window profile, shortcuts, tray, and persistent sign policy", () => {
    assert.equal(MAC_WINDOW_PROFILE.backgroundColor, "#0d0f11");
    assert.equal(MAC_WINDOW_PROFILE.hasShadow, false);
    assert.equal(MAC_WINDOW_PROFILE.minWidthPx, 390);
    assert.deepEqual(MAC_SIGN_PRECEDENCE, [
      "ZTERM_MAC_SIGN_IDENTITY",
      "Apple Development:",
      "ZTerm Local Code Signing",
    ]);
    assert.ok(MAC_MENU_SHORTCUTS.length >= 4);
    assert.ok(MAC_TRAY_ENTRIES.length >= 3);
  });

  it("rejects empty and ad-hoc signing identities fail-closed", () => {
    assert.throws(() => assertPersistentMacIdentity(""), /cannot be empty/);
    assert.throws(() => assertPersistentMacIdentity("   "), /cannot be empty/);
    assert.throws(() => assertPersistentMacIdentity("-"), /ad-hoc/);
    assert.throws(() => assertPersistentMacIdentity("adhoc"), /ad-hoc/);
    assert.throws(() => assertPersistentMacIdentity("Ad-Hoc"), /ad-hoc/);
    assert.equal(
      assertPersistentMacIdentity("  Apple Development: Test User (ABC123)  "),
      "Apple Development: Test User (ABC123)",
    );
  });

  it("builds immutable Electron host plan delegating to real runtime and ui-kit", () => {
    const plan = createMacHostPlan({
      signIdentity: "ZTerm Local Code Signing",
    });
    assert.equal(plan.platform, "mac");
    assert.equal(plan.shellKind, "electron");
    assert.equal(plan.signing.allowAdhoc, false);
    assert.equal(plan.uiKitPackage, "@zterm/v3-ui-kit");
    assert.equal(plan.runtimePackage, "@zterm/v3-runtime");
    assert.equal(plan.uiKit.resolveThemeTokens("dark").colors.background, MAC_WINDOW_PROFILE.backgroundColor);
  });

  it("resolve-sign-identity.sh honors precedence and strictly fails closed with zero ad-hoc fallback", () => {
    const explicit = runResolver({
      envOverrides: { ZTERM_MAC_SIGN_IDENTITY: "Apple Development: Override (XYZ)" },
      securityOutput: "",
    });
    assert.equal(explicit.status, 0);
    assert.equal(explicit.stdout.trim(), "Apple Development: Override (XYZ)");

    const adhocRejected = runResolver({
      envOverrides: { ZTERM_MAC_SIGN_IDENTITY: "-" },
      securityOutput: '1) AAA "ZTerm Local Code Signing"',
    });
    assert.notEqual(adhocRejected.status, 0);
    assert.equal(adhocRejected.stdout.trim(), "");

    const appleDevFirst = runResolver({
      securityOutput: [
        '1) AAA "ZTerm Local Code Signing"',
        '2) BBB "Apple Development: Jane Doe (TEAM123)"',
      ].join("\n"),
    });
    assert.equal(appleDevFirst.status, 0);
    assert.equal(appleDevFirst.stdout.trim(), "Apple Development: Jane Doe (TEAM123)");

    const localFallback = runResolver({
      securityOutput: '1) AAA "ZTerm Local Code Signing"',
    });
    assert.equal(localFallback.status, 0);
    assert.equal(localFallback.stdout.trim(), "ZTerm Local Code Signing");

    const missingIdentity = runResolver({
      securityOutput: "     0 valid identities found",
    });
    assert.notEqual(missingIdentity.status, 0);
    assert.equal(missingIdentity.stdout.trim(), "");
    assert.match(missingIdentity.stderr, /no valid persistent Keychain/i);
  });
});
