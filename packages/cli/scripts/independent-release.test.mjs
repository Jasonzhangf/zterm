import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { resolve } from 'node:path';
import { resolveFixtureRuntime } from './platform-smoke-helper.mjs';

test('fixture input is explicit even when HOME is set', () => {
  assert.throws(() => resolveFixtureRuntime({ HOME: process.cwd() }), /CLI_BLACKBOX_RUNTIME/);
  const root = process.cwd();
  const runtime = resolveFixtureRuntime({ CLI_BLACKBOX_RUNTIME: root });
  assert.equal(runtime.daemonEntry, resolve(root, 'server.cjs'));
  assert.equal(runtime.nativePath, resolve(root, 'dagpipe.node'));
});

test('CLI release works without the retired daemon source or platform build', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const workflow = read('../../../.github/workflows/cli-platform.yml');
  assert.equal(workflow.includes('prepare-daemon-platform-release'), false);
  for (const path of ['../../../android/scripts/cli-blackbox.ts', './rtc-fixture.mjs']) {
    assert.equal(read(path).includes("'src', 'server', 'server.ts'"), false, path);
  }
});
