import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const harmonyRoot = resolve(scriptDir, '../..');
const publishScript = join(harmonyRoot, 'scripts/publish-web-ota.mjs');

test('publish-web-ota --build-only packages web-meta.json into zip and writes matching harmony-web-latest.json sha256', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'zterm-harmony-ota-test-'));
  const webDir = join(workDir, 'web');
  const distDir = join(workDir, 'update-dist');
  try {
    mkdirSync(join(webDir, 'assets'), { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><html><body><div id="root"></div></body></html>\n');
    writeFileSync(join(webDir, 'assets/index-test.js'), 'console.log("ota-test");\n');
    writeFileSync(
      join(webDir, 'web-meta.json'),
      JSON.stringify({ versionName: '0.1.6.3780', versionCode: 1100037800, buildNumber: 3780 }),
    );
    execFileSync(
      process.execPath,
      [publishScript, '--build-only', '--skip-build', '--web-dir', webDir, '--out-dir', distDir],
      { cwd: harmonyRoot, stdio: 'pipe' },
    );

    const manifestPath = join(distDir, 'harmony-web-latest.json');
    assert.ok(existsSync(manifestPath));
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(manifest.versionName, '0.1.6.3780');
    assert.equal(manifest.versionCode, 1100037800);
    assert.equal(manifest.buildNumber, 3780);
    assert.equal(manifest.zipUrl, 'zterm-harmony-web-0.1.6.3780.zip');

    const zipPath = join(distDir, manifest.zipUrl);
    assert.ok(existsSync(zipPath));
    const actualSha = createHash('sha256').update(readFileSync(zipPath)).digest('hex');
    assert.equal(manifest.sha256, actualSha);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
