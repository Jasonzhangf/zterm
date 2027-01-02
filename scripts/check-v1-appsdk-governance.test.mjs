import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkV1AppsdkGovernance,
  DAGPIPE_PHASE_MODULES,
  EXPECTED_APPSDK_CRATES_VERSION,
  EXPECTED_CRATES_IO_REGISTRY,
  GOVERNED_TABLE_FILES,
} from "./check-v1-appsdk-governance.mjs";

const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

function writeFixtureFile(root, relPath, content) {
  const abs = join(root, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function createPassingSyntheticFixture() {
  const root = mkdtempSync(join(tmpdir(), "zterm-v1-gov-gate-"));

  for (const [proj, pid] of [
    [".", "zterm"],
    ["packages/daemon-lite", "zterm-daemon-lite"],
    ["android", "zterm-android"],
  ]) {
    mkdirSync(join(root, proj, "src/skeleton"), { recursive: true });
    mkdirSync(join(root, proj, "src/operators"), { recursive: true });
    mkdirSync(join(root, proj, "src/config"), { recursive: true });
    writeFixtureFile(
      root,
      join(proj, ".appsdk/project.json"),
      JSON.stringify({
        project_id: pid,
        skeleton: "src/skeleton",
        operators: "src/operators",
        config: "src/config",
        blackbox_test_command: "cargo test --locked",
      }),
    );
    writeFixtureFile(
      root,
      join(proj, ".appsdk/requirements.json"),
      JSON.stringify({
        project_id: pid,
        schema_version: 1,
        version: 1,
        changes: [{ version: 1 }],
      }),
    );
  }

  for (const manifest of [
    "rust/Cargo.toml",
    "rust/Cargo.lock",
    "packages/daemon-lite/Cargo.toml",
    "packages/daemon-lite/Cargo.lock",
    "android/native/dagpipe/Cargo.lock",
  ]) {
    const body = manifest.endsWith(".lock")
      ? `[[package]]\nname = "appsdk-table-engine"\nversion = "${EXPECTED_APPSDK_CRATES_VERSION}"\nsource = "${EXPECTED_CRATES_IO_REGISTRY}"\n`
      : `appsdk-table-engine = "${EXPECTED_APPSDK_CRATES_VERSION}"\n`;
    writeFixtureFile(root, manifest, body);
  }

  for (const tf of GOVERNED_TABLE_FILES) {
    writeFixtureFile(
      root,
      tf,
      "// @table:decisions object=Sample module=sample\nOntology::load(OBJECTS, RELATIONS);\nOwnership::bind(a, b, c);\n",
    );
  }

  for (const dm of DAGPIPE_PHASE_MODULES) {
    writeFixtureFile(
      root,
      dm,
      "#[compile_chips(typed)]\nfn c() { StaticChain::bind_chips(); }\n",
    );
  }

  return root;
}

test("live repository passes V1 AppSDK 0.1.0019 governance gate", () => {
  const result = checkV1AppsdkGovernance(repoRoot, { runExternalTools: true });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
});

test("governance gate blocks forbidden layer directories, legacy 0.1.4 files, singular @table:decision, and dynamic SESE Runtime::new", () => {
  const fixture = createPassingSyntheticFixture();
  try {
    assert.equal(
      checkV1AppsdkGovernance(fixture, { runExternalTools: false }).ok,
      true,
    );

    mkdirSync(join(fixture, "packages/daemon-lite/src/adapters"), { recursive: true });
    writeFixtureFile(fixture, "android/.appsdk/goal.json", "{}");
    writeFixtureFile(
      fixture,
      "android/src/sample.ts",
      "// @table:decision object=Bad\nexport const x = [];\n",
    );
    writeFixtureFile(
      fixture,
      "android/native/dagpipe/src/phase6_core.rs",
      "fn run_graph(req: Value) { let _ = Runtime::new(); }\n",
    );

    const broken = checkV1AppsdkGovernance(fixture, { runExternalTools: false });
    assert.equal(broken.ok, false);
    assert.ok(broken.errors.some((e) => e.includes('forbidden layer directory "adapters"')));
    assert.ok(broken.errors.some((e) => e.includes("android/.appsdk/goal.json")));
    assert.ok(broken.errors.some((e) => e.includes("singular @table:decision")));
    assert.ok(broken.errors.some((e) => e.includes("uncached hot-path fn run_graph")));
    assert.ok(broken.errors.some((e) => e.includes("dynamic JSON-DOM SESE Runtime::new")));
    assert.ok(broken.errors.some((e) => e.includes("must use compile-time #[compile_chips(typed)]")));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
