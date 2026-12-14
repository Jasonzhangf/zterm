import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';

const core = new URL('../../../rust/crates/zterm-core/', import.meta.url);
execFileSync('cargo', [
  'build', '--locked', '--release', '--example', 'table_binding',
  '--target', 'wasm32-unknown-unknown', '--target-dir', 'target',
], { cwd: core, stdio: 'inherit' });
const bytes = readFileSync(new URL('target/wasm32-unknown-unknown/release/examples/table_binding.wasm', core));
writeFileSync(new URL('../src/fsm/table-binding.generated.ts', import.meta.url),
  'export const wasm = ' + JSON.stringify(bytes.toString('base64')) + ';\n');
