import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ALL_GOVERNED_APPSDK_UNITS,
  checkRepoAppsdkGovernance,
  COMPILE_TIME_CHIP_JS_FILES,
  COMPILE_TIME_CHIP_RUST_FILES,
  ZERO_BRANCH_CIRCUIT_RUST_FILES,
} from "./check-repo-appsdk-governance.mjs";

const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");

function writeFixture(root, rel, content) {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, "utf8");
}

function buildMinimalSyntheticRepo() {
  const root = mkdtempSync(join(tmpdir(), "zterm-full-repo-gov-"));
  for (const unit of ALL_GOVERNED_APPSDK_UNITS) {
    const pid = unit === "." ? "zterm" : unit.replaceAll("/", "-");
    const base = unit === "." ? root : join(root, unit);
    mkdirSync(join(base, "src/skeleton"), { recursive: true });
    mkdirSync(join(base, "src/operators"), { recursive: true });
    mkdirSync(join(base, "src/config"), { recursive: true });
    writeFixture(
      root,
      unit === "." ? ".appsdk/project.json" : join(unit, ".appsdk/project.json"),
      JSON.stringify({
        project_id: pid,
        skeleton: "src/skeleton",
        operators: "src/operators",
        config: "src/config",
        blackbox_test_command: "pnpm test",
      }),
    );
    writeFixture(
      root,
      unit === "." ? ".appsdk/requirements.json" : join(unit, ".appsdk/requirements.json"),
      JSON.stringify({
        project_id: pid,
        schema_version: 1,
        version: 1,
        changes: [{ version: 1 }],
      }),
    );
  }

  for (const rsRel of COMPILE_TIME_CHIP_RUST_FILES) {
    writeFixture(root, rsRel, "#[compile_chips(typed)]\nfn c() { StaticChain::bind_chips(); }\n");
  }

  for (const rsRel of ZERO_BRANCH_CIRCUIT_RUST_FILES) {
    writeFixture(
      root,
      rsRel,
      "// @chip:circuit-pure\nuse pipeline_runtime::operators::{logic, mux};\n#[compile_chips(typed)]\nfn c() { StaticChain::bind_chips(); }\n",
    );
  }

  for (const tsChip of COMPILE_TIME_CHIP_JS_FILES) {
    writeFixture(root, tsChip, "export function bindTypedChips() {}\n");
  }

  return root;
}

test("live repository passes full-repo 30-unit AppSDK + DAGPipe + 100% @table:* Ontology closure gate", () => {
  const result = checkRepoAppsdkGovernance(repoRoot, { runExternalTools: true });
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
});

test("full-repo gate rejects runtime FixedChips regressions and forbidden layer directories anywhere in repo", () => {
  const fixture = buildMinimalSyntheticRepo();
  try {
    assert.equal(checkRepoAppsdkGovernance(fixture, { runExternalTools: false }).ok, true);

    mkdirSync(join(fixture, "mac/src/adapters"), { recursive: true });
    writeFixture(
      fixture,
      "packages/daemon-lite/src/operators/extra.rs",
      "use pipeline_runtime::ontology::FixedChips;\n#[compile_chips]\nfn hollow() -> impl CompositeChip<(), u32, u32> {}\n",
    );
    writeFixture(
      fixture,
      "android/src/lib/hollow-chips.ts",
      "export const bad: CompositeChip<undefined, number, number> = null as never;\n",
    );
    writeFixture(
      fixture,
      "android/docs/dagpipe/zombie.graph.json",
      "{}",
    );

    writeFixture(
      fixture,
      "rust/crates/zterm-network/src/qos_tables.rs",
      "// @chip:circuit-pure\nuse pipeline_runtime::operators::logic;\nfn bad(x: bool) -> u32 { if x { 1 } else { 2 } }\n",
    );
    const broken = checkRepoAppsdkGovernance(fixture, { runExternalTools: false });
    assert.equal(broken.ok, false);
    assert.ok(broken.errors.some((e) => e.includes('forbidden handwritten `if` branch in rust/crates/zterm-network/src/qos_tables.rs')));
    assert.ok(broken.errors.some((e) => e.includes('forbidden layer directory "adapters"')));
    assert.ok(broken.errors.some((e) => e.includes("legacy runtime FixedChips slot")));
    assert.ok(broken.errors.some((e) => e.includes("untyped #[compile_chips]")));
    assert.ok(broken.errors.some((e) => e.includes("hollow () slot in Rust CompositeChip")));
    assert.ok(broken.errors.some((e) => e.includes("hollow undefined, number, number slot in TypeScript CompositeChip")));
    assert.ok(broken.errors.some((e) => e.includes("legacy dynamic SESE .graph.json forbidden")));
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
