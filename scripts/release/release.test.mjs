import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  RELEASE_MANIFEST_FILE,
  RELEASE_MANIFEST_SCHEMA,
  SHA256_SUMS_FILE,
  buildReleaseManifest,
  formatSha256Sums,
  readRepoVersions,
  sha256File,
  verifyStagedRelease,
} from './release-contract.mjs';

const testDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(testDir, '../..');
const releaseCli = join(testDir, 'release.mjs');

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'zterm-release-test-'));
  try {
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function makeTarGz(outPath, files) {
  const stage = mkdtempSync(join(tmpdir(), 'zterm-tar-stage-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(stage, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    execFileSync('tar', ['-czf', outPath, '-C', stage, '.']);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function makeZip(outPath, files) {
  const stage = mkdtempSync(join(tmpdir(), 'zterm-zip-stage-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(stage, rel);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    execFileSync(
      'python3',
      [
        '-c',
        [
          'import os, sys, zipfile',
          'src, dst = sys.argv[1], sys.argv[2]',
          'with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as z:',
          '  for root, _, names in os.walk(src):',
          '    for name in names:',
          '      full = os.path.join(root, name)',
          '      z.write(full, os.path.relpath(full, src))',
        ].join('\n'),
        stage,
        outPath,
      ],
    );
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

function writeStageMetadata(stageDir, { tag, commit, versions, selectedTargets }) {
  const manifest = buildReleaseManifest({
    tag,
    commit,
    versions,
    stageDir,
    selectedTargets,
    generatedAt: '2026-12-26T00:00:00.000Z',
  });
  writeFileSync(join(stageDir, RELEASE_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(join(stageDir, SHA256_SUMS_FILE), formatSha256Sums(manifest.assets));
  return manifest;
}

function createFullMockStages(root, versions) {
  const common = join(root, 'stage-common');
  const linux = join(root, 'stage-linux');
  const win = join(root, 'stage-win');
  const darwin = join(root, 'stage-darwin');
  mkdirSync(common, { recursive: true });
  mkdirSync(linux, { recursive: true });
  mkdirSync(win, { recursive: true });
  mkdirSync(darwin, { recursive: true });

  // CLI
  makeTarGz(join(common, `jsonstudio-zterm-cli-${versions.cliVersion}.tgz`), {
    'package/package.json': JSON.stringify({ name: '@jsonstudio/zterm-cli', version: versions.cliVersion }),
  });

  // Harmony Web-OTA
  const harmonyZipName = `zterm-harmony-web-${versions.androidVersionName}.zip`;
  const harmonyZipPath = join(common, harmonyZipName);
  makeZip(harmonyZipPath, {
    'web-meta.json': JSON.stringify({ versionName: versions.androidVersionName, versionCode: 1100000000 }),
    'index.html': '<!doctype html>',
  });
  writeFileSync(
    join(common, 'harmony-web-latest.json'),
    JSON.stringify({
      versionName: versions.androidVersionName,
      versionCode: 1100000000,
      zipUrl: harmonyZipName,
      sha256: sha256File(harmonyZipPath),
      size: statSync(harmonyZipPath).size,
    }),
  );

  // Linux daemon
  makeTarGz(join(linux, `zterm-daemon-${versions.daemonVersion}-linux-x64.tar.gz`), {
    [`zterm-daemon-${versions.daemonVersion}-linux-x64/bin/zterm-daemon-lite`]: 'elf-stub',
    [`zterm-daemon-${versions.daemonVersion}-linux-x64/daemon-release-meta.json`]: '{}',
  });

  // Windows daemon + installer
  makeZip(join(win, `zterm-daemon-${versions.daemonVersion}-win32-x64.zip`), {
    [`zterm-daemon-${versions.daemonVersion}-win32-x64/bin/zterm-daemon-lite.exe`]: 'pe-stub',
    [`zterm-daemon-${versions.daemonVersion}-win32-x64/bin/zterm-media-rs.exe`]: 'pe-stub',
    [`zterm-daemon-${versions.daemonVersion}-win32-x64/daemon-release-meta.json`]: '{}',
  });
  writeFileSync(join(win, `ZTerm-${versions.winVersion}-x64.exe`), 'nsis-installer-stub');

  // Darwin daemon + Android + Mac
  makeTarGz(join(darwin, `zterm-daemon-${versions.daemonVersion}-darwin-arm64.tar.gz`), {
    [`zterm-daemon-${versions.daemonVersion}-darwin-arm64/bin/zterm-daemon-lite`]: 'macho-stub',
    [`zterm-daemon-${versions.daemonVersion}-darwin-arm64/bin/zterm-media-rs`]: 'macho-stub',
    [`zterm-daemon-${versions.daemonVersion}-darwin-arm64/daemon-release-meta.json`]: '{}',
  });

  const apkName = `zterm-${versions.androidVersionName}.apk`;
  const apkPath = join(darwin, apkName);
  writeFileSync(apkPath, 'apk-binary-stub');
  writeFileSync(
    join(darwin, 'latest.json'),
    JSON.stringify({
      versionName: versions.androidVersionName,
      versionCode: 1100000000 + versions.androidBuildNumber * 10,
      apkUrl: apkName,
      sha256: sha256File(apkPath),
      size: statSync(apkPath).size,
    }),
  );

  const macArchiveName = `zterm-mac-${versions.macVersionName}-arm64.tar.gz`;
  const macArchivePath = join(darwin, macArchiveName);
  makeTarGz(macArchivePath, {
    'ZTerm.app/Contents/Info.plist': '<plist/>',
  });
  writeFileSync(
    join(darwin, 'mac-latest.json'),
    JSON.stringify({
      platform: 'darwin-arm64',
      versionName: versions.macVersionName,
      versionCode: 1100000000 + versions.macBuildNumber * 10,
      packageUrl: macArchiveName,
      sha256: sha256File(macArchivePath),
    }),
  );

  const tag = versions.defaultTag;
  const commit = '0123456789abcdef';
  writeStageMetadata(common, { tag, commit, versions, selectedTargets: ['cli', 'harmony-web'] });
  writeStageMetadata(linux, { tag, commit, versions, selectedTargets: ['daemon-linux-x64'] });
  writeStageMetadata(win, { tag, commit, versions, selectedTargets: ['daemon-win32-x64', 'win'] });
  writeStageMetadata(darwin, { tag, commit, versions, selectedTargets: ['daemon-darwin-arm64', 'android', 'mac'] });

  return { common, linux, win, darwin, tag, commit };
}

test('readRepoVersions reads canonical versions and keeps Harmony/Android aligned', () => {
  const versions = readRepoVersions(repoRoot);
  assert.match(versions.androidVersionName, /^\d+\.\d+\.\d+\.\d+$/u);
  assert.match(versions.macVersionName, /^\d+\.\d+\.\d+\.\d+$/u);
  assert.match(versions.cliVersion, /^\d+\.\d+\.\d+/u);
  assert.match(versions.daemonVersion, /^\d+\.\d+\.\d+/u);
  assert.equal(versions.defaultTag, `v${versions.androidVersionName}`);
  assert.equal(versions.harmonyVersionName, versions.androidVersionName);
});

test('merge + verify + publish --dry-run succeeds across full multi-platform mock stages', () => {
  withTempDir((tmp) => {
    const versions = readRepoVersions(repoRoot);
    const { common, linux, win, darwin, tag, commit } = createFullMockStages(tmp, versions);
    const merged = join(tmp, 'merged');

    execFileSync(
      process.execPath,
      [
        releaseCli,
        'merge',
        '--in', common,
        '--in', linux,
        '--in', win,
        '--in', darwin,
        '--out', merged,
        '--tag', tag,
        '--commit', commit,
      ],
      { encoding: 'utf8' },
    );

    const verifyOut = execFileSync(
      process.execPath,
      [releaseCli, 'verify', '--dir', merged, '--profile', 'full'],
      { encoding: 'utf8' },
    );
    const verifyResult = JSON.parse(verifyOut);
    assert.equal(verifyResult.ok, true, JSON.stringify(verifyResult));
    assert.equal(verifyResult.tag, tag);

    const manifest = JSON.parse(readFileSync(join(merged, RELEASE_MANIFEST_FILE), 'utf8'));
    assert.equal(manifest.schema, RELEASE_MANIFEST_SCHEMA);

    const dryRunOut = execFileSync(
      process.execPath,
      [releaseCli, 'publish', '--dir', merged, '--tag', tag, '--dry-run'],
      { encoding: 'utf8' },
    );
    const dryRun = JSON.parse(dryRunOut);
    assert.equal(dryRun.dryRun, true);
    assert.equal(dryRun.draft, true);
    assert.ok(dryRun.uploadAssets.includes(RELEASE_MANIFEST_FILE));
    assert.ok(dryRun.uploadAssets.includes(SHA256_SUMS_FILE));
    assert.ok(dryRun.uploadAssets.includes(`zterm-${versions.androidVersionName}.apk`));
    assert.ok(dryRun.uploadAssets.includes(`jsonstudio-zterm-cli-${versions.cliVersion}.tgz`));
  });
});

test('verify fails closed on missing required target, tampered asset, OTA mismatch, and missing archive entry', () => {
  withTempDir((tmp) => {
    const versions = readRepoVersions(repoRoot);
    const { common, linux, win, darwin, tag, commit } = createFullMockStages(tmp, versions);
    const merged = join(tmp, 'merged');
    execFileSync(process.execPath, [
      releaseCli, 'merge',
      '--in', common, '--in', linux, '--in', win, '--in', darwin,
      '--out', merged, '--tag', tag, '--commit', commit,
    ]);

    // 1. Missing required asset for full profile (only partial stage checked as full)
    const partialCheck = verifyStagedRelease(common, { profile: 'full' });
    assert.equal(partialCheck.ok, false);
    assert.ok(partialCheck.errors.some((e) => e.includes("Missing required asset for target 'android'")));

    // 2. Tampered file bytes (SHA-256 mismatch)
    const tamperedDir = join(tmp, 'tampered');
    execFileSync('cp', ['-r', merged, tamperedDir]);
    writeFileSync(join(tamperedDir, `ZTerm-${versions.winVersion}-x64.exe`), 'corrupted-bytes');
    const tamperCheck = verifyStagedRelease(tamperedDir, { profile: 'full' });
    assert.equal(tamperCheck.ok, false);
    assert.ok(tamperCheck.errors.some((e) => e.includes('SHA-256 mismatch') || e.includes('Size mismatch')));

    // 3. OTA manifest mismatch (latest.json wrong sha256)
    const badOtaDir = join(tmp, 'bad-ota');
    execFileSync('cp', ['-r', merged, badOtaDir]);
    const badLatest = JSON.parse(readFileSync(join(badOtaDir, 'latest.json'), 'utf8'));
    badLatest.sha256 = '0'.repeat(64);
    writeFileSync(join(badOtaDir, 'latest.json'), JSON.stringify(badLatest));
    writeStageMetadata(badOtaDir, { tag, commit, versions, selectedTargets: ['android', 'cli', 'harmony-web', 'daemon-darwin-arm64', 'daemon-linux-x64', 'daemon-win32-x64', 'mac', 'win'] });
    const otaCheck = verifyStagedRelease(badOtaDir, { profile: 'full' });
    assert.equal(otaCheck.ok, false);
    assert.ok(otaCheck.errors.some((e) => e.includes('latest.json sha256 mismatch')));

    // 4. Harmony OTA manifest mismatch
    const badHarmonyDir = join(tmp, 'bad-harmony');
    execFileSync('cp', ['-r', merged, badHarmonyDir]);
    const badH = JSON.parse(readFileSync(join(badHarmonyDir, 'harmony-web-latest.json'), 'utf8'));
    badH.sha256 = 'f'.repeat(64);
    writeFileSync(join(badHarmonyDir, 'harmony-web-latest.json'), JSON.stringify(badH));
    writeStageMetadata(badHarmonyDir, { tag, commit, versions, selectedTargets: ['android', 'cli', 'harmony-web', 'daemon-darwin-arm64', 'daemon-linux-x64', 'daemon-win32-x64', 'mac', 'win'] });
    const harmonyCheck = verifyStagedRelease(badHarmonyDir, { profile: 'full' });
    assert.equal(harmonyCheck.ok, false);
    assert.ok(harmonyCheck.errors.some((e) => e.includes('harmony-web-latest.json sha256 mismatch')));

    // 5. Missing required inner archive entry in daemon tarball
    const badArchiveDir = join(tmp, 'bad-archive');
    execFileSync('cp', ['-r', merged, badArchiveDir]);
    makeTarGz(join(badArchiveDir, `zterm-daemon-${versions.daemonVersion}-linux-x64.tar.gz`), {
      'only-readme.txt': 'missing daemon binary',
    });
    writeStageMetadata(badArchiveDir, { tag, commit, versions, selectedTargets: ['android', 'cli', 'harmony-web', 'daemon-darwin-arm64', 'daemon-linux-x64', 'daemon-win32-x64', 'mac', 'win'] });
    const archiveCheck = verifyStagedRelease(badArchiveDir, { profile: 'full' });
    assert.equal(archiveCheck.ok, false);
    assert.ok(archiveCheck.errors.some((e) => e.includes('missing required entry: zterm-daemon-lite')));
  });
});

test('merge fails closed on conflicting filenames with different bytes', () => {
  withTempDir((tmp) => {
    const versions = readRepoVersions(repoRoot);
    const d1 = join(tmp, 'd1');
    const d2 = join(tmp, 'd2');
    const out = join(tmp, 'merged');
    mkdirSync(d1, { recursive: true });
    mkdirSync(d2, { recursive: true });

    const fname = `ZTerm-${versions.winVersion}-x64.exe`;
    writeFileSync(join(d1, fname), 'build-one');
    writeFileSync(join(d2, fname), 'build-two');
    writeStageMetadata(d1, { tag: versions.defaultTag, commit: 'aaa', versions, selectedTargets: ['win'] });
    writeStageMetadata(d2, { tag: versions.defaultTag, commit: 'bbb', versions, selectedTargets: ['win'] });

    assert.throws(() => {
      execFileSync(process.execPath, [releaseCli, 'merge', '--in', d1, '--in', d2, '--out', out], {
        stdio: 'pipe',
      });
    });
  });
});

test('preflight --json --allow-dirty returns valid structured readiness report', () => {
  const out = execFileSync(
    process.execPath,
    [releaseCli, 'preflight', '--allow-dirty', '--json'],
    { encoding: 'utf8' },
  );
  const report = JSON.parse(out);
  assert.equal(typeof report.ready, 'boolean');
  assert.equal(typeof report.tag, 'string');
  assert.ok(report.versions && report.versions.androidVersionName);
  assert.ok(report.tools && report.tools.git && report.tools.pnpm);
  assert.ok(Array.isArray(report.availableProfiles));
  assert.ok(Array.isArray(report.availableTargets));
});
