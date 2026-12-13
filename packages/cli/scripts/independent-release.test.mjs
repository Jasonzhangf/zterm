import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('CLI release works without the retired daemon source or platform build', () => {
  const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');
  const workflow = read('../../../.github/workflows/cli-platform.yml');
  assert.equal(workflow.includes('prepare-daemon-platform-release'), false);
  for (const path of ['../../../android/scripts/cli-blackbox.ts', './rtc-fixture.mjs']) {
    assert.equal(read(path).includes("'src', 'server', 'server.ts'"), false, path);
  }
});
