import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkV2AppsdkGovernance,
  EXPECTED_TABLE_ENGINE_REV,
  GOVERNED_V2_PROJECTS,
  GOVERNED_V2_TABLE_FILES,
} from "./check-v2-appsdk-governance.mjs";

const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

function writeFixtureFile(root, relPath, content) {
  const abs = join(root, relPath);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function createPassingSyntheticFixture() {
  const root = mkdtempSync(join(tmpdir(), "zterm-v2-gov-gate-"));

  for (const proj of GOVERNED_V2_PROJECTS) {
    const pid = proj.replaceAll("/", "-");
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
        blackbox_test_command: "pnpm test",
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

  for (const manifest of ["v2/dagpipe-rs/Cargo.toml", "v2/dagpipe-rs/Cargo.lock"]) {
    writeFixtureFile(root, manifest, `appsdk-table-engine = { rev = "${EXPECTED_TABLE_ENGINE_REV}" }\n`);
  }

  for (const tf of GOVERNED_V2_TABLE_FILES) {
    writeFixtureFile(
      root,
      tf,
      "// @table:decisions object=Sample module=v2_sample\nOntology::load(OBJECTS, RELATIONS);\nOwnership::bind(a, b, c);\n",
    );
  }

  writeFixtureFile(
    root,
    "v2/dagpipe-rs/src/operators/mod.rs",
    "use std::sync::OnceLock;\n#[compile_chips(typed)]\nfn p() { StaticChain::bind_chips(); }\n",
  );

  return root;
}

test("live repository passes V2 AppSDK 0.1.0019 governance gate", () => {
  const result = checkV2AppsdkGovernance(repoRoot, { runExternalTools: true });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
});

test("V2 governance gate rejects forbidden layer dirs, legacy delivery-ontology.json, .graph.json, duplicate table engine, and singular @table:decision", () => {
  const fixture = createPassingSyntheticFixture();
  try {
    assert.equal(checkV2AppsdkGovernance(fixture, { runExternalTools: false }).ok, true);

    mkdirSync(join(fixture, "v2/modules/tickets/src/composition"), { recursive: true });
    mkdirSync(join(fixture, "v2/modules/accounts/src/ports"), { recursive: true });
    writeFixtureFile(fixture, "v2/docs/mvp/delivery-ontology.json", "{}");
    writeFixtureFile(fixture, "v2/docs/dagpipe/graphs/legacy.graph.json", "{}");
    writeFixtureFile(fixture, "v2/modules/daemon/src/table-engine.mjs", "export {};");
    writeFixtureFile(fixture, "v2/modules/board/src/bad.ts", "// @table:decision object=Bad\n");

    const broken = checkV2AppsdkGovernance(fixture, { runExternalTools: false });
    assert.equal(broken.ok, false);
    assert.ok(broken.errors.some((e) => e.includes('forbidden layer directory "composition"')));
    assert.ok(broken.errors.some((e) => e.includes('forbidden layer directory "ports"')));
    assert.ok(broken.errors.some((e) => e.includes("v2/docs/mvp/delivery-ontology.json")));
    assert.ok(broken.errors.some((e) => e.includes("legacy dynamic SESE .graph.json forbidden")));
    assert.ok(broken.errors.some((e) => e.includes("duplicate local table engine")));
    assert.ok(broken.errors.some((e) => e.includes("singular @table:decision")));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
