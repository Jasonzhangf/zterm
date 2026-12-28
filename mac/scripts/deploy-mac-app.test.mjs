import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const DEPLOY_APP_SCRIPT = path.resolve(import.meta.dirname, 'deploy-mac-app.sh');
const DEPLOY_DAEMON_SCRIPT = path.resolve(
  import.meta.dirname,
  '../../scripts/deploy-mac-daemon.sh',
);

function createFakeBundle(bundleDir, { includeSidecars = false } = {}) {
  const macOsDir = path.join(bundleDir, 'Contents', 'MacOS');
  const resourcesDir = path.join(bundleDir, 'Contents', 'Resources');
  fs.mkdirSync(macOsDir, { recursive: true });
  fs.mkdirSync(resourcesDir, { recursive: true });
  fs.writeFileSync(
    path.join(bundleDir, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key>
  <string>ZTerm</string>
  <key>CFBundleIdentifier</key>
  <string>com.zterm.mac.test</string>
  <key>CFBundleName</key>
  <string>ZTerm</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleVersion</key>
  <string>1</string>
</dict>
</plist>
`,
  );
  // Copy a tiny signed system executable so real codesign verification succeeds
  fs.copyFileSync('/bin/echo', path.join(macOsDir, 'ZTerm'));
  fs.chmodSync(path.join(macOsDir, 'ZTerm'), 0o755);
  fs.copyFileSync('/bin/echo', path.join(resourcesDir, 'zterm-hotkey-tap'));
  fs.chmodSync(path.join(resourcesDir, 'zterm-hotkey-tap'), 0o755);

  if (includeSidecars) {
    fs.copyFileSync('/bin/echo', path.join(macOsDir, 'zterm-daemon-lite'));
    fs.chmodSync(path.join(macOsDir, 'zterm-daemon-lite'), 0o755);
    fs.copyFileSync('/bin/echo', path.join(macOsDir, 'zterm-media-rs'));
    fs.chmodSync(path.join(macOsDir, 'zterm-media-rs'), 0o755);
  }
}

test('deploy scripts pass bash syntax check and forbid xattr -cr', () => {
  execFileSync('bash', ['-n', DEPLOY_APP_SCRIPT]);
  execFileSync('bash', ['-n', DEPLOY_DAEMON_SCRIPT]);

  const appSrc = fs.readFileSync(DEPLOY_APP_SCRIPT, 'utf8');
  const daemonSrc = fs.readFileSync(DEPLOY_DAEMON_SCRIPT, 'utf8');

  const stripComments = (src) =>
    src
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('#'))
      .join('\n');

  assert.doesNotMatch(stripComments(appSrc), /xattr\s+-cr/);
  assert.doesNotMatch(stripComments(daemonSrc), /xattr\s+-cr/);
  assert.match(appSrc, /--exclude='\/Contents\/MacOS\/zterm-daemon-lite'/);
  assert.match(appSrc, /--exclude='\/Contents\/MacOS\/zterm-media-rs'/);
  assert.match(daemonSrc, /ProgramArguments\.0/);
  assert.match(daemonSrc, /if \[\[ "\$\{APP_BASENAME\}" == "ZTerm Daemon\.app" \]\]/);
});

test('deploy-mac-app.sh preserves co-located sidecars and maintains non-adhoc signature', { skip: process.platform !== 'darwin' }, () => {
  const identityOut = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
    encoding: 'utf8',
  });
  const match = identityOut.match(/"((?:Apple Development: [^"]+|ZTerm Local Code Signing))"/);
  assert.ok(match, 'expected a persistent Keychain signing identity on macOS');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zterm-deploy-test-'));
  try {
    const srcApp = path.join(tmpRoot, 'src', 'ZTerm.app');
    const dstApp = path.join(tmpRoot, 'dst', 'ZTerm.app');
    createFakeBundle(srcApp, { includeSidecars: false });
    createFakeBundle(dstApp, { includeSidecars: true });

    const out = execFileSync('bash', [DEPLOY_APP_SCRIPT, srcApp], {
      env: {
        ...process.env,
        ZTERM_DEPLOY_TARGET_APP: dstApp,
        ZTERM_SKIP_LAUNCH: 'true',
        ZTERM_SKIP_DAEMON_RESTART: 'true',
      },
      encoding: 'utf8',
    });

    assert.match(out, /preserving sidecar:.*zterm-daemon-lite/);
    assert.match(out, /preserving sidecar:.*zterm-media-rs/);

    for (const rel of [
      'Contents/MacOS/ZTerm',
      'Contents/MacOS/zterm-daemon-lite',
      'Contents/MacOS/zterm-media-rs',
      'Contents/Resources/zterm-hotkey-tap',
    ]) {
      const full = path.join(dstApp, rel);
      assert.ok(fs.existsSync(full), `expected preserved executable: ${rel}`);
      const info = execFileSync('codesign', ['-dv', '--verbose=4', full], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).toString();
      assert.doesNotMatch(info, /Signature=adhoc/);
    }

    execFileSync('codesign', ['--verify', '--deep', '--strict', dstApp]);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('deploy-mac-app.sh refuses ZTERM_SKIP_DAEMON_RESTART=true for /Applications/ZTerm.app with active LaunchAgent', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'zterm-deploy-guard-'));
  try {
    const srcApp = path.join(tmpRoot, 'src', 'ZTerm.app');
    createFakeBundle(srcApp, { includeSidecars: false });
    const fakeHome = path.join(tmpRoot, 'home');
    const launchAgentsDir = path.join(fakeHome, 'Library', 'LaunchAgents');
    fs.mkdirSync(launchAgentsDir, { recursive: true });
    fs.writeFileSync(
      path.join(launchAgentsDir, 'com.zterm.android.zterm-daemon.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>ProgramArguments</key>
  <array>
    <string>/Applications/ZTerm.app/Contents/MacOS/zterm-daemon-lite</string>
    <string>run</string>
  </array>
</dict></plist>
`,
    );

    assert.throws(
      () =>
        execFileSync('bash', [DEPLOY_APP_SCRIPT, srcApp], {
          env: {
            ...process.env,
            HOME: fakeHome,
            ZTERM_DEPLOY_TARGET_APP: '/Applications/ZTerm.app',
            ZTERM_SKIP_DAEMON_RESTART: 'true',
            ZTERM_SKIP_LAUNCH: 'true',
          },
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        }),
      (err) => {
        assert.notEqual(err.status, 0);
        assert.match(String(err.stderr), /ZTERM_SKIP_DAEMON_RESTART=true is forbidden/);
        assert.match(String(err.stderr), /proc_pidpath_audittoken/);
        return true;
      },
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
