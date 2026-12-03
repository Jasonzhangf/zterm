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
      for (const source of ['Cargo.toml', 'Cargo.lock', 'src/lib.rs', 'src/workspace.rs']) {
        this.addWatchFile(join(crateDir, source));
      }
      const wasm = await buildWorkspaceCore();
      return `
        const bytes = Uint8Array.from(atob(${JSON.stringify(wasm.toString('base64'))}), ch => ch.charCodeAt(0));
        const module = new WebAssembly.Module(bytes);
        const instance = new WebAssembly.Instance(module);
        export const resolveWorkspaceFocus = instance.exports.resolve_workspace_focus;
      `;
    },
  };
}
