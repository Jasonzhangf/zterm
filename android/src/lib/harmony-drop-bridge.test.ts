// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  decideSuperHubDropRoute,
  dropItemToUploadFile,
  fetchHarmonyDropFile,
  harmonyDropSignalChannel,
  hasActiveRemoteWindowDropTarget,
  installHarmonyDropBridge,
  openFileHubSignalChannel,
  registerActiveRemoteWindowDropTarget,
  remoteWindowDirectDropChannel,
  resolveHarmonyDropItems,
  resolveHtml5DroppedFiles,
} from './harmony-drop-bridge';

describe('harmony-drop-bridge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('installs global ZTermHarmonyDrop handler, drains pending payload, and validates items', () => {
    const received: unknown[] = [];
    const unsub = harmonyDropSignalChannel.subscribe((items) => received.push(items));
    const consumePending = vi.fn(() =>
      JSON.stringify([
        { kind: 'text', text: 'queued-from-superhub' },
        { kind: 'broken' },
      ]),
    );
    (window as Window & { ZTermHarmonyDropBridge?: { consumePending?: () => string } }).ZTermHarmonyDropBridge = {
      consumePending,
    };

    installHarmonyDropBridge();
    expect(consumePending).toHaveBeenCalledTimes(1);
    expect(received).toEqual([[{ kind: 'text', text: 'queued-from-superhub' }]]);

    (window as Window & { ZTermHarmonyDrop?: { onDrop: (raw: string) => void } }).ZTermHarmonyDrop?.onDrop(
      JSON.stringify([
        { kind: 'image', id: 'drop-1', url: 'http://zterm.localhost/__harmony_drop/drop-1', name: 'shot.png', mimeType: 'image/png', size: 12 },
      ]),
    );
    expect(received).toEqual([
      [{ kind: 'text', text: 'queued-from-superhub' }],
      [{ kind: 'image', id: 'drop-1', url: 'http://zterm.localhost/__harmony_drop/drop-1', name: 'shot.png', mimeType: 'image/png', size: 12 }],
    ]);
    unsub();
  });

  it('fetches dropped resource blob as File and releases native memory buffer in finally', async () => {
    const release = vi.fn();
    (window as Window & { ZTermHarmonyDropBridge?: { release?: (id: string) => void } }).ZTermHarmonyDropBridge = {
      release,
    };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      blob: async () => new Blob(['abc'], { type: 'text/plain' }),
    }));
    vi.stubGlobal('fetch', fetchMock);

    const file = await fetchHarmonyDropFile({
      kind: 'file',
      id: 'drop-2',
      url: 'http://zterm.localhost/__harmony_drop/drop-2',
      name: 'notes.txt',
      mimeType: 'text/plain',
      size: 3,
    });
    expect(fetchMock).toHaveBeenCalledWith('http://zterm.localhost/__harmony_drop/drop-2');
    expect(file.name).toBe('notes.txt');
    expect(file.type).toBe('text/plain');
    expect(file.size).toBe(3);
    expect(release).toHaveBeenCalledWith('drop-2');
  });

  it('routes SuperHub drop choices table-driven and tracks active remote window drop targets', async () => {
    expect(decideSuperHubDropRoute(true, 'open-remote')).toBe('upload-and-open-remote');
    expect(decideSuperHubDropRoute(true, 'paste-path-remote')).toBe('upload-and-paste-path');
    expect(decideSuperHubDropRoute(true, 'send-hub')).toBe('open-hub-target-picker');
    expect(decideSuperHubDropRoute(false, 'open-remote')).toBe('open-hub-target-picker');
    expect(decideSuperHubDropRoute(false, 'paste-path-remote')).toBe('open-hub-target-picker');
    expect(decideSuperHubDropRoute(false, 'send-hub')).toBe('open-hub-target-picker');
    expect(decideSuperHubDropRoute(true, 'direct-remote')).toBe('dispatch-remote-paste');
    expect(decideSuperHubDropRoute(false, 'direct-remote')).toBe('stage-file-hub');
    expect(decideSuperHubDropRoute(true, 'file-hub')).toBe('stage-file-hub');
    expect(decideSuperHubDropRoute(false, 'file-hub')).toBe('stage-file-hub');
    expect(decideSuperHubDropRoute(true, 'cancel')).toBe('cancel');

    const dtFile = new File(['data'], 'report.pdf', { type: 'application/pdf' });
    const dtImg = new File(['img'], 'shot.png', { type: 'image/png' });
    const html5Items = resolveHtml5DroppedFiles({ files: [dtFile, dtImg] } as unknown as DataTransfer);
    expect(html5Items.map((it) => it.kind)).toEqual(['file', 'image']);
    expect(html5Items.map((it) => it.label)).toEqual(['report.pdf', 'shot.png']);

    expect(hasActiveRemoteWindowDropTarget()).toBe(false);
    const unregister = registerActiveRemoteWindowDropTarget();
    expect(hasActiveRemoteWindowDropTarget()).toBe(true);
    unregister();
    unregister();
    expect(hasActiveRemoteWindowDropTarget()).toBe(false);

    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      blob: async () => new Blob(['img'], { type: 'image/png' }),
    })));
    const resolved = await resolveHarmonyDropItems([
      { kind: 'text', text: 'hello world' },
      { kind: 'image', id: 'img-1', url: 'http://zterm.localhost/__harmony_drop/img-1', name: 'pic.png', mimeType: 'image/png', size: 3 },
    ]);
    expect(resolved).toHaveLength(2);
    const textUpload = dropItemToUploadFile(resolved[0]);
    expect(textUpload.name).toMatch(/^clip-\d+\.txt$/);
    expect(textUpload.size).toBe(11);
    expect(dropItemToUploadFile(resolved[1]).name).toBe('pic.png');

    const directSpy = vi.fn();
    const hubSpy = vi.fn();
    const unsubDirect = remoteWindowDirectDropChannel.subscribe(directSpy);
    const unsubHub = openFileHubSignalChannel.subscribe(hubSpy);
    remoteWindowDirectDropChannel.publish(resolved);
    openFileHubSignalChannel.publish({ stagedItems: resolved });
    expect(directSpy).toHaveBeenCalledWith(resolved);
    expect(hubSpy).toHaveBeenCalledWith({ stagedItems: resolved });
    unsubDirect();
    unsubHub();
  });
});
