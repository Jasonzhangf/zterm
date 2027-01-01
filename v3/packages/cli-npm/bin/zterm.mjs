#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { resolveNativeBinary } from "../src/resolve-bin.mjs";

const resolved = resolveNativeBinary();
const result = spawnSync(resolved.path, process.argv.slice(2), {
  stdio: "inherit",
});

if (result.error) {
  process.stderr.write(`zterm launcher failed (${resolved.path}): ${result.error.message}\n`);
  process.exit(1);
}

process.exit(typeof result.status === "number" ? result.status : 1);
