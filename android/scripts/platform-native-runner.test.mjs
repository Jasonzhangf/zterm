import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const ANDROID_ROOT = resolve(SCRIPT_DIR, '..');
const BUILD_SCRIPT = join(SCRIPT_DIR, 'build-dagpipe-native.sh');
const WINDOWS_RUNNER = join(SCRIPT_DIR, 'windows', 'zterm-daemon.ps1');
const cleanupRoots = [];

function makeBuildFixture() {
  const root = mkdtempSync(join(tmpdir(), 'zterm-dagpipe-native-build-'));
  cleanupRoots.push(root);
  mkdirSync(join(root, 'scripts'), { recursive: true });
  mkdirSync(join(root, 'native', 'dagpipe'), { recursive: true });
  mkdirSync(join(root, 'test-bin'), { recursive: true });
  writeFileSync(join(root, 'scripts', 'build-dagpipe-native.sh'), readFileSync(BUILD_SCRIPT));
  writeFileSync(
    join(root, 'scripts', 'ensure-dagpipe-sdk.sh'),
    '#!/usr/bin/env bash\nset -euo pipefail\n',
  );
  const cargo = join(root, 'test-bin', 'cargo');
  writeFileSync(
    cargo,
    [
      '#!/usr/bin/env bash',
      'set -euo pipefail',
      'case " $* " in',
      '  *" --release "*) output_dir="target/release" ;;',
      '  *) output_dir="target/debug" ;;',
      'esac',
      'mkdir -p "${output_dir}"',
      'if [[ -n "${FIXTURE_NATIVE_ARTIFACT:-}" ]]; then',
      '  printf "fixture-native\\n" > "${output_dir}/${FIXTURE_NATIVE_ARTIFACT}"',
      'fi',
      '',
    ].join('\n'),
    { mode: 0o755 },
  );
  return root;
}

function runBuildFixture(root, artifact) {
  return spawnSync('bash', [join(root, 'scripts', 'build-dagpipe-native.sh')], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      DAGPIPE_PROFILE: 'release',
      FIXTURE_NATIVE_ARTIFACT: artifact,
      PATH: `${join(root, 'test-bin')}:${process.env.PATH ?? ''}`,
    },
  });
}

afterEach(() => {
  while (cleanupRoots.length > 0) {
    rmSync(cleanupRoots.pop(), { recursive: true, force: true });
  }
});

test('build script copies the Windows DLL artifact into the Node addon slot', () => {
  const root = makeBuildFixture();
  const result = runBuildFixture(root, 'zterm_dagpipe.dll');

  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    readFileSync(join(root, 'native', 'dagpipe', 'index.node'), 'utf8'),
    'fixture-native\n',
  );
});

test('build script keeps the native copy failure visible when no artifact exists', () => {
  const root = makeBuildFixture();
  const result = runBuildFixture(root, '');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /libzterm_dagpipe\.so/);
  assert.equal(existsSync(join(root, 'native', 'dagpipe', 'index.node')), false);
});

const powershell = process.platform === 'win32'
  ? 'powershell.exe'
  : process.env.ZTERM_TEST_POWERSHELL;

test('Windows runner starts the executable selected by the installed payload manifest', { skip: !powershell }, () => {
  const root = mkdtempSync(join(tmpdir(), 'zterm-windows-runner-'));
  cleanupRoots.push(root);
  const payload = join(root, 'package with spaces');
  const home = join(root, 'fixture-home');
  const runtime = join(payload, 'runtime');
  const manifest = join(payload, 'zterm-package.json');
  const native = join(runtime, 'zterm-daemon.exe');
  const media = join(runtime, 'zterm-media-rs.exe');
  const dagpipe = join(runtime, 'dagpipe.node');
  mkdirSync(home, { recursive: true });
  mkdirSync(runtime, { recursive: true });
  if (process.platform === 'win32') {
    copyFileSync(process.execPath, native);
  } else {
    writeFileSync(native, '#!/bin/sh\nexec "$ZTERM_NODE_EXE" "$@"\n', { mode: 0o755 });
  }
  writeFileSync(media, 'fixture sidecar');
  writeFileSync(join(home, 'run'), 'console.log(process.env.ZTERM_MEDIA_RS_BIN); process.exit(17);');
  writeFileSync(manifest, '{"runtime":"rust"}');
  const launch = (packageRoot = payload) => spawnSync(powershell, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', WINDOWS_RUNNER, 'run',
  ], {
    encoding: 'utf8',
    timeout: 15_000,
    env: {
      ...process.env,
      ZTERM_PACKAGE_ROOT: packageRoot,
      ZTERM_NODE_EXE: process.execPath,
      ZTERM_WEZTERM_EXE: native,
      USERPROFILE: home,
    },
  });

  const missingRoot = launch(join(root, 'missing'));
  assert.equal(missingRoot.status, 1, missingRoot.error?.message ?? missingRoot.stderr);
  assert.match(missingRoot.stderr, /missing daemon package root/);

  const rust = launch();
  assert.equal(rust.status, 17, rust.error?.message ?? rust.stderr);
  assert.equal(rust.stdout.trim(), media);

  writeFileSync(manifest, '{}');
  const missingLegacyAddon = launch();
  assert.equal(missingLegacyAddon.status, 1, missingLegacyAddon.error?.message ?? missingLegacyAddon.stderr);
  assert.match(missingLegacyAddon.stderr, /missing daemon DAGPIPE native/);
  writeFileSync(dagpipe, 'fixture addon');
  writeFileSync(join(runtime, 'server.cjs'), 'console.log(process.env.ZTERM_DAGPIPE_NATIVE);');
  const legacy = launch();
  assert.equal(legacy.status, 0, legacy.error?.message ?? legacy.stderr);
  assert.equal(legacy.stdout.trim(), dagpipe);
});
