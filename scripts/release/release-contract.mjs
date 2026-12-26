#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  readFileSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';

export const RELEASE_MANIFEST_SCHEMA = 'zterm.release-manifest/v1';
export const RELEASE_MANIFEST_FILE = 'release-manifest.json';
export const SHA256_SUMS_FILE = 'SHA256SUMS.txt';
export const RELEASE_NOTES_FILE = 'release-notes.md';

export const RELEASE_PROFILES = Object.freeze({
  full: [
    'cli',
    'daemon-darwin-arm64',
    'daemon-linux-x64',
    'daemon-win32-x64',
    'android',
    'mac',
    'win',
    'harmony-web',
  ],
  'local-mac': [
    'cli',
    'daemon-darwin-arm64',
    'android',
    'mac',
    'harmony-web',
  ],
  'ci-common': ['cli', 'harmony-web'],
  'ci-linux': ['daemon-linux-x64'],
  'ci-darwin': ['daemon-darwin-arm64', 'android', 'mac'],
  'ci-win': ['daemon-win32-x64', 'win'],
});

export const RELEASE_TARGETS = Object.freeze([
  {
    id: 'cli',
    platform: 'cross-platform',
    description: '@jsonstudio/zterm-cli npm tarball',
    requiredInFull: true,
    profiles: ['full', 'local-mac', 'ci-common'],
    files: (v) => [
      {
        filename: `jsonstudio-zterm-cli-${v.cliVersion}.tgz`,
        role: 'cli-npm-tarball',
        required: true,
        archive: { type: 'tar.gz', requiredEntries: ['package/package.json'] },
      },
    ],
  },
  {
    id: 'daemon-darwin-arm64',
    platform: 'darwin-arm64',
    description: 'Rust zterm-daemon-lite + zterm-media-rs standalone macOS ARM64 archive',
    requiredInFull: true,
    profiles: ['full', 'local-mac', 'ci-darwin'],
    files: (v) => [
      {
        filename: `zterm-daemon-${v.daemonVersion}-darwin-arm64.tar.gz`,
        role: 'daemon-archive',
        required: true,
        archive: {
          type: 'tar.gz',
          requiredEntries: ['zterm-daemon-lite', 'zterm-media-rs', 'daemon-release-meta.json'],
        },
      },
    ],
  },
  {
    id: 'daemon-linux-x64',
    platform: 'linux-x64',
    description: 'Rust zterm-daemon-lite standalone Linux x64 archive',
    requiredInFull: true,
    profiles: ['full', 'ci-linux'],
    files: (v) => [
      {
        filename: `zterm-daemon-${v.daemonVersion}-linux-x64.tar.gz`,
        role: 'daemon-archive',
        required: true,
        archive: {
          type: 'tar.gz',
          requiredEntries: ['zterm-daemon-lite', 'daemon-release-meta.json'],
        },
      },
    ],
  },
  {
    id: 'daemon-win32-x64',
    platform: 'win32-x64',
    description: 'Rust zterm-daemon-lite + zterm-media-rs standalone Windows x64 zip',
    requiredInFull: true,
    profiles: ['full', 'ci-win'],
    files: (v) => [
      {
        filename: `zterm-daemon-${v.daemonVersion}-win32-x64.zip`,
        role: 'daemon-archive',
        required: true,
        archive: {
          type: 'zip',
          requiredEntries: ['zterm-daemon-lite.exe', 'zterm-media-rs.exe', 'daemon-release-meta.json'],
        },
      },
    ],
  },
  {
    id: 'android',
    platform: 'android',
    description: 'Android APK (arm64-v8a), OTA manifest, and optional rollback APK',
    requiredInFull: true,
    profiles: ['full', 'local-mac', 'ci-darwin'],
    files: (v) => [
      {
        filename: `zterm-${v.androidVersionName}.apk`,
        role: 'android-apk',
        required: true,
      },
      {
        filename: 'latest.json',
        role: 'android-ota-manifest',
        required: true,
      },
      {
        filename: `zterm-${v.androidVersionName}.1.apk`,
        role: 'android-rollback-apk',
        required: false,
      },
    ],
  },
  {
    id: 'mac',
    platform: 'darwin-arm64',
    description: 'Signed ZTerm.app macOS ARM64 archive and OTA manifest',
    requiredInFull: true,
    profiles: ['full', 'local-mac', 'ci-darwin'],
    files: (v) => [
      {
        filename: `zterm-mac-${v.macVersionName}-arm64.tar.gz`,
        role: 'mac-app-archive',
        required: true,
        archive: { type: 'tar.gz', requiredEntries: ['ZTerm.app/'] },
      },
      {
        filename: 'mac-latest.json',
        role: 'mac-ota-manifest',
        required: true,
      },
    ],
  },
  {
    id: 'win',
    platform: 'win32-x64',
    description: 'Windows NSIS x64 installer',
    requiredInFull: true,
    profiles: ['full', 'ci-win'],
    files: (v) => [
      {
        filename: `ZTerm-${v.winVersion}-x64.exe`,
        role: 'windows-installer',
        required: true,
      },
    ],
  },
  {
    id: 'harmony-web',
    platform: 'harmonyos',
    description: 'HarmonyOS Web-OTA bundle and manifest',
    requiredInFull: true,
    profiles: ['full', 'local-mac', 'ci-common'],
    files: (v) => [
      {
        filename: `zterm-harmony-web-${v.androidVersionName}.zip`,
        role: 'harmony-web-bundle',
        required: true,
        archive: { type: 'zip', requiredEntries: ['web-meta.json'] },
      },
      {
        filename: 'harmony-web-latest.json',
        role: 'harmony-web-ota-manifest',
        required: true,
      },
    ],
  },
  {
    id: 'harmony-hap',
    platform: 'harmonyos',
    description: 'Signed HarmonyOS HAP package (requires DevEco Studio)',
    requiredInFull: false,
    profiles: [],
    files: (v) => [
      {
        filename: `zterm-harmony-${v.androidVersionName}.hap`,
        role: 'harmony-hap',
        required: true,
      },
    ],
  },
]);

export const RELEASE_TARGET_MAP = new Map(RELEASE_TARGETS.map((t) => [t.id, t]));

export function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

function parseCargoPackageVersion(cargoTomlPath) {
  const content = readFileSync(cargoTomlPath, 'utf8');
  let inPackage = false;
  for (const rawLine of content.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (/^\[[^\]]+\]$/u.test(line)) {
      inPackage = line === '[package]';
      continue;
    }
    if (!inPackage) continue;
    const match = /^version\s*=\s*"([^"]+)"/u.exec(line);
    if (match) return match[1].trim();
  }
  throw new Error(`Could not find [package].version in ${cargoTomlPath}`);
}

function parseJson5Field(content, key) {
  const pattern = new RegExp(`"${key}"\\s*:\\s*(?:"([^"]+)"|(\\d+))`, 'u');
  const match = pattern.exec(content);
  if (!match) return null;
  return match[1] !== undefined ? match[1] : Number(match[2]);
}

export function readRepoVersions(repoRoot) {
  const root = resolve(repoRoot);
  const androidPkg = readJsonFile(join(root, 'android/package.json'));
  const androidBuildMeta = readJsonFile(join(root, 'android/.build-meta.json'));
  const cliPkg = readJsonFile(join(root, 'packages/cli/package.json'));
  const daemonVersion = parseCargoPackageVersion(join(root, 'packages/daemon-lite/Cargo.toml'));
  const macPkg = readJsonFile(join(root, 'mac/package.json'));
  const winPkg = readJsonFile(join(root, 'win/package.json'));
  const iosPkg = readJsonFile(join(root, 'ios/package.json'));
  const harmonyRaw = readFileSync(join(root, 'harmony/AppScope/app.json5'), 'utf8');

  const androidVersion = String(androidPkg.version);
  const androidBuildNumber = Number(androidBuildMeta.buildNumber);
  if (!Number.isSafeInteger(androidBuildNumber) || androidBuildNumber <= 0) {
    throw new Error(`Invalid android/.build-meta.json buildNumber: ${androidBuildMeta.buildNumber}`);
  }
  const androidVersionName = `${androidVersion}.${androidBuildNumber}`;

  const macVersion = String(macPkg.version);
  const macBuildNumber = Number(macPkg.ztermBuildNumber);
  if (!Number.isSafeInteger(macBuildNumber) || macBuildNumber <= 0) {
    throw new Error(`Invalid mac/package.json ztermBuildNumber: ${macPkg.ztermBuildNumber}`);
  }
  const macVersionName = `${macVersion}.${macBuildNumber}`;

  const harmonyVersionName = parseJson5Field(harmonyRaw, 'versionName');
  const harmonyVersionCode = parseJson5Field(harmonyRaw, 'versionCode');

  return {
    androidVersion,
    androidBuildNumber,
    androidVersionName,
    cliVersion: String(cliPkg.version),
    daemonVersion,
    macVersion,
    macBuildNumber,
    macVersionName,
    winVersion: String(winPkg.version),
    iosVersion: String(iosPkg.version),
    harmonyVersionName: harmonyVersionName !== null ? String(harmonyVersionName) : '',
    harmonyVersionCode: typeof harmonyVersionCode === 'number' ? harmonyVersionCode : null,
    defaultTag: `v${androidVersionName}`,
  };
}

export function resolveTargetIds({ profile = null, targets = null } = {}) {
  if (targets && targets.length > 0) {
    const normalized = [...new Set(targets.map((t) => String(t).trim()).filter(Boolean))];
    for (const id of normalized) {
      if (!RELEASE_TARGET_MAP.has(id)) {
        throw new Error(`Unknown release target: ${id}. Valid targets: ${RELEASE_TARGETS.map((t) => t.id).join(', ')}`);
      }
    }
    return normalized;
  }
  const key = profile || 'full';
  const ids = RELEASE_PROFILES[key];
  if (!ids) {
    throw new Error(`Unknown release profile: ${key}. Valid profiles: ${Object.keys(RELEASE_PROFILES).join(', ')}`);
  }
  return [...ids];
}

export function expectedAssetMap(versions, targetIds = RELEASE_TARGETS.map((t) => t.id)) {
  const map = new Map();
  for (const id of targetIds) {
    const spec = RELEASE_TARGET_MAP.get(id);
    if (!spec) continue;
    for (const file of spec.files(versions)) {
      map.set(file.filename, {
        ...file,
        target: id,
        platform: spec.platform,
      });
    }
  }
  return map;
}

export function formatSha256Sums(assets) {
  const sorted = [...assets].sort((a, b) => a.filename.localeCompare(b.filename));
  return sorted.map((asset) => `${asset.sha256}  ${asset.filename}`).join('\n') + (sorted.length > 0 ? '\n' : '');
}

export function parseSha256Sums(content) {
  const entries = new Map();
  for (const rawLine of String(content || '').split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([0-9a-f]{64})\s+\*?(.+)$/iu.exec(line);
    if (!match) {
      throw new Error(`Invalid SHA256SUMS line: ${line}`);
    }
    const sha = match[1].toLowerCase();
    const filename = match[2].trim();
    entries.set(filename, sha);
  }
  return entries;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function buildReleaseManifest({
  tag,
  commit,
  versions,
  stageDir,
  selectedTargets = null,
  generatedAt = new Date().toISOString(),
}) {
  const dir = resolve(stageDir);
  if (!existsSync(dir)) {
    throw new Error(`Stage directory does not exist: ${dir}`);
  }
  const allTargetIds = RELEASE_TARGETS.map((t) => t.id);
  const byFilename = expectedAssetMap(versions, allTargetIds);
  const metadataFiles = new Set([RELEASE_MANIFEST_FILE, SHA256_SUMS_FILE, RELEASE_NOTES_FILE]);

  const files = readdirSync(dir)
    .filter((name) => !metadataFiles.has(name) && !name.endsWith('.tmp'))
    .filter((name) => statSync(join(dir, name)).isFile())
    .sort((a, b) => a.localeCompare(b));

  const inferredTargets = new Set(selectedTargets || []);
  const assets = files.map((filename) => {
    const fullPath = join(dir, filename);
    const meta = byFilename.get(filename);
    const target = meta ? meta.target : 'custom';
    const role = meta ? meta.role : 'extra';
    const platform = meta ? meta.platform : 'unknown';
    if (meta) inferredTargets.add(meta.target);
    return {
      filename,
      target,
      platform,
      role,
      size: statSync(fullPath).size,
      sha256: sha256File(fullPath),
    };
  });

  return {
    schema: RELEASE_MANIFEST_SCHEMA,
    tag: tag || versions.defaultTag,
    commit: commit || 'unknown',
    generatedAt,
    versions,
    targets: [...inferredTargets].sort((a, b) => a.localeCompare(b)),
    assets,
  };
}

export function renderReleaseNotes({ manifest }) {
  const v = manifest.versions;
  const lines = [];
  lines.push(`# ZTerm ${manifest.tag}`);
  lines.push('');
  lines.push(`Source commit: \`${manifest.commit}\``);
  lines.push(`Generated at: \`${manifest.generatedAt}\``);
  lines.push('');
  lines.push('## Component Versions');
  lines.push('');
  lines.push('| Component | Version |');
  lines.push('| --- | --- |');
  lines.push(`| Android Client | \`${v.androidVersionName}\` (build \`${v.androidBuildNumber}\`) |`);
  lines.push(`| HarmonyOS Client | \`${v.harmonyVersionName || v.androidVersionName}\` |`);
  lines.push(`| macOS Desktop | \`${v.macVersionName}\` (build \`${v.macBuildNumber}\`) |`);
  lines.push(`| Windows Desktop | \`${v.winVersion}\` |`);
  lines.push(`| iOS Client | \`${v.iosVersion}\` |`);
  lines.push(`| Rust Daemon (` + '`zterm-daemon-lite`' + `) | \`${v.daemonVersion}\` |`);
  lines.push(`| CLI (` + '`@jsonstudio/zterm-cli`' + `) | \`${v.cliVersion}\` |`);
  lines.push('');
  lines.push('## Standard Release Artifacts');
  lines.push('');
  lines.push('| File | Target | Role | Size | SHA-256 |');
  lines.push('| --- | --- | --- | ---: | --- |');
  for (const asset of manifest.assets) {
    lines.push(
      `| \`${asset.filename}\` | \`${asset.target}\` | \`${asset.role}\` | ${formatBytes(asset.size)} | \`${asset.sha256}\` |`,
    );
  }
  lines.push('');
  lines.push('Metadata files included in every release: `release-manifest.json`, `SHA256SUMS.txt`.');
  lines.push('');
  lines.push('## Quick Install');
  lines.push('');
  lines.push('### CLI (`@jsonstudio/zterm-cli`)');
  lines.push('```bash');
  lines.push(`npm install -g @jsonstudio/zterm-cli@${v.cliVersion}`);
  lines.push('# Or install from the release tarball:');
  lines.push(`npm install -g ./jsonstudio-zterm-cli-${v.cliVersion}.tgz`);
  lines.push('```');
  lines.push('');
  lines.push('### Standalone Rust Daemon');
  lines.push('```bash');
  lines.push(`# macOS ARM64`);
  lines.push(`tar -xzf zterm-daemon-${v.daemonVersion}-darwin-arm64.tar.gz`);
  lines.push(`# Linux x64`);
  lines.push(`tar -xzf zterm-daemon-${v.daemonVersion}-linux-x64.tar.gz`);
  lines.push(`# Windows x64 (PowerShell)`);
  lines.push(`Expand-Archive -Path zterm-daemon-${v.daemonVersion}-win32-x64.zip -DestinationPath .\\zterm-daemon`);
  lines.push('```');
  lines.push('');
  lines.push('### Android & Verify Checksums');
  lines.push('```bash');
  lines.push('sha256sum -c SHA256SUMS.txt --ignore-missing');
  lines.push(`adb install -r zterm-${v.androidVersionName}.apk`);
  lines.push('```');
  lines.push('');
  return lines.join('\n');
}

function listArchiveEntries(filePath, archiveType) {
  if (archiveType === 'tar.gz') {
    const out = execFileSync('tar', ['-tzf', filePath], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return out.split(/\r?\n/u).map((e) => e.trim()).filter(Boolean);
  }
  if (archiveType === 'zip') {
    try {
      const out = execFileSync('unzip', ['-Z1', filePath], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      return out.split(/\r?\n/u).map((e) => e.trim()).filter(Boolean);
    } catch {
      try {
        const out = execFileSync(
          'python3',
          ['-c', 'import sys, zipfile; z=zipfile.ZipFile(sys.argv[1]); print("\\n".join(z.namelist()))', filePath],
          { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
        );
        return out.split(/\r?\n/u).map((e) => e.trim()).filter(Boolean);
      } catch {
        const escaped = filePath.replace(/'/g, "''");
        const out = execFileSync(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            `Add-Type -AssemblyName System.IO.Compression.FileSystem; [System.IO.Compression.ZipFile]::OpenRead('${escaped}').Entries.FullName`,
          ],
          { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
        );
        return out.split(/\r?\n/u).map((e) => e.trim()).filter(Boolean);
      }
    }
  }
  throw new Error(`Unsupported archive type: ${archiveType}`);
}

function entryMatches(entries, requiredEntry) {
  const normalizedReq = requiredEntry.replace(/^\.\//u, '');
  return entries.some((raw) => {
    const entry = raw.replace(/^\.\//u, '').replace(/\\/gu, '/');
    if (normalizedReq.endsWith('/')) {
      return entry === normalizedReq || entry.startsWith(normalizedReq) || entry.includes(`/${normalizedReq}`);
    }
    return entry === normalizedReq || entry.endsWith(`/${normalizedReq}`) || basename(entry) === normalizedReq;
  });
}

function verifyOtaManifests(stageDir, manifest, errors) {
  const assetByName = new Map(manifest.assets.map((a) => [a.filename, a]));
  const v = manifest.versions || {};

  // Android latest.json
  const androidManifestPath = join(stageDir, 'latest.json');
  if (existsSync(androidManifestPath)) {
    try {
      const m = readJsonFile(androidManifestPath);
      if (v.androidVersionName && m.versionName !== v.androidVersionName) {
        errors.push(`latest.json versionName (${m.versionName}) != expected (${v.androidVersionName})`);
      }
      const apkName = m.apkUrl ? basename(String(m.apkUrl)) : '';
      const apkAsset = assetByName.get(apkName);
      if (!apkAsset) {
        errors.push(`latest.json references missing APK asset: ${m.apkUrl}`);
      } else {
        if (m.sha256 && m.sha256.toLowerCase() !== apkAsset.sha256) {
          errors.push(`latest.json sha256 mismatch for ${apkName}: manifest=${m.sha256} actual=${apkAsset.sha256}`);
        }
        if (typeof m.size === 'number' && m.size !== apkAsset.size) {
          errors.push(`latest.json size mismatch for ${apkName}: manifest=${m.size} actual=${apkAsset.size}`);
        }
      }
    } catch (err) {
      errors.push(`Invalid latest.json: ${err.message}`);
    }
  }

  // Mac mac-latest.json
  const macManifestPath = join(stageDir, 'mac-latest.json');
  if (existsSync(macManifestPath)) {
    try {
      const m = readJsonFile(macManifestPath);
      if (v.macVersionName && m.versionName !== v.macVersionName) {
        errors.push(`mac-latest.json versionName (${m.versionName}) != expected (${v.macVersionName})`);
      }
      const pkgName = m.packageUrl ? basename(String(m.packageUrl)) : '';
      const pkgAsset = assetByName.get(pkgName);
      if (!pkgAsset) {
        errors.push(`mac-latest.json references missing package asset: ${m.packageUrl}`);
      } else if (m.sha256 && m.sha256.toLowerCase() !== pkgAsset.sha256) {
        errors.push(`mac-latest.json sha256 mismatch for ${pkgName}: manifest=${m.sha256} actual=${pkgAsset.sha256}`);
      }
    } catch (err) {
      errors.push(`Invalid mac-latest.json: ${err.message}`);
    }
  }

  // HarmonyOS harmony-web-latest.json
  const harmonyManifestPath = join(stageDir, 'harmony-web-latest.json');
  if (existsSync(harmonyManifestPath)) {
    try {
      const m = readJsonFile(harmonyManifestPath);
      const refUrl = m.zipUrl || m.packageUrl || '';
      const zipName = refUrl ? basename(String(refUrl)) : '';
      const zipAsset = assetByName.get(zipName);
      if (!zipAsset) {
        errors.push(`harmony-web-latest.json references missing zip asset: ${refUrl}`);
      } else {
        if (m.sha256 && m.sha256.toLowerCase() !== zipAsset.sha256) {
          errors.push(`harmony-web-latest.json sha256 mismatch for ${zipName}: manifest=${m.sha256} actual=${zipAsset.sha256}`);
        }
        if (typeof m.size === 'number' && m.size !== zipAsset.size) {
          errors.push(`harmony-web-latest.json size mismatch for ${zipName}: manifest=${m.size} actual=${zipAsset.size}`);
        }
      }
    } catch (err) {
      errors.push(`Invalid harmony-web-latest.json: ${err.message}`);
    }
  }
}

export function verifyStagedRelease(
  stageDir,
  {
    profile = 'partial',
    requireTargets = null,
    verifyArchives = true,
  } = {},
) {
  const dir = resolve(stageDir);
  const errors = [];
  const warnings = [];

  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return { ok: false, errors: [`Stage directory not found: ${dir}`], warnings, manifest: null };
  }

  const manifestPath = join(dir, RELEASE_MANIFEST_FILE);
  if (!existsSync(manifestPath)) {
    return { ok: false, errors: [`Missing ${RELEASE_MANIFEST_FILE} in ${dir}`], warnings, manifest: null };
  }

  let manifest;
  try {
    manifest = readJsonFile(manifestPath);
  } catch (err) {
    return { ok: false, errors: [`Invalid ${RELEASE_MANIFEST_FILE}: ${err.message}`], warnings, manifest: null };
  }

  if (manifest.schema !== RELEASE_MANIFEST_SCHEMA) {
    errors.push(`Unsupported manifest schema: ${manifest.schema} (expected ${RELEASE_MANIFEST_SCHEMA})`);
  }
  if (!manifest.tag || typeof manifest.tag !== 'string') {
    errors.push('Manifest missing tag');
  }
  if (!manifest.versions || typeof manifest.versions !== 'object') {
    errors.push('Manifest missing versions object');
  }
  if (!Array.isArray(manifest.assets)) {
    errors.push('Manifest missing assets array');
    return { ok: false, errors, warnings, manifest };
  }

  // Verify SHA256SUMS.txt matches manifest assets exactly
  const sumsPath = join(dir, SHA256_SUMS_FILE);
  if (!existsSync(sumsPath)) {
    errors.push(`Missing ${SHA256_SUMS_FILE} in ${dir}`);
  } else {
    try {
      const sums = parseSha256Sums(readFileSync(sumsPath, 'utf8'));
      const manifestNames = new Set(manifest.assets.map((a) => a.filename));
      for (const asset of manifest.assets) {
        const declared = sums.get(asset.filename);
        if (!declared) {
          errors.push(`${SHA256_SUMS_FILE} missing entry for ${asset.filename}`);
        } else if (declared !== String(asset.sha256).toLowerCase()) {
          errors.push(`${SHA256_SUMS_FILE} sha256 mismatch for ${asset.filename}`);
        }
      }
      for (const name of sums.keys()) {
        if (!manifestNames.has(name)) {
          errors.push(`${SHA256_SUMS_FILE} has unlisted entry: ${name}`);
        }
      }
    } catch (err) {
      errors.push(`Invalid ${SHA256_SUMS_FILE}: ${err.message}`);
    }
  }

  // Verify each listed asset exists, is non-empty, and matches size + sha256
  const assetByName = new Map();
  for (const asset of manifest.assets) {
    if (!asset.filename) {
      errors.push('Manifest asset entry missing filename');
      continue;
    }
    if (assetByName.has(asset.filename)) {
      errors.push(`Duplicate asset in manifest: ${asset.filename}`);
      continue;
    }
    assetByName.set(asset.filename, asset);
    const fullPath = join(dir, asset.filename);
    if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
      errors.push(`Missing staged asset file: ${asset.filename}`);
      continue;
    }
    const actualSize = statSync(fullPath).size;
    if (actualSize <= 0) {
      errors.push(`Staged asset file is empty: ${asset.filename}`);
    }
    if (actualSize !== asset.size) {
      errors.push(`Size mismatch for ${asset.filename}: manifest=${asset.size} actual=${actualSize}`);
    }
    const actualSha = sha256File(fullPath);
    if (actualSha !== String(asset.sha256).toLowerCase()) {
      errors.push(`SHA-256 mismatch for ${asset.filename}: manifest=${asset.sha256} actual=${actualSha}`);
    }
  }

  // Check required targets
  let requiredIds = [];
  if (requireTargets && requireTargets.length > 0) {
    requiredIds = resolveTargetIds({ targets: requireTargets });
  } else if (profile && profile !== 'partial') {
    requiredIds = resolveTargetIds({ profile });
  } else if (Array.isArray(manifest.targets)) {
    requiredIds = manifest.targets.filter((id) => RELEASE_TARGET_MAP.has(id));
  }

  const expectedByFile = manifest.versions
    ? expectedAssetMap(manifest.versions, RELEASE_TARGETS.map((t) => t.id))
    : new Map();

  for (const id of requiredIds) {
    const spec = RELEASE_TARGET_MAP.get(id);
    if (!spec) {
      errors.push(`Unknown required target: ${id}`);
      continue;
    }
    for (const fileSpec of spec.files(manifest.versions)) {
      if (fileSpec.required && !assetByName.has(fileSpec.filename)) {
        errors.push(`Missing required asset for target '${id}': ${fileSpec.filename}`);
      }
    }
  }

  // Verify OTA manifests
  verifyOtaManifests(dir, manifest, errors);

  // Verify archive internal entries
  if (verifyArchives) {
    for (const asset of manifest.assets) {
      const spec = expectedByFile.get(asset.filename);
      if (!spec || !spec.archive) continue;
      const fullPath = join(dir, asset.filename);
      if (!existsSync(fullPath)) continue;
      try {
        const entries = listArchiveEntries(fullPath, spec.archive.type);
        for (const reqEntry of spec.archive.requiredEntries) {
          if (!entryMatches(entries, reqEntry)) {
            errors.push(`Archive ${asset.filename} missing required entry: ${reqEntry}`);
          }
        }
      } catch (err) {
        errors.push(`Failed to inspect archive ${asset.filename}: ${err.message}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    manifest,
  };
}
