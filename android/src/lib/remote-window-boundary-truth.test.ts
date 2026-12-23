import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const read = (path: string) => readFileSync(join(root, path), 'utf8');

function sourceFiles(path: string): string[] {
  const absolute = join(root, path);
  return readdirSync(absolute).flatMap((entry) => {
    const target = join(absolute, entry);
    if (statSync(target).isDirectory()) {
      return sourceFiles(relative(root, target));
    }
    return /\.(?:ts|tsx)$/.test(entry) && !entry.endsWith('.test.ts') && !entry.endsWith('.test.tsx')
      ? [relative(root, target)]
      : [];
  });
}

describe('remote window architecture boundary truth', () => {
  it('keeps no client layout builder and routes media through rust-media-bridge', () => {
    const files = sourceFiles('src');
    const builders = files.filter((path) => read(path).includes('function buildRemoteWindowCanvasLayoutV1'));
    expect(builders).toEqual([]);
  });

  it('locks daemon remote-window forwarding to Rust daemon media_bridge and catalog runtime', () => {
    const bridge = read('../packages/daemon-lite/src/operators/media_bridge.rs');
    expect(bridge).toContain('zterm-media-rs');
    const catalog = read('../packages/daemon-lite/src/operators/remote_window_catalog.rs');
    expect(catalog).toContain('/api/targets');
  });

  it('forbids SDP rewrite in daemon media bridge', () => {
    const bridge = read('../packages/daemon-lite/src/operators/media_bridge.rs');
    expect(bridge).not.toMatch(/offer\.sdp\.(?:replace|split)|rewrite.*sdp|fallbackOffer/i);
  });

  it('keeps active runtime free of design-only raw/encode resources', () => {
    const activeSource = sourceFiles('src').map((path) => read(path)).join('\n');
    expect(activeSource).not.toContain('resource.remote_window_canvas_raw');
    expect(activeSource).not.toContain('resource.remote_window_canvas_encode');
  });

  it('keeps modular stream adapter as the single client stream boundary', () => {
    const adapter = read('src/LiveStreamRuntimeAdapter.tsx');
    expect(adapter).toContain('requestRemoteWindowStreamStart');
    expect(adapter).toContain('updateRemoteWindowStreamQuality');
    expect(adapter).toContain('stopRemoteWindowStream');
    expect(adapter).toContain('renderStage');
    expect(adapter).not.toContain('console.log');
    const views = read('src/modules/stream/MockStreamViews.tsx');
    expect(views).not.toContain('console.log');
  });
});
