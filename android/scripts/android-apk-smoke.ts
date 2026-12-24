#!/usr/bin/env tsx
// Android L5 APK smoke wrapper.
// The legacy implementation depended on /debug/runtime/* endpoints from the
// retired Node.js daemon (#244). The real-device evidence script now owns the
// installed-device proof: isolated daemon-lite + isolated tmux socket + current
// Android workspace UI navigation + tmux/DOM round-trip.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const androidDir = resolve(here, '..');

const forwarded: string[] = [];
for (let index = 2; index < process.argv.length; index += 1) {
  const value = process.argv[index]!;
  if (value.startsWith('--serial=')) {
    forwarded.push('--serial', value.slice('--serial='.length));
  } else if (value.startsWith('--apk=')) {
    forwarded.push('--apk', value.slice('--apk='.length));
  } else if (value.startsWith('--token=')) {
    forwarded.push('--token', value.slice('--token='.length));
  } else {
    forwarded.push(value);
  }
}

if (!forwarded.includes('--apk') && !forwarded.includes('--build')) {
  forwarded.unshift('--build');
}

const result = spawnSync(
  'pnpm',
  ['exec', 'tsx', resolve(here, 'terminal-real-device-evidence.ts'), ...forwarded],
  { cwd: androidDir, stdio: 'inherit' },
);
process.exit(result.status ?? 1);