#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

export const EXPECTED_APPSDK_UPSTREAM_COMMIT = "5fbcede8f4499fc5942e17e3045a2f1a61b88032";
export const EXPECTED_TABLE_ENGINE_REV = "c1a255e95c34f57a87df61ed36e4897f766c4b09";

export const FORBIDDEN_LAYER_DIRS = new Set([
  "ports",
  "adapters",
  "composition",
  "facade",
  "dto",
]);

export const ALL_GOVERNED_APPSDK_UNITS = [
  ".",
  "android",
  "ios",
  "mac",
  "harmony",
  "win",
  "rust",
  "packages/cli",
  "packages/daemon-lite",
  "packages/desktop-gateway",
  "packages/ios-host",
  "packages/runtime-contracts",
  "packages/shared",
];

export const REPO_SOURCE_TREES = [
  "android/src",
  "android/native/dagpipe/src",
  "ios/src",
  "mac/src",
  "harmony/src",
  "win/src",
  "packages/cli/src",
  "packages/daemon-lite/src",
  "packages/desktop-gateway/src",
  "packages/ios-host/src",
  "packages/runtime-contracts/src",
  "packages/shared/src",
  "rust/bins",
  "rust/crates",
];

export const COMPILE_TIME_CHIP_RUST_FILES = [
  "packages/daemon-lite/src/skeleton/cli_dispatch_chips.rs",
  "packages/daemon-lite/src/operators/public_v1.rs",
  "packages/daemon-lite/src/operators/file_hub.rs",
  "packages/daemon-lite/src/operators/delivery.rs",
  "packages/daemon-lite/src/operators/transfer/mod.rs",
  "packages/daemon-lite/src/operators/windows_unlock_policy.rs",
  "packages/daemon-lite/src/skeleton/mux_protocol_policy.rs",
  "packages/daemon-lite/src/skeleton/ws_policy.rs",
  "packages/daemon-lite/src/operators/transfer/ws_policy.rs",
  "packages/daemon-lite/src/skeleton/public_v1_http_policy.rs",
  "rust/bins/zterm-media-rs/src/ontology.rs",
  "rust/bins/zterm-media-rs/src/media_chips.rs",
  "rust/bins/zterm-media-rs/src/workspace_atlas_chips.rs",
  "rust/bins/zterm-media-rs/src/encoder_fsm.rs",
  "rust/bins/zterm-media-rs/src/stage_fsm.rs",
  "rust/crates/zterm-capture-vt/src/windows_capture_chips.rs",
  "rust/crates/zterm-network/src/scenario.rs",
  "rust/crates/zterm-network/src/route_fsm.rs",
  "rust/crates/zterm-network/src/ice_policy.rs",
  "rust/crates/zterm-network/src/pacer_policy.rs",
  "rust/crates/zterm-network/src/qos_circuit.rs",
  "rust/crates/zterm-network/src/client_route.rs",
  "rust/crates/zterm-network/src/client_abr.rs",
  "rust/crates/zterm-network/src/path_prober.rs",
  "rust/crates/zterm-network/src/relay_directory.rs",
  "rust/crates/zterm-network/src/remote_window_policy.rs",
  "rust/crates/zterm-network/src/remote_window_stream.rs",
  "rust/crates/zterm-network/src/app_update.rs",
  "rust/crates/zterm-network/src/viewport_zoom_pan.rs",
  "rust/crates/zterm-network/src/workspace_ui_shell.rs",
  "rust/crates/zterm-network/src/terminal_follow_scroll.rs",
  "rust/crates/zterm-network/src/network_transport_plane.rs",
  "rust/crates/zterm-network/src/video_render_pipeline.rs",
  "rust/crates/zterm-network/src/client_transport_mux.rs",
  "rust/crates/zterm-network/src/ui_projection.rs",
  "rust/crates/zterm-network/src/file_browser.rs",
  "rust/crates/zterm-network/src/route_auth.rs",
  "rust/crates/zterm-network/src/endpoint_host.rs",
  "rust/crates/zterm-network/src/route_health.rs",
  "rust/crates/zterm-network/src/route_selector.rs",
  "rust/crates/zterm-network/src/bridge_settings.rs",
  "rust/crates/zterm-network/src/bridge_endpoint.rs",
  "rust/crates/zterm-network/src/socket_backends.rs",
  "rust/crates/zterm-network/src/traversal_socket.rs",
  "rust/crates/zterm-network/src/network_diagnostics.rs",
  "rust/crates/zterm-network/src/cli_hub.rs",
  "rust/crates/zterm-network/src/cli_client.rs",
  "rust/crates/zterm-network/src/android_traversal_relay.rs",
  "rust/crates/zterm-network/src/android_session_chips.rs",
  "rust/crates/zterm-network/src/android_terminal_chips.rs",
  "rust/crates/zterm-network/src/android_workspace_chips.rs",
  "rust/crates/zterm-network/src/host_chips.rs",
  "rust/crates/zterm-network/src/shared_remote_window_chips.rs",
  "rust/crates/zterm-network/src/mac_chips.rs",
  "rust/crates/zterm-network/src/receiver_engine.rs",
  "rust/crates/zterm-network/src/connection_config_share.rs",
  "rust/crates/zterm-network/src/traversal_config.rs",
  "rust/crates/zterm-network/src/app_page_navigation.rs",
  "rust/crates/zterm-network/src/stream_recovery.rs",
  "rust/crates/zterm-network/src/file_transfer.rs",
  "rust/crates/zterm-network/src/file_transfer_resume.rs",
  "rust/crates/zterm-network/src/last_stream_target.rs",
  "rust/crates/zterm-network/src/remote_window_semantics.rs",
  "rust/crates/zterm-network/src/workspace_synced_layout.rs",
  "rust/crates/zterm-network/src/hub_policy.rs",
  "rust/crates/zterm-terminal/src/terminal_planner.rs",
  "rust/crates/zterm-terminal/src/frame_assembly.rs",
  "rust/crates/zterm-terminal/src/reliable_input.rs",
  "rust/crates/zterm-capture-vt/src/capture_policy_chips.rs",
  "rust/crates/zterm-input/src/input_policy_chips.rs",
  "android/native/dagpipe/src/ontology.rs",
  "android/native/dagpipe/src/phase2_core.rs",
  "android/native/dagpipe/src/phase3_core.rs",
  "android/native/dagpipe/src/phase4_core.rs",
  "android/native/dagpipe/src/phase5_core.rs",
  "android/native/dagpipe/src/phase6_core.rs",
  "android/native/dagpipe/src/phase7_core.rs",
];

export const COMPILE_TIME_CHIP_JS_FILES = [
  "packages/runtime-contracts/src/operators/chips.ts",
  "packages/shared/src/fsm/chips.ts",
];

export const ZERO_BRANCH_CIRCUIT_RUST_FILES = [
  "rust/crates/zterm-network/src/scenario.rs",
  "rust/crates/zterm-network/src/route_fsm.rs",
  "rust/crates/zterm-network/src/ice_policy.rs",
  "rust/crates/zterm-network/src/pacer_policy.rs",
  "rust/crates/zterm-network/src/qos_tables.rs",
  "rust/crates/zterm-network/src/qos_fsm.rs",
  "rust/crates/zterm-network/src/qos_circuit.rs",
  "rust/crates/zterm-network/src/client_route.rs",
  "rust/crates/zterm-network/src/client_abr.rs",
  "rust/crates/zterm-network/src/path_prober.rs",
  "rust/crates/zterm-network/src/relay_directory.rs",
  "rust/crates/zterm-network/src/remote_window_policy.rs",
  "rust/crates/zterm-network/src/remote_window_stream.rs",
  "rust/crates/zterm-network/src/app_update.rs",
  "rust/crates/zterm-network/src/viewport_zoom_pan.rs",
  "rust/crates/zterm-network/src/workspace_ui_shell.rs",
  "rust/crates/zterm-network/src/terminal_follow_scroll.rs",
  "rust/crates/zterm-network/src/network_transport_plane.rs",
  "rust/crates/zterm-network/src/video_render_pipeline.rs",
  "rust/crates/zterm-network/src/client_transport_mux.rs",
  "rust/crates/zterm-network/src/ui_projection.rs",
  "rust/crates/zterm-network/src/file_browser.rs",
  "rust/crates/zterm-network/src/route_auth.rs",
  "rust/crates/zterm-network/src/endpoint_host.rs",
  "rust/crates/zterm-network/src/route_health.rs",
  "rust/crates/zterm-network/src/route_selector.rs",
  "rust/crates/zterm-network/src/bridge_settings.rs",
  "rust/crates/zterm-network/src/bridge_endpoint.rs",
  "rust/crates/zterm-network/src/socket_backends.rs",
  "rust/crates/zterm-network/src/traversal_socket.rs",
  "rust/crates/zterm-network/src/network_diagnostics.rs",
  "rust/crates/zterm-network/src/receiver_engine.rs",
  "rust/crates/zterm-network/src/connection_config_share.rs",
  "rust/crates/zterm-network/src/traversal_config.rs",
  "rust/crates/zterm-network/src/app_page_navigation.rs",
  "rust/crates/zterm-network/src/stream_recovery.rs",
  "rust/crates/zterm-network/src/file_transfer.rs",
  "rust/crates/zterm-network/src/file_transfer_resume.rs",
  "rust/crates/zterm-network/src/last_stream_target.rs",
  "rust/crates/zterm-network/src/remote_window_semantics.rs",
  "rust/crates/zterm-network/src/workspace_synced_layout.rs",
  "rust/crates/zterm-network/src/hub_policy.rs",
  "rust/crates/zterm-network/src/cli_hub.rs",
  "rust/crates/zterm-network/src/cli_client.rs",
  "rust/crates/zterm-network/src/android_traversal_relay.rs",
  "rust/crates/zterm-network/src/android_session_chips.rs",
  "rust/crates/zterm-network/src/android_terminal_chips.rs",
  "rust/crates/zterm-network/src/android_workspace_chips.rs",
  "rust/crates/zterm-network/src/host_chips.rs",
  "rust/crates/zterm-network/src/shared_remote_window_chips.rs",
  "rust/crates/zterm-network/src/mac_chips.rs",
  "rust/crates/zterm-terminal/src/terminal_planner.rs",
  "rust/crates/zterm-terminal/src/frame_assembly.rs",
  "rust/crates/zterm-terminal/src/reliable_input.rs",
  "packages/daemon-lite/src/operators/file_hub_policy.rs",
  "packages/daemon-lite/src/operators/transfer/paste_policy.rs",
  "packages/daemon-lite/src/skeleton/mux_protocol_policy.rs",
  "rust/bins/zterm-media-rs/src/encoder_fsm.rs",
  "rust/bins/zterm-media-rs/src/stage_fsm.rs",
];

function stripRustCommentsAndStrings(src) {
  let out = "";
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i + 1 < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }
    if (ch === '"') {
      i++;
      while (i < src.length) {
        if (src[i] === "\\") {
          i += 2;
          continue;
        }
        if (src[i] === '"') {
          i++;
          break;
        }
        if (src[i] === "\n") out += "\n";
        i++;
      }
      continue;
    }
    if (ch === "'" && i + 2 < src.length && (src[i + 2] === "'" || src[i + 1] === "\\")) {
      i += src[i + 1] === "\\" ? 4 : 3;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

const IGNORED_WALK_DIRS = new Set([
  ".git",
  "node_modules",
  "target",
  "dist",
  "dist-electron",
  "vendor",
  "sdk",
  "build",
  ".gradle",
]);

function splitTopLevelTypeArgs(raw) {
  const parts = [];
  let depthAngle = 0;
  let depthParen = 0;
  let depthBracket = 0;
  let depthBrace = 0;
  let cur = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "<") depthAngle++;
    else if (ch === ">" && raw[i - 1] !== "-" && raw[i - 1] !== "=" && depthAngle > 0) depthAngle--;
    else if (ch === "(") depthParen++;
    else if (ch === ")" && depthParen > 0) depthParen--;
    else if (ch === "[") depthBracket++;
    else if (ch === "]" && depthBracket > 0) depthBracket--;
    else if (ch === "{") depthBrace++;
    else if (ch === "}" && depthBrace > 0) depthBrace--;

    if (
      ch === "," &&
      depthAngle === 0 &&
      depthParen === 0 &&
      depthBracket === 0 &&
      depthBrace === 0
    ) {
      parts.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function extractCompositeChipSlotLists(text) {
  const results = [];
  const re = /\bCompositeChip\s*</g;
  let match;
  while ((match = re.exec(text)) !== null) {
    const start = match.index + match[0].length;
    let depth = 1;
    let i = start;
    while (i < text.length && depth > 0) {
      const ch = text[i];
      if (ch === "<") depth++;
      else if (ch === ">" && text[i - 1] !== "-" && text[i - 1] !== "=") depth--;
      i++;
    }
    if (depth === 0) {
      results.push(splitTopLevelTypeArgs(text.slice(start, i - 1)));
    }
  }
  return results;
}

function walkTree(dir, onDir, onFile) {
  if (!existsSync(dir)) return;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (IGNORED_WALK_DIRS.has(entry.name)) continue;
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      onDir(fullPath, entry.name);
      walkTree(fullPath, onDir, onFile);
    } else if (entry.isFile()) {
      onFile(fullPath, entry.name);
    }
  }
}

function resolveBin(envVar, name) {
  const candidates = [
    process.env[envVar],
    join(homedir(), ".cargo", "bin", name),
    `/Users/fanzhang/.cargo/bin/${name}`,
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  const probe = spawnSync(name, ["--version"], { encoding: "utf8" });
  if (probe.status === 0 && !probe.error) return name;
  return null;
}

function resolveTableToolPath() {
  const candidates = [
    process.env.APPSDK_TABLE_TOOL,
    join(homedir(), ".agents", "skills", "table-driven-architecture", "scripts", "table_tool.py"),
    "/Users/fanzhang/.agents/skills/table-driven-architecture/scripts/table_tool.py",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function findBalancedBlock(text, openPos, openCh, closeCh) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = openPos; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === openCh) depth++;
    else if (c === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function extractQuotedLiterals(src) {
  const out = [];
  const re = /"([^"]+)"/g;
  let m;
  while ((m = re.exec(src)) !== null) out.push(m[1]);
  return out;
}

export function checkMacroAwareCircuitsAndRegistry(root) {
  const errors = [];
  const registryPath = join(root, "rust/crates/zterm-network/src/chips_registry.rs");
  if (!existsSync(registryPath)) {
    errors.push("missing canonical @table:chips registry at rust/crates/zterm-network/src/chips_registry.rs");
    return errors;
  }
  const regText = readFileSync(registryPath, "utf8");
  if (!regText.includes("@table:chips")) {
    errors.push("rust/crates/zterm-network/src/chips_registry.rs missing @table:chips marker");
    return errors;
  }
  const registered = new Map();
  for (const m of regText.matchAll(/chip_id:\s*"([^"]+)"/g)) {
    const cid = m[1];
    if (registered.has(cid)) {
      errors.push(`duplicate chip_id "${cid}" in @table:chips registry`);
    } else {
      registered.set(cid, true);
    }
  }

  const seenCircuits = new Map();
  const scanRoots = ["rust/crates", "rust/bins", "packages/daemon-lite/src", "android/native/dagpipe/src"];
  for (const dirRel of scanRoots) {
    walkTree(
      join(root, dirRel),
      () => {},
      (filePath, fileName) => {
        if (!fileName.endsWith(".rs")) return;
        const rel = relative(root, filePath).replace(/\\/g, "/");
        if (
          rel.includes("zterm-chip-wrapper")
          || rel.includes("/tests/")
          || rel.endsWith("chips_registry.rs")
        ) {
          return;
        }
        const prod = readFileSync(filePath, "utf8").split("#[cfg(test)]")[0];
        const code = stripRustCommentsAndStringsPreserveQuotes(prod);

        const recordCircuit = (cid, cin, cout, stages) => {
          if (seenCircuits.has(cid)) {
            errors.push(`duplicate circuit "${cid}" in ${rel} (already declared in ${seenCircuits.get(cid)})`);
          } else {
            seenCircuits.set(cid, rel);
          }
          if (!registered.has(cid)) {
            errors.push(`unregistered circuit "${cid}" in ${rel} (missing from @table:chips registry)`);
          }
          if (stages.length < 2) {
            errors.push(`single-chip or empty shell circuit "${cid}" in ${rel} (${stages.length} stage(s)); minimum is 2`);
            return;
          }
          const avail = new Set([cin]);
          for (const [stageName, stageIn, stageOut] of stages) {
            if (!avail.has(stageIn)) {
              errors.push(`broken input wire in circuit "${cid}" (${rel}): stage "${stageName}" expects "${stageIn}" (available: ${[...avail].join(", ")})`);
            }
            avail.add(stageOut);
          }
          if (!avail.has(cout)) {
            errors.push(`missing exit wire in circuit "${cid}" (${rel}): exit "${cout}" is never produced`);
          }
        };

        const macroRe = /\bzterm_chips_(linear|chain|stages)!\s*\(/g;
        let mm;
        while ((mm = macroRe.exec(code)) !== null) {
          const kind = mm[1];
          const end = findBalancedBlock(code, mm.index + mm[0].length - 1, "(", ")");
          if (end === -1) continue;
          const body = code.slice(mm.index + mm[0].length, end);
          const lits = extractQuotedLiterals(body);
          if (kind === "linear" && lits.length >= 6) {
            const [cid, cin, cmid, cout, s1, s2] = lits;
            recordCircuit(cid, cin, cout, [[s1, cin, cmid], [s2, cmid, cout]]);
          } else if ((kind === "chain" || kind === "stages") && lits.length >= 3) {
            const [cid, cin, cout] = lits;
            let searchFrom = 0;
            if (kind === "chain") {
              const sIdx = body.indexOf("stages");
              if (sIdx >= 0) searchFrom = sIdx;
            } else {
              const cm = /\bchain\s+"[^"]+"\s*,\s*"[^"]+"\s*,\s*"[^"]+"\s*,/.exec(body);
              if (cm) searchFrom = cm.index + cm[0].length;
            }
            const brStart = body.indexOf("[", searchFrom);
            const brEnd = brStart >= 0 ? findBalancedBlock(body, brStart, "[", "]") : -1;
            const stages = [];
            if (brStart >= 0 && brEnd > brStart) {
              const inner = body.slice(brStart + 1, brEnd);
              let pos = 0;
              while (pos < inner.length) {
                const tp = inner.indexOf("(", pos);
                if (tp === -1) break;
                const te = findBalancedBlock(inner, tp, "(", ")");
                if (te === -1) break;
                const tl = extractQuotedLiterals(inner.slice(tp + 1, te));
                if (tl.length >= 3) stages.push([tl[0], tl[1], tl[2]]);
                pos = te + 1;
              }
            }
            recordCircuit(cid, cin, cout, stages);
          }
        }

        const directRe = /StaticChain\s*::\s*bind_chips\s*\(/g;
        let dm;
        while ((dm = directRe.exec(code)) !== null) {
          const end = findBalancedBlock(code, dm.index + dm[0].length - 1, "(", ")");
          if (end === -1) continue;
          const body = code.slice(dm.index + dm[0].length, end);
          const lits = extractQuotedLiterals(body);
          if (lits.length < 3) continue;
          const [cid, cin, cout] = lits;
          const brStart = body.indexOf("[");
          const brEnd = brStart >= 0 ? findBalancedBlock(body, brStart, "[", "]") : -1;
          const stages = [];
          if (brStart >= 0 && brEnd > brStart) {
            const inner = body.slice(brStart + 1, brEnd);
            const chipRe = /Chip\s*::\s*new\s*\(/g;
            let cm;
            while ((cm = chipRe.exec(inner)) !== null) {
              const ce = findBalancedBlock(inner, cm.index + cm[0].length - 1, "(", ")");
              if (ce === -1) continue;
              const tl = extractQuotedLiterals(inner.slice(cm.index + cm[0].length, ce));
              if (tl.length >= 3) stages.push([tl[0], tl[1], tl[2]]);
            }
          }
          recordCircuit(cid, cin, cout, stages);
        }
      },
    );
  }

  for (const cid of registered.keys()) {
    if (!seenCircuits.has(cid)) {
      errors.push(`dead registered chip "${cid}" in @table:chips registry (no matching live circuit)`);
    }
  }
  return errors;
}

function stripRustCommentsAndStringsPreserveQuotes(src) {
  let out = "";
  let i = 0;
  while (i < src.length) {
    if (src[i] === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (src[i] === "/" && src[i + 1] === "*") {
      i += 2;
      while (i + 1 < src.length && !(src[i] === "*" && src[i + 1] === "/")) {
        if (src[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      continue;
    }
    if (src[i] === '"') {
      out += '"';
      i++;
      while (i < src.length) {
        if (src[i] === "\\") {
          out += src[i] + (src[i + 1] ?? "");
          i += 2;
          continue;
        }
        out += src[i];
        if (src[i] === '"') {
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += src[i];
    i++;
  }
  return out;
}

export const ALLOWED_NON_EDGE_DEAD_END_OBJECTS = new Set([]);

export function collectBlockingTableAuditIssues(audit) {
  const blocking = [];
  for (const err of audit.errors ?? []) {
    if (err.code === "DEAD_END_STATE") {
      const obj = String(err.target || "").split(".")[0];
      if (ALLOWED_NON_EDGE_DEAD_END_OBJECTS.has(obj)) continue;
    }
    blocking.push(`[ERROR] ${err.code} | ${err.target} | ${err.detail}`);
  }
  for (const warn of audit.warnings ?? []) {
    if (warn.code === "UNPROTECTED_ROUTE_OP") {
      blocking.push(`[WARN] ${warn.code} | ${warn.target} | ${warn.detail}`);
      continue;
    }
    if (warn.code === "WILD_STATE_WRITE" || warn.code === "WILD_STATE_BRANCH") {
      const target = String(warn.target || "");
      if (
        target.startsWith("packages/cli/scripts/")
        || target.startsWith("android/native/android/app/src/main/assets/native-bridge.js:")
      ) {
        continue;
      }
      blocking.push(`[WARN] ${warn.code} | ${warn.target} | ${warn.detail}`);
    }
  }
  return blocking;
}

export function checkRepoAppsdkGovernance(root, options = {}) {
  const { requireAppsdkCli = false, runExternalTools = true } = options;
  const errors = [];

  for (const relUnit of ALL_GOVERNED_APPSDK_UNITS) {
    const unitDir = relUnit === "." ? root : join(root, relUnit);
    const projPath = join(unitDir, ".appsdk", "project.json");
    const reqPath = join(unitDir, ".appsdk", "requirements.json");

    let projectId = null;
    if (!existsSync(projPath)) {
      errors.push(`missing .appsdk/project.json in ${relUnit}`);
    } else {
      try {
        const proj = JSON.parse(readFileSync(projPath, "utf8"));
        if (typeof proj.project_id !== "string" || !proj.project_id.trim()) {
          errors.push(`${relUnit}/.appsdk/project.json missing project_id`);
        } else {
          projectId = proj.project_id.trim();
        }
        for (const key of ["skeleton", "operators", "config"]) {
          if (typeof proj[key] !== "string" || !proj[key].trim()) {
            errors.push(`${relUnit}/.appsdk/project.json missing ${key}`);
          } else if (!existsSync(join(unitDir, proj[key]))) {
            errors.push(`${relUnit}/.appsdk/project.json ${key} directory missing: ${proj[key]}`);
          }
        }
        if (typeof proj.blackbox_test_command !== "string" || !proj.blackbox_test_command.trim()) {
          errors.push(`${relUnit}/.appsdk/project.json missing blackbox_test_command`);
        }
      } catch (err) {
        errors.push(`invalid JSON in ${relUnit}/.appsdk/project.json: ${err.message}`);
      }
    }

    if (!existsSync(reqPath)) {
      errors.push(`missing .appsdk/requirements.json in ${relUnit}`);
    } else {
      try {
        const req = JSON.parse(readFileSync(reqPath, "utf8"));
        if (projectId && req.project_id !== projectId) {
          errors.push(`${relUnit}/.appsdk/requirements.json project_id mismatch (${req.project_id} != ${projectId})`);
        }
        if (req.schema_version !== 1 || !Number.isInteger(req.version) || req.version < 1) {
          errors.push(`${relUnit}/.appsdk/requirements.json invalid schema_version or version`);
        }
        if (!Array.isArray(req.changes) || req.changes.length < 1) {
          errors.push(`${relUnit}/.appsdk/requirements.json missing authorized changes`);
        }
      } catch (err) {
        errors.push(`invalid JSON in ${relUnit}/.appsdk/requirements.json: ${err.message}`);
      }
    }
  }

  // Scan all source & docs trees repo-wide: 0 FORBIDDEN_LAYER_DIRS, 0 .graph.json, 0 singular @table:decision, 0 runtime FixedChips / hollow slots
  const referencedTableObjects = new Map();

  for (const treeRel of REPO_SOURCE_TREES) {
    walkTree(
      join(root, treeRel),
      (dirPath, dirName) => {
        if (FORBIDDEN_LAYER_DIRS.has(dirName)) {
          errors.push(`forbidden layer directory "${dirName}" found at ${relative(root, dirPath)}`);
        }
      },
      (filePath, fileName) => {
        const relFile = relative(root, filePath);
        if (fileName.endsWith(".graph.json")) {
          errors.push(`legacy dynamic SESE .graph.json forbidden at ${relFile}; use compile-time 4-slot CompositeChip`);
          return;
        }
        if (!fileName.includes("bundle") && /\.(rs|ts|tsx|mjs|js)$/.test(fileName)) {
          const text = readFileSync(filePath, "utf8");
          if (/@table:decision\b/.test(text)) {
            errors.push(`singular @table:decision typo in ${relFile}`);
          }
          if (fileName.endsWith(".rs") && /\bFixedChips\b/.test(text)) {
            errors.push(`legacy runtime FixedChips slot found in ${relFile}; use #[compile_chips(typed)] / StaticChain::bind_chips`);
          }
          const isTestFile =
            /\.(?:test|spec)\.[A-Za-z0-9]+$/.test(fileName) ||
            relFile.includes("/tests/") ||
            relFile.includes("/__tests__/");
          if (!isTestFile && fileName.endsWith(".rs")) {
            if (/#\[(?:appsdk_chip_compiler::)?compile_chips\]/.test(text)) {
              errors.push(`untyped #[compile_chips] in ${relFile}; use #[compile_chips(typed)]`);
            }
            if (/\bparse_graph_json\s*\(/.test(text)) {
              errors.push(`dynamic SESE Runtime::new / parse_graph_json forbidden in ${relFile}`);
            }
            for (const slots of extractCompositeChipSlotLists(text)) {
              if (slots.some((s) => s === "()")) {
                errors.push(`hollow () slot in Rust CompositeChip<...> in ${relFile}`);
              }
            }
          }
          if (!isTestFile && /\.(ts|tsx|mjs|js)$/.test(fileName) && relFile !== "packages/runtime-contracts/src/operators/chips.ts") {
            for (const slots of extractCompositeChipSlotLists(text)) {
              if (slots.some((s) => s === "undefined" || s === "null" || s === "void")) {
                errors.push(`hollow ${slots.join(", ")} slot in TypeScript CompositeChip<...> in ${relFile}`);
              }
            }
          }
          for (const match of text.matchAll(/@table:(?:transitions|decisions|ui)\b[^\n]*?\bobject=([A-Za-z0-9_]+)/g)) {
            const objName = match[1];
            if (!referencedTableObjects.has(objName)) {
              referencedTableObjects.set(objName, relFile);
            }
          }
        }
      },
    );
  }

  for (const docDir of ["android/docs/dagpipe"]) {
    walkTree(
      join(root, docDir),
      () => {},
      (filePath, fileName) => {
        if (fileName.endsWith(".graph.json")) {
          errors.push(`legacy dynamic SESE .graph.json forbidden at ${relative(root, filePath)}; use compile-time 4-slot CompositeChip`);
        }
      },
    );
  }

  if (existsSync(join(root, "scripts/run-gate.mjs"))) {
    const gateTxt = readFileSync(join(root, "scripts/run-gate.mjs"), "utf8");
    for (const match of gateTxt.matchAll(/@table:(?:transitions|decisions|ui)\b[^\n]*?\bobject=([A-Za-z0-9_]+)/g)) {
      referencedTableObjects.set(match[1], "scripts/run-gate.mjs");
    }
  }

  for (const rsRel of COMPILE_TIME_CHIP_RUST_FILES) {
    const abs = join(root, rsRel);
    if (!existsSync(abs)) {
      errors.push(`missing Rust chip module: ${rsRel}`);
      continue;
    }
    const text = readFileSync(abs, "utf8");
    if (!text.includes("compile_chips(typed)") || !text.includes("StaticChain::bind_chips")) {
      errors.push(`${rsRel} must use compile-time #[compile_chips(typed)] and StaticChain::bind_chips`);
    }
  }

  for (const chipJs of COMPILE_TIME_CHIP_JS_FILES) {
    const abs = join(root, chipJs);
    if (!existsSync(abs) || !readFileSync(abs, "utf8").includes("bindTypedChips")) {
      errors.push(`missing TypeScript CompositeChip compiler in ${chipJs}`);
    }
  }

  for (const relCircuit of ZERO_BRANCH_CIRCUIT_RUST_FILES) {
    const abs = join(root, relCircuit);
    if (!existsSync(abs)) {
      errors.push(`missing zero-branch policy circuit file ${relCircuit}`);
      continue;
    }
    const raw = readFileSync(abs, "utf8");
    const prod = raw.split("#[cfg(test)]")[0];
    if (!prod.includes("pipeline_runtime::operators")) {
      errors.push(`${relCircuit} must import global pipeline_runtime::operators`);
    }
    const pureCircuitHeader = "// " + "@chip:" + "circuit-pure";
    if (!raw.startsWith(pureCircuitHeader)) {
      errors.push(`${relCircuit} must declare ${pureCircuitHeader} header`);
    }
    const cleaned = stripRustCommentsAndStrings(prod);
    const lines = cleaned.split("\n");
    for (let idx = 0; idx < lines.length; idx++) {
      const m = lines[idx].match(/(^|[^A-Za-z0-9_])(if|match)\s/);
      if (m) {
        errors.push(`forbidden handwritten \`${m[2]}\` branch in ${relCircuit}:${idx + 1}: ${lines[idx].trim()}`);
      }
    }
  }

  if (runExternalTools || existsSync(join(root, "rust/crates/zterm-network/src/chips_registry.rs"))) {
    errors.push(...checkMacroAwareCircuitsAndRegistry(root));
  }

  if (runExternalTools) {
    const appsdkBin = resolveBin("APPSDK_BIN", "appsdk");
    if (!appsdkBin) {
      if (requireAppsdkCli) {
        errors.push("appsdk CLI binary not found");
      }
    } else {
      for (const relUnit of ALL_GOVERNED_APPSDK_UNITS) {
        const unitDir = relUnit === "." ? root : join(root, relUnit);
        for (const subcmd of [["verify", unitDir], ["requirements", "verify", unitDir]]) {
          const res = spawnSync(appsdkBin, subcmd, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
          if (res.status !== 0) {
            errors.push(`appsdk ${subcmd[0]} failed for ${relUnit}: ${(res.stderr || res.stdout || "").trim()}`);
          }
        }
      }
    }

    const tableTool = resolveTableToolPath();
    if (tableTool) {
      const hasIsolatedV3 = existsSync(join(root, "v3", ".appsdk", "project.json"));
      let legacyTableRoot = root;
      let tempLegacyView = null;
      try {
        if (hasIsolatedV3) {
          // Run legacy table_tool.py audits in an isolated view excluding v3/
          // with real directories and symlinked files (Python os.walk ignores
          // symlinked directories by default) so parallel v3 Ontology tables
          // never collide with legacy tables while keeping legacy audits exact.
          tempLegacyView = mkdtempSync(join(tmpdir(), "zterm-legacy-table-view-"));
          const populateLegacyView = (srcDir, dstDir, isRoot) => {
            for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
              if (IGNORED_WALK_DIRS.has(entry.name)) continue;
              if (isRoot && entry.name === "v3") continue;
              const srcPath = join(srcDir, entry.name);
              const dstPath = join(dstDir, entry.name);
              if (entry.isDirectory()) {
                mkdirSync(dstPath, { recursive: true });
                populateLegacyView(srcPath, dstPath, false);
              } else if (entry.isFile()) {
                symlinkSync(srcPath, dstPath);
              }
            }
          };
          populateLegacyView(root, tempLegacyView, true);
          legacyTableRoot = tempLegacyView;
        }

        const stdRes = spawnSync(
          "python3",
          [tableTool, "check-standard", "--root", legacyTableRoot, "--strict"],
          { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
        );
        if (stdRes.status !== 0) {
          errors.push(`repo-wide table_tool.py check-standard --strict failed: ${(stdRes.stderr || stdRes.stdout || "").trim()}`);
        }
        const res = spawnSync(
          "python3",
          [tableTool, "extract", "--root", legacyTableRoot, "--strict", "--json"],
          { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
        );
        if (res.status !== 0) {
          errors.push(`repo-wide table_tool.py extract --strict failed: ${(res.stderr || res.stdout || "").trim()}`);
        } else {
          try {
            const report = JSON.parse(res.stdout);
            if (report.ok !== true || (report.parseErrors && report.parseErrors.length > 0)) {
              errors.push(`repo-wide table_tool.py parseErrors: ${JSON.stringify(report.parseErrors)}`);
            }
            const declaredObjects = new Set(
              (report.tables?.objects ?? [])
                .map((row) => row.Object || row.object || row.id)
                .filter(Boolean),
            );
            for (const [objName, sourceFile] of referencedTableObjects.entries()) {
              if (!declaredObjects.has(objName)) {
                errors.push(`@table:* object "${objName}" in ${sourceFile} is not declared in any @table:objects Ontology`);
              }
            }
          } catch (err) {
            errors.push(`failed to parse repo-wide table_tool.py JSON output: ${err.message}`);
          }
        }

        const auditRes = spawnSync(
          "python3",
          [tableTool, "audit", "--root", legacyTableRoot, "--live", "--check-code", "--json"],
          { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
        );
        if (auditRes.error) {
          errors.push(`failed to spawn table_tool.py audit: ${auditRes.error.message}`);
        } else {
          try {
            const audit = JSON.parse(auditRes.stdout);
            const blocking = collectBlockingTableAuditIssues(audit);
            if (blocking.length > 0) {
              errors.push(`repo-wide table_tool.py audit found ${blocking.length} blocking issue(s):\n${blocking.slice(0, 20).join("\n")}`);
            }
          } catch (err) {
            errors.push(`failed to parse table_tool.py audit JSON output: ${err.message}`);
          }
        }

        if (hasIsolatedV3) {
          const v3Root = join(root, "v3");
          for (const v3Args of [
            ["check-standard", "--root", v3Root, "--strict"],
            ["audit", "--root", v3Root, "--strict"],
          ]) {
            const v3Res = spawnSync("python3", [tableTool, ...v3Args], {
              encoding: "utf8",
              maxBuffer: 32 * 1024 * 1024,
            });
            if (v3Res.status !== 0) {
              errors.push(`v3 table_tool.py ${v3Args[0]} --strict failed: ${(v3Res.stderr || v3Res.stdout || "").trim()}`);
            }
          }
        }
      } finally {
        if (tempLegacyView) {
          rmSync(tempLegacyView, { recursive: true, force: true });
        }
      }
    }
  }

  return { ok: errors.length === 0, errors };
}

function main() {
  const requireAppsdkCli = process.argv.includes("--require-appsdk-cli");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const result = checkRepoAppsdkGovernance(root, { requireAppsdkCli, runExternalTools: true });
  if (!result.ok) {
    console.error("Full-repo AppSDK governance gate failed:");
    for (const err of result.errors) {
      console.error(`- ${err}`);
    }
    process.exit(1);
  }
  console.log(
    `Full-repo AppSDK governance gate passed (${ALL_GOVERNED_APPSDK_UNITS.length} governed units, 0 legacy .graph.json files, 100% @table:* Ontology closure, compile-time StaticChain chips).`,
  );
}

function isDirectInvocation() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectInvocation()) {
  main();
}
