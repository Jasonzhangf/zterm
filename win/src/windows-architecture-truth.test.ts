import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_WINDOWS_REMOTE_ACCESS_POLICY,
  WINDOWS_REMOTE_ACCESS_CLIENT_CHIP,
} from './operators/workspace-target-chips';

const root = path.resolve(import.meta.dirname, '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');

describe('windows desktop shell architecture truth', () => {
  it('binds real Electron/preload/renderer entries and the shared renderer', () => {
    expect(read('electron/main.ts')).toContain('new BrowserWindow');
    expect(read('electron/main.ts')).toContain('preload.cjs');
    expect(read('electron/preload.cts')).toContain("exposeInMainWorld('ztermWindows'");
    expect(read('src/main.tsx')).toContain('<WindowsDesktopApp />');
    expect(read('src/WindowsDesktopApp.tsx')).toContain('MacTerminalView');
    expect(read('src/windows-terminal-session.ts')).toContain('applyBufferSyncToSessionBuffer');
    expect(read('src/windows-workspace.ts')).toContain('splitTreePane');
    expect(read('src/windows-terminal-registry.ts')).toContain('createWindowsTerminalRegistry');
    expect(read('electron/windows-file-system.ts')).toContain('registerWindowsFileSystemIpcHandlers');
    expect(read('src/WindowsFileBrowserPanel.tsx')).toContain('decideFileBrowserPreview');
  });

  it('does not import Mac IPC, local tmux, daemon, mirror, or renderer copies', () => {
    const source = [
      read('electron/main.ts'),
      read('electron/preload.cts'),
      read('electron/windows-file-system.ts'),
      read('src/WindowsDesktopApp.tsx'),
      read('src/WindowsFileBrowserPanel.tsx'),
      read('src/windows-terminal-session.ts'),
      read('src/windows-workspace.ts'),
      read('src/windows-terminal-registry.ts'),
    ].join('\n');
    expect(source).not.toContain('ztermMac');
    expect(source).not.toContain('local-tmux');
    expect(source).not.toContain('src/server');
    expect(source).not.toContain('terminal-mirror');
    expect(source).not.toContain('wezterm-backend');
  });

  it('locks packaged preload to a CommonJS artifact for Electron sandbox loading', () => {
    expect(read('electron/preload.cts')).toContain("from 'electron'");
    expect(read('electron/main.ts')).toContain("path.join(__dirname, 'preload.cjs')");
  });

  it('builds workspace gateway packages before the packaged main process', () => {
    const packageJson = JSON.parse(read('package.json'));
    expect(packageJson.scripts['build:main']).toContain('packages/runtime-contracts run build');
    expect(packageJson.scripts['build:main']).toContain('packages/desktop-gateway run build');
    expect(packageJson.scripts['build:main']).toContain('tsc -p tsconfig.node.json');
    expect(packageJson.scripts['build:main']).toContain(
      'esbuild electron/preload.cts --bundle --platform=node --format=cjs --target=node20 --external:electron --outfile=dist-electron/electron/preload.cjs',
    );
  });

  it('declares every packaged main-process runtime import as a production dependency', () => {
    const packageJson = JSON.parse(read('package.json'));
    const runtimeSources = [read('electron/main.ts'), read('electron/windows-file-system.ts')].join('\n');
    const specifiers = [...runtimeSources.matchAll(/(?:from|import)\s+'([^']+)'/g)].map((match) => match[1]!);
    const nodeBuiltins = new Set(['url', 'path', 'fs', 'fs/promises', 'crypto', 'os']);
    const runtimePackages = specifiers
      .filter((specifier) => !specifier.startsWith('.') && !specifier.startsWith('node:') && !nodeBuiltins.has(specifier))
      .filter((specifier) => specifier !== 'electron')
      .map((specifier) => (specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!));

    expect(runtimePackages).toContain('@zterm/desktop-gateway');
    for (const name of runtimePackages) {
      expect(Object.keys(packageJson.dependencies)).toContain(name);
      expect(Object.keys(packageJson.devDependencies)).not.toContain(name);
    }
  });

  it('locks Windows installer, icon, and generic update channel metadata', () => {
    const packageJson = JSON.parse(read('package.json'));
    expect(packageJson.build.win.icon).toBe('build/icon.ico');
    expect(JSON.stringify(packageJson.build.win.target)).toContain('nsis');
    expect(JSON.stringify(packageJson.build.win.target)).toContain('dir');
    expect(packageJson.build.nsis.oneClick).toBe(false);
    expect(packageJson.build.nsis.allowToChangeInstallationDirectory).toBe(true);
    expect(packageJson.build.publish[0].provider).toBe('generic');
    const verifyScript = read('scripts/verify-windows-package.mjs');
    expect(verifyScript).toContain('alpha.yml');
    expect(verifyScript).toContain('8 + headerPickleSize');
    expect(verifyScript).not.toContain('paddingBytes');
  });

  it('binds compile-time 4-slot WINDOWS_REMOTE_ACCESS_CLIENT_CHIP to win owners and Cold-Slot policy', () => {
    const inspected = WINDOWS_REMOTE_ACCESS_CLIENT_CHIP.inspect();
    expect(inspected.graph.id).toBe('windows.remote_access_client');
    expect(inspected.graph.entry).toBe('arc.request');
    expect(inspected.graph.exit).toBe('arc.windows_remote_access_result');

    for (const [operator, file, marker] of DEFAULT_WINDOWS_REMOTE_ACCESS_POLICY.ownerBindings) {
      expect(read(file), `${operator} -> ${marker}`).toContain(marker);
    }

    const readyWithFiles = WINDOWS_REMOTE_ACCESS_CLIENT_CHIP.run(
      DEFAULT_WINDOWS_REMOTE_ACCESS_POLICY,
      {
        profileSelected: true,
        transportConnected: true,
        fileBrowserRequested: true,
        cleanupRequested: false,
        activePaneCount: 40,
      },
    );
    expect(readyWithFiles.primaryOperator).toBe('windows.file_browser.project');
    expect(readyWithFiles.showFileBrowser).toBe(true);
    expect(readyWithFiles.clampedPaneCount).toBe(32);

    // Cold-Slot swap clamps active panes to 4 without modifying hot input
    const compactOut = WINDOWS_REMOTE_ACCESS_CLIENT_CHIP.run(
      { ...DEFAULT_WINDOWS_REMOTE_ACCESS_POLICY, maxActivePanes: 4 },
      {
        profileSelected: true,
        transportConnected: true,
        fileBrowserRequested: false,
        cleanupRequested: false,
        activePaneCount: 40,
      },
    );
    expect(compactOut.clampedPaneCount).toBe(4);
    expect(compactOut.primaryOperator).toBe('windows.shell.render_shared_terminal');
  });
});
