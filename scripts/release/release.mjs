#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RELEASE_MANIFEST_FILE,
  RELEASE_NOTES_FILE,
  RELEASE_PROFILES,
  RELEASE_TARGETS,
  SHA256_SUMS_FILE,
  buildReleaseManifest,
  formatSha256Sums,
  readJsonFile,
  readRepoVersions,
  renderReleaseNotes,
  resolveTargetIds,
  sha256File,
  verifyStagedRelease,
} from './release-contract.mjs';

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, '../..');

function placeAtomic(targetPath, writeTmp) {
  const dir = dirname(targetPath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = join(dir, `.${basename(targetPath)}.${process.pid}.tmp`);
  writeTmp(tmpPath);
  renameSync(tmpPath, targetPath);
}

const writeFileAtomic = (targetPath, content) =>
  placeAtomic(targetPath, (tmpPath) => writeFileSync(tmpPath, content));

const copyFileAtomic = (srcPath, destPath) =>
  placeAtomic(destPath, (tmpPath) => copyFileSync(srcPath, tmpPath));

function runCommand(command, args, opts = {}) {
  const result = spawnSync(command, args, {
    cwd: opts.cwd || repoRoot,
    env: { ...process.env, ...(opts.env || {}) },
    stdio: opts.stdio || 'inherit',
    encoding: 'utf8',
    shell: process.platform === 'win32' && command.toLowerCase() === 'pnpm',
  });
  if (result.error) {
    throw new Error(`Failed to execute ${command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = result.stderr ? `\n${result.stderr.trim()}` : '';
    throw new Error(`Command failed (${result.status}): ${command} ${args.join(' ')}${detail}`);
  }
  return result.stdout || '';
}

function probeCommand(command, args = ['--version']) {
  try {
    const result = spawnSync(command, args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: 'pipe',
      shell: process.platform === 'win32' && command.toLowerCase() === 'pnpm',
    });
    if (result.error || result.status !== 0) {
      return { available: false, output: (result.stderr || result.stdout || result.error?.message || '').trim() };
    }
    const firstLine = (result.stdout || result.stderr || '').trim().split(/\r?\n/u)[0] || 'ok';
    return { available: true, output: firstLine };
  } catch (err) {
    return { available: false, output: err.message };
  }
}

function resolveGitCommit() {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function resolveGitBranch() {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim();
  } catch {
    return 'unknown';
  }
}

function isGitClean() {
  try {
    const out = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' });
    return out.trim().length === 0;
  } catch {
    return false;
  }
}

function selectMacSignIdentity(explicitIdentity = '') {
  if (explicitIdentity && explicitIdentity.trim()) {
    return explicitIdentity.trim();
  }
  const envId = (process.env.ZTERM_MAC_SIGN_IDENTITY || '').trim();
  if (envId) {
    return envId;
  }
  const output = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const patterns = [
    /"(Developer ID Application: [^"]+)"/u,
    /"(Apple Development: [^"]+)"/u,
    /"(ZTerm Local Code Signing)"/u,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(output);
    if (match) return match[1];
  }
  return '';
}

function verifyMacCodesign(targetPath, { deep = false } = {}) {
  const verifyArgs = deep
    ? ['--verify', '--deep', '--strict', targetPath]
    : ['--verify', '--strict', targetPath];
  runCommand('codesign', verifyArgs, { stdio: 'pipe' });
  const result = spawnSync('codesign', ['-dv', '--verbose=4', targetPath], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const combined = `${result.stdout || ''}\n${result.stderr || ''}`;
  if (combined.includes('Signature=adhoc')) {
    throw new Error(`Ad-hoc signature is forbidden on ${targetPath}`);
  }
  if (!combined.includes('Authority=')) {
    throw new Error(`Missing Authority= in signature metadata for ${targetPath}`);
  }
}

function createZipArchive(sourceDir, outZipPath) {
  if (existsSync(outZipPath)) {
    rmSync(outZipPath, { force: true });
  }
  if (process.platform === 'win32') {
    const srcEscaped = sourceDir.replace(/'/g, "''");
    const dstEscaped = outZipPath.replace(/'/g, "''");
    runCommand('powershell', [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path '${srcEscaped}\\*' -DestinationPath '${dstEscaped}' -Force`,
    ]);
    return;
  }
  if (probeCommand('zip', ['-v']).available) {
    runCommand('zip', ['-rq', outZipPath, '.'], { cwd: sourceDir });
    return;
  }
  runCommand(
    'python3',
    [
      '-c',
      [
        'import os, sys, zipfile',
        'src, dst = sys.argv[1], sys.argv[2]',
        'with zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as z:',
        '  for root, _, files in os.walk(src):',
        '    for name in files:',
        '      full = os.path.join(root, name)',
        '      z.write(full, os.path.relpath(full, src))',
      ].join('\n'),
      sourceDir,
      outZipPath,
    ],
  );
}

function writeStageMetadata(stageDir, { tag, commit, versions, selectedTargets }) {
  const manifest = buildReleaseManifest({
    tag,
    commit,
    versions,
    stageDir,
    selectedTargets,
  });
  writeFileAtomic(join(stageDir, RELEASE_MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileAtomic(join(stageDir, SHA256_SUMS_FILE), formatSha256Sums(manifest.assets));
  writeFileAtomic(join(stageDir, RELEASE_NOTES_FILE), renderReleaseNotes({ manifest }));
  return manifest;
}

function parseFlags(args) {
  const opts = {
    multi: {},
    flags: {},
    bools: new Set(),
    positionals: [],
  };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) {
      opts.positionals.push(arg);
      continue;
    }
    const eqIdx = arg.indexOf('=');
    if (eqIdx > 0) {
      const key = arg.slice(2, eqIdx);
      const val = arg.slice(eqIdx + 1);
      opts.flags[key] = val;
      if (!opts.multi[key]) opts.multi[key] = [];
      opts.multi[key].push(val);
      continue;
    }
    const key = arg.slice(2);
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      opts.flags[key] = next;
      if (!opts.multi[key]) opts.multi[key] = [];
      opts.multi[key].push(next);
      i += 1;
    } else {
      opts.bools.add(key);
    }
  }
  return opts;
}

function cmdPreflight(args) {
  const opts = parseFlags(args);
  const versions = readRepoVersions(repoRoot);
  const tag = opts.flags.tag || versions.defaultTag;
  const allowDirty = opts.bools.has('allow-dirty');
  const jsonMode = opts.bools.has('json');

  const commit = resolveGitCommit();
  const branch = resolveGitBranch();
  const clean = isGitClean();
  const errors = [];
  const warnings = [];

  if (!clean && !allowDirty) {
    errors.push('Working tree has uncommitted changes (pass --allow-dirty to inspect anyway)');
  } else if (!clean) {
    warnings.push('Working tree has uncommitted changes');
  }

  const harmonyMatchesAndroid =
    !versions.harmonyVersionName || versions.harmonyVersionName === versions.androidVersionName;
  if (!harmonyMatchesAndroid) {
    errors.push(
      `Version drift: harmony/AppScope/app.json5 (${versions.harmonyVersionName}) != android (${versions.androidVersionName})`,
    );
  }

  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const nodeAbi = process.versions.modules;
  if (nodeMajor !== 22) {
    warnings.push(`Current Node is v${process.versions.node} (ABI ${nodeAbi}); CI baseline is Node 22 (ABI 127)`);
  }

  const tools = {
    git: probeCommand('git', ['--version']),
    node: { available: true, output: `v${process.versions.node} (ABI ${nodeAbi})` },
    pnpm: probeCommand('pnpm', ['--version']),
    cargo: probeCommand('cargo', ['--version']),
    gh: probeCommand('gh', ['--version']),
    tar: probeCommand('tar', ['--version']),
    zip: process.platform === 'win32'
      ? probeCommand('powershell', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'])
      : probeCommand('zip', ['-v']),
    unzip: probeCommand('unzip', ['-v']),
  };

  if (!tools.git.available) errors.push('Missing required tool: git');
  if (!tools.pnpm.available) errors.push('Missing required tool: pnpm');
  if (!tools.tar.available) errors.push('Missing required tool: tar');

  let ghAuthenticated = false;
  if (tools.gh.available) {
    const auth = probeCommand('gh', ['auth', 'status']);
    ghAuthenticated = auth.available;
    if (!ghAuthenticated) {
      warnings.push('gh CLI is not authenticated (required only for live publish / remote tag checks)');
    }
  } else {
    warnings.push('gh CLI not installed (required only for GitHub Release publish)');
  }

  let localTagExists = false;
  try {
    const localRef = execFileSync('git', ['tag', '-l', tag], { cwd: repoRoot, encoding: 'utf8' }).trim();
    localTagExists = localRef === tag;
  } catch {
    localTagExists = false;
  }
  if (localTagExists) {
    warnings.push(`Local git tag already exists: ${tag}`);
  }

  let remoteReleaseExists = false;
  if (ghAuthenticated) {
    remoteReleaseExists = probeCommand('gh', ['release', 'view', tag, '--json', 'tagName']).available;
    if (remoteReleaseExists) {
      warnings.push(`GitHub release already exists for tag: ${tag}`);
    }
  }

  let macSignIdentity = null;
  if (process.platform === 'darwin') {
    try {
      const id = selectMacSignIdentity(opts.flags['sign-identity'] || '');
      macSignIdentity = id || null;
      if (!macSignIdentity) {
        warnings.push('No Keychain signing identity found (required for mac target; ad-hoc signing is forbidden)');
      }
    } catch (err) {
      warnings.push(`Unable to query macOS Keychain signing identities: ${err.message}`);
    }
  }

  const report = {
    ready: errors.length === 0,
    tag,
    branch,
    commit,
    clean,
    versions,
    node: { version: process.versions.node, abi: nodeAbi },
    harmonyMatchesAndroid,
    localTagExists,
    remoteReleaseExists,
    ghAuthenticated,
    macSignIdentity,
    tools,
    errors,
    warnings,
    availableProfiles: Object.keys(RELEASE_PROFILES),
    availableTargets: RELEASE_TARGETS.map((t) => t.id),
  };

  if (jsonMode) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`ZTerm Release Preflight (${report.ready ? 'READY' : 'BLOCKED'})`);
    console.log(`- Tag: ${tag}`);
    console.log(`- Branch/Commit: ${branch} @ ${commit.slice(0, 9)} (clean=${clean})`);
    console.log(`- Versions: android=${versions.androidVersionName}, harmony=${versions.harmonyVersionName}, mac=${versions.macVersionName}, win=${versions.winVersion}, daemon=${versions.daemonVersion}, cli=${versions.cliVersion}, ios=${versions.iosVersion}`);
    console.log(`- Node: v${process.versions.node} (ABI ${nodeAbi})`);
    console.log(`- gh auth: ${ghAuthenticated} | remote release exists: ${remoteReleaseExists}`);
    if (process.platform === 'darwin') {
      console.log(`- macOS signing identity: ${macSignIdentity || 'MISSING'}`);
    }
    if (warnings.length > 0) {
      console.log('Warnings:');
      for (const w of warnings) console.log(`  - ${w}`);
    }
    if (errors.length > 0) {
      console.log('Errors:');
      for (const e of errors) console.log(`  - ${e}`);
    }
  }

  if (!report.ready) {
    process.exitCode = 1;
  }
}

function buildTarget(targetId, { stageDir, versions, commit, skipBuild, signIdentity }) {
  const workDir = mkdtempSync(join(tmpdir(), `zterm-release-${targetId}-`));
  try {
    if (targetId === 'cli') {
      if (!skipBuild) {
        runCommand('pnpm', ['--dir', 'packages/cli', 'run', 'pack:release']);
      }
      const expected = `jsonstudio-zterm-cli-${versions.cliVersion}.tgz`;
      const src = join(repoRoot, 'packages/cli/dist', expected);
      if (!existsSync(src)) {
        throw new Error(`Missing CLI tarball: ${src}`);
      }
      copyFileAtomic(src, join(stageDir, expected));
      return;
    }

    if (targetId === 'daemon-darwin-arm64' || targetId === 'daemon-linux-x64' || targetId === 'daemon-win32-x64') {
      const isWin = targetId === 'daemon-win32-x64';
      const isDarwin = targetId === 'daemon-darwin-arm64';
      const cargoTargetDir = process.env.CARGO_TARGET_DIR || join(repoRoot, 'rust/target');
      const daemonBinName = isWin ? 'zterm-daemon-lite.exe' : 'zterm-daemon-lite';
      const mediaBinName = isWin ? 'zterm-media-rs.exe' : 'zterm-media-rs';
      const includeMedia = isDarwin || isWin;

      if (!skipBuild) {
        runCommand('cargo', [
          'build',
          '--locked',
          '--release',
          '--manifest-path',
          'packages/daemon-lite/Cargo.toml',
        ], { env: { CARGO_TARGET_DIR: cargoTargetDir } });
        if (includeMedia) {
          runCommand('cargo', [
            'build',
            '--locked',
            '--release',
            '--manifest-path',
            'rust/Cargo.toml',
            '-p',
            'zterm-media-rs',
          ], { env: { CARGO_TARGET_DIR: cargoTargetDir } });
        }
      }

      const daemonSrc = join(cargoTargetDir, 'release', daemonBinName);
      if (!existsSync(daemonSrc)) {
        throw new Error(`Missing built daemon binary: ${daemonSrc}`);
      }
      const pkgDirName = `zterm-daemon-${versions.daemonVersion}-${targetId.replace('daemon-', '')}`;
      const pkgRoot = join(workDir, pkgDirName);
      const binDir = join(pkgRoot, 'bin');
      mkdirSync(binDir, { recursive: true });
      copyFileSync(daemonSrc, join(binDir, daemonBinName));
      if (!isWin) chmodSync(join(binDir, daemonBinName), 0o755);

      if (includeMedia) {
        const mediaSrc = join(cargoTargetDir, 'release', mediaBinName);
        if (!existsSync(mediaSrc)) {
          throw new Error(`Missing built media binary: ${mediaSrc}`);
        }
        copyFileSync(mediaSrc, join(binDir, mediaBinName));
        if (!isWin) chmodSync(join(binDir, mediaBinName), 0o755);
      }

      if (isDarwin) {
        const id = selectMacSignIdentity(signIdentity);
        if (!id) {
          throw new Error('Missing macOS Keychain signing identity for daemon-darwin-arm64 (ad-hoc signing is forbidden)');
        }
        for (const bin of [join(binDir, daemonBinName), join(binDir, mediaBinName)]) {
          runCommand('codesign', ['--force', '--sign', id, bin]);
          verifyMacCodesign(bin, { deep: false });
        }
      }

      const meta = {
        schema: 'zterm.daemon-release/v1',
        target: targetId.replace('daemon-', ''),
        version: versions.daemonVersion,
        commit,
        builtAt: new Date().toISOString(),
        binaries: includeMedia ? [daemonBinName, mediaBinName] : [daemonBinName],
      };
      writeFileSync(join(pkgRoot, 'daemon-release-meta.json'), `${JSON.stringify(meta, null, 2)}\n`);
      writeFileSync(
        join(pkgRoot, 'README.txt'),
        `ZTerm Rust Daemon (${meta.target}) v${meta.version}\nBinaries: bin/${meta.binaries.join(', bin/')}\nCommit: ${commit}\n`,
      );

      if (isWin) {
        const outZip = join(stageDir, `${pkgDirName}.zip`);
        createZipArchive(workDir, outZip);
      } else {
        const outTar = join(stageDir, `${pkgDirName}.tar.gz`);
        runCommand('tar', ['-C', workDir, '-czf', outTar, pkgDirName]);
      }
      return;
    }

    if (targetId === 'android') {
      if (!skipBuild) {
        runCommand(
          'bash',
          ['android/scripts/build-android-debug.sh', '--resume-build', String(versions.androidBuildNumber)],
          { env: { ZTERM_PUBLISH_RELAY: 'false' } },
        );
      }
      const releaseDist = join(repoRoot, 'android/release-dist');
      const apkName = `zterm-${versions.androidVersionName}.apk`;
      const rollbackApkName = `zterm-${versions.androidVersionName}.1.apk`;
      const manifestSrc = join(releaseDist, 'latest.json');
      const apkSrc = join(releaseDist, apkName);
      if (!existsSync(manifestSrc)) throw new Error(`Missing Android manifest: ${manifestSrc}`);
      if (!existsSync(apkSrc)) throw new Error(`Missing Android APK: ${apkSrc}`);
      copyFileAtomic(apkSrc, join(stageDir, apkName));
      copyFileAtomic(manifestSrc, join(stageDir, 'latest.json'));
      const rollbackSrc = join(releaseDist, rollbackApkName);
      if (existsSync(rollbackSrc)) {
        copyFileAtomic(rollbackSrc, join(stageDir, rollbackApkName));
      }
      return;
    }

    if (targetId === 'mac') {
      const appPath = join(repoRoot, 'mac/out/mac-arm64/ZTerm.app');
      if (!skipBuild) {
        runCommand('pnpm', ['--dir', 'mac', 'run', 'type-check']);
        runCommand('pnpm', ['--dir', 'mac', 'run', 'package']);
      }
      if (!existsSync(appPath)) {
        throw new Error(`Missing packaged macOS app bundle: ${appPath}`);
      }
      const id = selectMacSignIdentity(signIdentity);
      if (!id) {
        throw new Error(
          'Missing macOS Keychain signing identity (ZTERM_MAC_SIGN_IDENTITY / Developer ID Application / Apple Development / ZTerm Local Code Signing); ad-hoc signing is forbidden',
        );
      }
      const hotkeyTap = join(appPath, 'Contents/Resources/zterm-hotkey-tap');
      if (existsSync(hotkeyTap)) {
        runCommand('codesign', ['--force', '--sign', id, hotkeyTap]);
      }
      runCommand('codesign', ['--force', '--deep', '--sign', id, appPath]);
      verifyMacCodesign(appPath, { deep: true });
      if (existsSync(hotkeyTap)) {
        verifyMacCodesign(hotkeyTap, { deep: false });
      }
      const archiveName = `zterm-mac-${versions.macVersionName}-arm64.tar.gz`;
      const outTar = join(stageDir, archiveName);
      runCommand('tar', ['-C', join(repoRoot, 'mac/out/mac-arm64'), '-czf', outTar, 'ZTerm.app']);
      const versionCode = 1100000000 + versions.macBuildNumber * 10;
      const macManifest = {
        platform: 'darwin-arm64',
        versionName: versions.macVersionName,
        versionCode,
        packageUrl: archiveName,
        sha256: sha256File(outTar),
        publishedAt: new Date().toISOString(),
      };
      writeFileAtomic(join(stageDir, 'mac-latest.json'), `${JSON.stringify(macManifest, null, 2)}\n`);
      return;
    }

    if (targetId === 'win') {
      if (!skipBuild) {
        runCommand('pnpm', ['--dir', 'win', 'run', 'package:installer']);
      }
      const installerName = `ZTerm-${versions.winVersion}-x64.exe`;
      const installerSrc = join(repoRoot, 'win/out', installerName);
      if (!existsSync(installerSrc)) {
        throw new Error(`Missing Windows NSIS installer: ${installerSrc}`);
      }
      copyFileAtomic(installerSrc, join(stageDir, installerName));
      return;
    }

    if (targetId === 'harmony-web') {
      if (!skipBuild) {
        runCommand('node', ['harmony/scripts/publish-web-ota.mjs', '--build-only']);
      }
      const distDir = join(repoRoot, 'harmony/update-dist');
      const zipName = `zterm-harmony-web-${versions.androidVersionName}.zip`;
      const manifestSrc = join(distDir, 'harmony-web-latest.json');
      const zipSrc = join(distDir, zipName);
      if (!existsSync(manifestSrc)) throw new Error(`Missing Harmony Web-OTA manifest: ${manifestSrc}`);
      if (!existsSync(zipSrc)) throw new Error(`Missing Harmony Web-OTA bundle: ${zipSrc}`);
      copyFileAtomic(zipSrc, join(stageDir, zipName));
      copyFileAtomic(manifestSrc, join(stageDir, 'harmony-web-latest.json'));
      return;
    }

    if (targetId === 'harmony-hap') {
      if (!skipBuild) {
        runCommand('bash', ['harmony/scripts/build-hap.sh', 'release']);
      }
      const signedHap = join(repoRoot, 'harmony/entry/build/default/outputs/default/entry-default-signed.hap');
      if (!existsSync(signedHap)) {
        throw new Error(`Missing signed HarmonyOS HAP: ${signedHap}`);
      }
      copyFileAtomic(signedHap, join(stageDir, `zterm-harmony-${versions.androidVersionName}.hap`));
      return;
    }

    throw new Error(`Unhandled release target: ${targetId}`);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

function cmdBuild(args) {
  const opts = parseFlags(args);
  const outDir = resolve(opts.flags.out || join(repoRoot, 'dist-release/staged'));
  const versions = readRepoVersions(repoRoot);
  const tag = opts.flags.tag || versions.defaultTag;
  const targetsArg = opts.flags.targets ? opts.flags.targets.split(',') : null;
  const selectedTargets = resolveTargetIds({
    profile: opts.flags.profile || 'local-mac',
    targets: targetsArg,
  });
  const skipBuild = opts.bools.has('skip-build');
  const signIdentity = opts.flags['sign-identity'] || '';
  const commit = resolveGitCommit();

  mkdirSync(outDir, { recursive: true });
  console.log(`[release] Building targets: ${selectedTargets.join(', ')} -> ${outDir}`);
  for (const targetId of selectedTargets) {
    console.log(`[release] >>> target: ${targetId}`);
    buildTarget(targetId, { stageDir: outDir, versions, commit, skipBuild, signIdentity });
  }

  const manifest = writeStageMetadata(outDir, { tag, commit, versions, selectedTargets });
  console.log(`[release] Staged ${manifest.assets.length} asset(s) for ${manifest.tag}`);
  console.log(`[release] Manifest: ${join(outDir, RELEASE_MANIFEST_FILE)}`);
  console.log(`[release] Checksums: ${join(outDir, SHA256_SUMS_FILE)}`);
}

function cmdMerge(args) {
  const opts = parseFlags(args);
  const inputDirs = (opts.multi.in || []).map((p) => resolve(p));
  if (inputDirs.length === 0) {
    throw new Error('merge requires at least one --in <dir>');
  }
  const outDir = resolve(opts.flags.out || join(repoRoot, 'dist-release/merged'));
  const versions = readRepoVersions(repoRoot);
  const tag = opts.flags.tag || versions.defaultTag;
  const commit = opts.flags.commit || resolveGitCommit();

  mkdirSync(outDir, { recursive: true });
  const placed = new Map();
  const mergedTargets = new Set();

  for (const dir of inputDirs) {
    const manifestPath = join(dir, RELEASE_MANIFEST_FILE);
    if (!existsSync(manifestPath)) {
      throw new Error(`Input directory missing ${RELEASE_MANIFEST_FILE}: ${dir}`);
    }
    const subManifest = readJsonFile(manifestPath);
    for (const t of subManifest.targets || []) {
      mergedTargets.add(t);
    }
    for (const asset of subManifest.assets || []) {
      const src = join(dir, asset.filename);
      if (!existsSync(src)) {
        throw new Error(`Input asset missing: ${src}`);
      }
      const actualSha = sha256File(src);
      if (actualSha !== String(asset.sha256).toLowerCase()) {
        throw new Error(`Input asset sha256 mismatch for ${asset.filename} in ${dir}`);
      }
      if (placed.has(asset.filename)) {
        if (placed.get(asset.filename) !== actualSha) {
          throw new Error(`Conflicting asset '${asset.filename}' across merge inputs`);
        }
        continue;
      }
      copyFileAtomic(src, join(outDir, asset.filename));
      placed.set(asset.filename, actualSha);
    }
  }

  const manifest = writeStageMetadata(outDir, {
    tag,
    commit,
    versions,
    selectedTargets: [...mergedTargets],
  });
  console.log(`[release] Merged ${manifest.assets.length} asset(s) from ${inputDirs.length} input dir(s) -> ${outDir}`);
}

function cmdVerify(args) {
  const opts = parseFlags(args);
  const stageDir = resolve(opts.flags.dir || '');
  if (!opts.flags.dir) {
    throw new Error('verify requires --dir <staged-dir>');
  }
  const requireTargets = opts.flags['require-targets']
    ? opts.flags['require-targets'].split(',').map((t) => t.trim()).filter(Boolean)
    : null;
  const result = verifyStagedRelease(stageDir, {
    profile: opts.flags.profile || 'partial',
    requireTargets,
    verifyArchives: !opts.bools.has('no-archive-check'),
  });
  console.log(JSON.stringify({
    ok: result.ok,
    tag: result.manifest?.tag || null,
    targets: result.manifest?.targets || [],
    assetCount: result.manifest?.assets?.length || 0,
    errors: result.errors,
    warnings: result.warnings,
  }, null, 2));
  if (!result.ok) {
    process.exitCode = 1;
  }
}

function cmdPublish(args) {
  const opts = parseFlags(args);
  if (!opts.flags.dir) {
    throw new Error('publish requires --dir <staged-dir>');
  }
  const stageDir = resolve(opts.flags.dir);
  const verification = verifyStagedRelease(stageDir, {
    profile: opts.flags.profile || 'partial',
    verifyArchives: !opts.bools.has('no-archive-check'),
  });
  if (!verification.ok) {
    console.error('[release] Refusing to publish unverified staging directory:');
    for (const err of verification.errors) console.error(`  - ${err}`);
    process.exitCode = 1;
    return;
  }

  const manifest = verification.manifest;
  const tag = opts.flags.tag || manifest.tag;
  const targetRef = opts.flags.target || 'main';
  const dryRun = opts.bools.has('dry-run');
  const publishLive = opts.bools.has('publish-live');
  const isDraft = !publishLive || opts.bools.has('draft');
  const isPrerelease = opts.bools.has('prerelease');
  const notesPath = join(stageDir, RELEASE_NOTES_FILE);
  if (!existsSync(notesPath)) {
    writeFileAtomic(notesPath, renderReleaseNotes({ manifest }));
  }

  const uploadFiles = [
    ...manifest.assets.map((a) => join(stageDir, a.filename)),
    join(stageDir, RELEASE_MANIFEST_FILE),
    join(stageDir, SHA256_SUMS_FILE),
  ];

  const title = `ZTerm ${tag}`;
  const createArgs = ['release', 'create', tag, '--target', targetRef, '--title', title, '--notes-file', notesPath];
  if (isDraft) createArgs.push('--draft');
  if (isPrerelease) createArgs.push('--prerelease');

  if (dryRun) {
    console.log(JSON.stringify({
      dryRun: true,
      tag,
      target: targetRef,
      draft: isDraft,
      prerelease: isPrerelease,
      title,
      notesFile: notesPath,
      uploadCount: uploadFiles.length,
      uploadAssets: uploadFiles.map((f) => basename(f)),
      plannedCommands: [
        ['gh', ...createArgs],
        ['gh', 'release', 'upload', tag, '--clobber', ...uploadFiles.map((f) => basename(f))],
        ['gh', 'release', 'view', tag, '--json', 'tagName,url,isDraft,assets'],
      ],
    }, null, 2));
    return;
  }

  const exists = probeCommand('gh', ['release', 'view', tag, '--json', 'tagName']).available;
  if (!exists) {
    runCommand('gh', createArgs);
  } else {
    const editArgs = ['release', 'edit', tag, '--target', targetRef, '--title', title, '--notes-file', notesPath];
    if (isDraft) editArgs.push('--draft');
    if (isPrerelease) editArgs.push('--prerelease');
    runCommand('gh', editArgs);
  }
  runCommand('gh', ['release', 'upload', tag, ...uploadFiles, '--clobber']);
  const verifiedOut = runCommand('gh', ['release', 'view', tag, '--json', 'tagName,url,isDraft,assets'], {
    stdio: 'pipe',
  });
  console.log(verifiedOut.trim());
}

function usage() {
  console.log(`Usage: scripts/release.sh <command> [options]

Commands:
  preflight [--tag <tag>] [--allow-dirty] [--sign-identity <id>] [--json]
  build     --out <dir> [--tag <tag>] [--profile full|local-mac|ci-common|ci-linux|ci-darwin|ci-win]
            [--targets <csv>] [--skip-build] [--sign-identity <id>]
  merge     --in <dir> [--in <dir2> ...] --out <dir> [--tag <tag>] [--commit <sha>]
  verify    --dir <dir> [--profile partial|full|local-mac] [--require-targets <csv>] [--no-archive-check]
  publish   --dir <dir> [--tag <tag>] [--target main] [--draft] [--publish-live] [--prerelease] [--dry-run]
`);
}

function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (!command || command === '-h' || command === '--help') {
    usage();
    return;
  }
  if (command === 'preflight') return cmdPreflight(rest);
  if (command === 'build') return cmdBuild(rest);
  if (command === 'merge') return cmdMerge(rest);
  if (command === 'verify') return cmdVerify(rest);
  if (command === 'publish') return cmdPublish(rest);
  throw new Error(`Unknown command: ${command}`);
}

try {
  main();
} catch (err) {
  console.error(`[release] ERROR: ${err.message}`);
  process.exitCode = 1;
}
