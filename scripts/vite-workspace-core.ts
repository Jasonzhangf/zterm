import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const crateDir = fileURLToPath(new URL('../rust/crates/zterm-core/', import.meta.url));
const moduleId = 'virtual:zterm-workspace-core';
const resolvedId = '\0' + moduleId;

async function buildWorkspaceCore() {
  const targetDir = join(crateDir, 'target');
  const run = promisify(execFile);
  await run('cargo', [
    'build', '--locked', '--release', '--target', 'wasm32-unknown-unknown',
    '--target-dir', targetDir,
  ], { cwd: crateDir });

  return readFile(join(targetDir, 'wasm32-unknown-unknown', 'release', 'zterm_core.wasm'));
}

export default function workspaceCore() {
  return {
    name: 'zterm-workspace-core',
    resolveId(id: string) {
      if (id === moduleId) return resolvedId;
    },
    async load(this: { addWatchFile(path: string): void }, id: string) {
      if (id !== resolvedId) return;
      for (const source of [
        'Cargo.toml', 'Cargo.lock', 'src/lib.rs', 'src/workspace.rs',
        'src/workspace_profile.rs', 'src/workspace_profile_wasm.rs', 'src/workspace_display.rs',
      ]) {
        this.addWatchFile(join(crateDir, source));
      }
      const wasm = await buildWorkspaceCore();
      return `
        const bytes = Uint8Array.from(atob(${JSON.stringify(wasm.toString('base64'))}), ch => ch.charCodeAt(0));
        let coreInstance = null;
        let asyncInitPromise = null;
        if (typeof WebAssembly !== 'undefined' && typeof WebAssembly.instantiate === 'function') {
          asyncInitPromise = WebAssembly.instantiate(bytes).then((res) => {
            coreInstance = res.instance;
            return coreInstance;
          }).catch(() => null);
        }
        function tryGetCoreExports() {
          if (coreInstance) return coreInstance.exports;
          try {
            const module = new WebAssembly.Module(bytes);
            coreInstance = new WebAssembly.Instance(module);
            return coreInstance.exports;
          } catch {
            return null;
          }
        }
        function getCoreExports() {
          const core = tryGetCoreExports();
          if (core) return core;
          throw new Error('zterm-workspace-core WebAssembly module is still initializing.');
        }
        export function resolveWorkspaceFocus(candidateCount, requestedIndex, restore) {
          const core = tryGetCoreExports();
          if (core) {
            return core.resolve_workspace_focus(candidateCount, requestedIndex, restore);
          }
          const count = Number(candidateCount) | 0;
          const req = Number(requestedIndex) | 0;
          if (req >= 0 && req < count) return req;
          return restore && count > 0 ? 0 : -1;
        }
        export function stepWorkspaceNewTab(...args) {
          return getCoreExports().step_workspace_new_tab(...args);
        }
        export function workspaceDisplaySize(width, height) {
          return getCoreExports().workspace_display_size(width, height);
        }
        export function canonicalizeWorkspaceProfile(input) {
          const core = getCoreExports();
          const encoded = new TextEncoder().encode(input);
          const pointer = core.workspace_profile_prepare(encoded.length);
          if (pointer === 0) throw new Error('Workspace profile is too large.');
          try {
            new Uint8Array(core.memory.buffer, pointer, encoded.length).set(encoded);
            const length = core.workspace_profile_canonicalize();
            const output = new TextDecoder().decode(
              new Uint8Array(core.memory.buffer, core.workspace_profile_output(), Math.abs(length)),
            );
            if (length < 0) throw new Error(output);
            return output;
          } finally {
            core.workspace_profile_prepare(0);
          }
        }
        export const workspaceCoreReady = asyncInitPromise;
      `;
    },
  };
}
