import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import test from 'node:test';
import { webDirectory } from '../../scripts/verify-web.mjs';

const verifier = fileURLToPath(new URL('../../scripts/verify-web.mjs', import.meta.url));
const temporaryRoot = fileURLToPath(new URL('./.verify-', import.meta.url));
const run = directory => spawnSync(process.execPath, [verifier, directory], { encoding: 'utf8' });

test('public verifier accepts the production bundle and executes embedded wterm', () => {
  const result = run(webDirectory);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /wterm: true/);
  assert.match(result.stdout, /workspace: true/);
});

const invalidBundles = [
  {
    name: 'absolute asset reference',
    expected: /Non-local asset/,
    async mutate(directory) {
      const path = join(directory, 'index.html');
      await writeFile(path, (await readFile(path, 'utf8')).replace('href="./assets/', 'href="/assets/'));
    },
  },
  {
    name: 'missing lazy chunk',
    expected: /ENOENT/,
    async mutate(directory) {
      const assets = join(directory, 'assets');
      const chunk = (await readdir(assets)).find(file => /^web-.*\.js$/.test(file));
      assert(chunk, 'Expected a production lazy web chunk');
      await rm(join(assets, chunk));
    },
  },
  {
    name: 'missing embedded WASM',
    expected: /Missing executable wterm WASM/,
    async mutate(directory) {
      const assets = join(directory, 'assets');
      for (const file of (await readdir(assets)).filter(file => file.endsWith('.js'))) {
        const path = join(assets, file);
        await writeFile(path, (await readFile(path, 'utf8')).replace(/AGFzbQ[A-Za-z0-9+/=]+/g, ''));
      }
    },
  },
];

for (const scenario of invalidBundles) {
  test(`public verifier rejects ${scenario.name}`, async () => {
    const directory = await mkdtemp(temporaryRoot);
    try {
      await cp(webDirectory, directory, { recursive: true });
      await scenario.mutate(directory);
      const result = run(directory);
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, scenario.expected);
      assert.doesNotMatch(result.stdout, /assets verified/);
    } finally {
      await rm(directory, { recursive: true });
    }
  });
}
