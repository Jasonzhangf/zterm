#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: cliArgs } = parseArgs({
  options: {
    'build-only': { type: 'boolean', default: false },
    'skip-build': { type: 'boolean', default: false },
    'web-dir': { type: 'string' },
    'out-dir': { type: 'string' },
  },
  strict: false,
});

const scriptDir = dirname(fileURLToPath(import.meta.url));
const harmonyRoot = resolve(scriptDir, '..');
const repoRoot = resolve(harmonyRoot, '..');
const webDir = cliArgs['web-dir'] ? resolve(String(cliArgs['web-dir'])) : resolve(harmonyRoot, 'entry/src/main/resources/rawfile/web');
const distDir = cliArgs['out-dir'] ? resolve(String(cliArgs['out-dir'])) : resolve(harmonyRoot, 'update-dist');

const buildOnly = Boolean(cliArgs['build-only']);
const skipBuild = Boolean(cliArgs['skip-build']);

const RELAY_SSH_HOST = process.env.ZTERM_RELAY_SSH_HOST || '159.75.134.56';
const RELAY_SSH_USER = process.env.ZTERM_RELAY_SSH_USER || 'root';
const RELAY_SSH_KEY = process.env.ZTERM_RELAY_SSH_KEY || join(homedir(), '.ssh/claw.pem');
const RELAY_UPDATES_DIR = process.env.ZTERM_RELAY_UPDATES_DIR || '/var/lib/zterm-traversal-relay/updates';
const RELAY_MANIFEST_URL =
  process.env.ZTERM_HARMONY_MANIFEST_URL || 'https://relay.codewhisper.cc:18443/relay/updates/harmony-web-latest.json';

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function main() {
  if (!skipBuild) {
    execFileSync(process.execPath, [join(harmonyRoot, 'scripts/sync-version.mjs')], {
      cwd: repoRoot,
      stdio: 'inherit',
    });
    execFileSync('pnpm', ['--dir', join(repoRoot, 'android'), 'exec', 'vite', 'build', '--config', '../harmony/scripts/vite.config.ts'], {
      cwd: repoRoot,
      stdio: 'inherit',
    });
  }

  const metaPath = join(webDir, 'web-meta.json');
  if (!existsSync(metaPath)) {
    throw new Error(`Missing Harmony web-meta.json at ${metaPath}`);
  }
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const versionName = String(meta.versionName || '').trim();
  const versionCode = Number(meta.versionCode);
  const buildNumber = Number(meta.buildNumber) || 0;
  if (!versionName || !Number.isSafeInteger(versionCode) || versionCode <= 0) {
    throw new Error(`Invalid web-meta.json: ${JSON.stringify(meta)}`);
  }

  mkdirSync(distDir, { recursive: true });
  const zipName = `zterm-harmony-web-${versionName}.zip`;
  const zipPath = join(distDir, zipName);
  if (existsSync(zipPath)) {
    unlinkSync(zipPath);
  }
  execFileSync('zip', ['-rq', zipPath, '.'], { cwd: webDir, stdio: 'inherit' });

  const sha256 = sha256File(zipPath);
  const size = statSync(zipPath).size;
  const manifest = {
    versionName,
    versionCode,
    buildNumber,
    zipUrl: zipName,
    sha256,
    size,
    publishedAt: new Date().toISOString(),
    notes: [],
  };
  const manifestPath = join(distDir, 'harmony-web-latest.json');
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  console.log('[harmony-web-ota] packaged');
  console.log(`- versionName: ${versionName}`);
  console.log(`- versionCode: ${versionCode}`);
  console.log(`- zip: ${zipPath}`);
  console.log(`- sha256: ${sha256}`);
  console.log(`- size: ${size}`);

  if (buildOnly) {
    return;
  }

  execFileSync(
    'scp',
    ['-o', 'IdentitiesOnly=yes', '-i', RELAY_SSH_KEY, manifestPath, zipPath, `${RELAY_SSH_USER}@${RELAY_SSH_HOST}:${RELAY_UPDATES_DIR}/`],
    { stdio: 'inherit' },
  );
  const remoteManifestRaw = execFileSync('curl', ['-fsS', RELAY_MANIFEST_URL], { encoding: 'utf8' });
  const remoteManifest = JSON.parse(remoteManifestRaw);
  if (remoteManifest.versionCode !== versionCode || remoteManifest.sha256 !== sha256) {
    throw new Error(`Relay harmony-web-latest.json mismatch: ${remoteManifestRaw}`);
  }
  const zipUrl = `${RELAY_MANIFEST_URL.replace(/\/harmony-web-latest\.json$/, '')}/${zipName}`;
  execFileSync('curl', ['-fsSI', zipUrl], { stdio: 'inherit' });
  console.log(`[harmony-web-ota] published ${RELAY_MANIFEST_URL}`);
}

main();
