import { describe, expect, it, vi } from 'vitest';
import { uploadFileRevealChunks, uploadFileToRemoteDownloads } from './mac-remote-window-stage-helpers';

describe('uploadFileRevealChunks', () => {
  it('streams raw octet-stream over HTTP POST with bearer token without emitting WS chunks', async () => {
    const sent: unknown[] = [];
    const fetchMock = vi.fn().mockResolvedValue(new Response('', { status: 200 }));
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'demo.bin', { type: 'application/octet-stream' });

    const name = await uploadFileRevealChunks(
      (msg) => {
        sent.push(msg);
        return true;
      },
      file,
      {
        httpBaseUrl: 'http://192.168.0.50:3333',
        httpToken: 'secret-token',
        fetch: fetchMock as unknown as typeof fetch,
      },
    );

    expect(name).toBe('demo.bin');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [urlStr, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const url = new URL(urlStr);
    expect(url.origin).toBe('http://192.168.0.50:3333');
    expect(url.pathname).toBe('/api/v1/remote-transfer');
    expect(url.searchParams.get('mode')).toBe('upload-file');
    expect(url.searchParams.get('name')).toBe('demo.bin');
    expect(url.searchParams.get('totalBytes')).toBe('4');
    expect(url.searchParams.get('revealInFileManager')).toBe('1');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(file);
    expect(init.headers).toEqual({
      'Content-Type': 'application/octet-stream',
      Authorization: 'Bearer secret-token',
    });
    expect(sent).toEqual([]);
  });

  it('falls back to WS file-upload-chunk when HTTP endpoint is absent', async () => {
    const sent: Array<{ type?: string }> = [];
    const file = new File([new TextEncoder().encode('hello')], 'note.txt', { type: 'text/plain' });

    const name = await uploadFileRevealChunks(
      (msg) => {
        sent.push(msg as { type?: string });
        return true;
      },
      file,
    );

    expect(name).toBe('note.txt');
    expect(sent.map((m) => m.type)).toEqual(['file-upload-start', 'file-upload-chunk', 'file-upload-end']);
  });

  it('falls back to WS file-upload-chunk when HTTP POST returns non-ok status', async () => {
    const sent: Array<{ type?: string }> = [];
    const fetchMock = vi.fn().mockResolvedValue(new Response('err', { status: 502 }));
    const file = new File([new TextEncoder().encode('world')], 'retry.txt', { type: 'text/plain' });

    const name = await uploadFileRevealChunks(
      (msg) => {
        sent.push(msg as { type?: string });
        return true;
      },
      file,
      {
        httpBaseUrl: 'http://[::1]:3333',
        fetch: fetchMock as unknown as typeof fetch,
      },
    );

    expect(name).toBe('retry.txt');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sent.map((m) => m.type)).toEqual(['file-upload-start', 'file-upload-chunk', 'file-upload-end']);
  });
});

describe('uploadFileToRemoteDownloads', () => {
  it('posts with revealInFileManager=false and extracts filePath from JSON response', async () => {
    const sent: unknown[] = [];
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, filePath: '/Users/remote/Downloads/report.pdf' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const file = new File([new Uint8Array([10, 20, 30])], 'report.pdf', { type: 'application/pdf' });

    const result = await uploadFileToRemoteDownloads(
      (msg) => {
        sent.push(msg);
        return true;
      },
      file,
      {
        httpBaseUrl: 'http://192.168.0.50:3333',
        httpToken: 'tok-123',
        fetch: fetchMock as unknown as typeof fetch,
      },
    );

    expect(result).toEqual({
      fileName: 'report.pdf',
      remotePath: '/Users/remote/Downloads/report.pdf',
    });
    const [urlStr] = fetchMock.mock.calls[0] as [string, RequestInit];
    const url = new URL(urlStr);
    expect(url.pathname).toBe('/api/v1/remote-transfer');
    expect(url.searchParams.get('revealInFileManager')).toBeNull();
    expect(url.searchParams.get('targetDir')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('recognizes path, savedPath, and remotePath keys and falls back to ~/Downloads/<fileName>', async () => {
    const file = new File([new Uint8Array([1])], 'bundle.tar.gz', { type: 'application/gzip' });
    const sendNoop = () => true;

    for (const [body, expectedPath] of [
      [{ path: '/tmp/a/bundle.tar.gz' }, '/tmp/a/bundle.tar.gz'],
      [{ savedPath: '/tmp/b/bundle.tar.gz' }, '/tmp/b/bundle.tar.gz'],
      [{ remotePath: '/tmp/c/bundle.tar.gz' }, '/tmp/c/bundle.tar.gz'],
      [{ ok: true }, '~/Downloads/bundle.tar.gz'],
    ] as const) {
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify(body), { status: 200 }),
      );
      const res = await uploadFileToRemoteDownloads(sendNoop, file, {
        httpBaseUrl: 'http://127.0.0.1:3333',
        fetch: fetchMock as unknown as typeof fetch,
      });
      expect(res.remotePath).toBe(expectedPath);
    }
  });

  it('falls back to WS chunked upload with revealInFileManager=false when HTTP fails', async () => {
    const sent: Array<{ type?: string; payload?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
    const file = new File([new TextEncoder().encode('abc')], 'clip.txt', { type: 'text/plain' });

    const result = await uploadFileToRemoteDownloads(
      (msg) => {
        sent.push(msg as { type?: string; payload?: Record<string, unknown> });
        return true;
      },
      file,
      {
        httpBaseUrl: 'http://192.168.0.50:3333',
        fetch: fetchMock as unknown as typeof fetch,
      },
    );

    expect(result).toEqual({
      fileName: 'clip.txt',
      remotePath: '~/Downloads/clip.txt',
    });
    expect(sent.map((m) => m.type)).toEqual(['file-upload-start', 'file-upload-chunk', 'file-upload-end']);
    expect(sent[0]?.payload?.revealInFileManager).toBe(false);
    expect(sent[0]?.payload?.targetDir).toBe('');
  });

  it('passes avoidOverwrite on both HTTP query param and WS start payload', async () => {
    const sent: Array<{ type?: string; payload?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true, remotePath: '/home/u/Downloads/zterm-inbox/doc (2).pdf' }), {
        status: 200,
      }),
    );
    const file = new File([new Uint8Array([1, 2])], 'doc.pdf', { type: 'application/pdf' });

    const httpRes = await uploadFileToRemoteDownloads(
      (msg) => { sent.push(msg as { type?: string; payload?: Record<string, unknown> }); return true; },
      file,
      {
        httpBaseUrl: 'http://192.168.0.50:3333',
        targetDir: '~/Downloads/zterm-inbox',
        avoidOverwrite: true,
        fetch: fetchMock as unknown as typeof fetch,
      },
    );
    expect(httpRes.remotePath).toBe('/home/u/Downloads/zterm-inbox/doc (2).pdf');
    const url = new URL((fetchMock.mock.calls[0] as [string])[0]);
    expect(url.searchParams.get('targetDir')).toBe('~/Downloads/zterm-inbox');
    expect(url.searchParams.get('avoidOverwrite')).toBe('1');

    const wsRes = await uploadFileToRemoteDownloads(
      (msg) => { sent.push(msg as { type?: string; payload?: Record<string, unknown> }); return true; },
      file,
      { targetDir: '~/Downloads/zterm-inbox', avoidOverwrite: true },
    );
    expect(wsRes.remotePath).toBe('~/Downloads/zterm-inbox/doc.pdf');
    expect(sent[0]?.payload?.avoidOverwrite).toBe(true);
    expect(sent[0]?.payload?.targetDir).toBe('~/Downloads/zterm-inbox');
  });

  it('awaits file-upload-complete renamed remote path on WS fallback when listener is provided', async () => {
    const listeners = new Set<(msg: unknown) => void>();
    const file = new File([new Uint8Array([9, 8])], 'dup.pdf', { type: 'application/pdf' });

    const res = await uploadFileToRemoteDownloads(
      (msg) => {
        const frame = msg as { type?: string; payload?: Record<string, unknown> };
        if (frame.type === 'file-upload-end') {
          queueMicrotask(() => {
            listeners.forEach((cb) => cb({
              type: 'file-upload-complete',
              payload: {
                requestId: frame.payload?.requestId,
                filePath: '/home/u/Downloads/zterm-inbox/dup (2).pdf',
              },
            }));
          });
        }
        return true;
      },
      file,
      {
        targetDir: '~/Downloads/zterm-inbox',
        avoidOverwrite: true,
        onFileTransferMessage: (cb) => {
          listeners.add(cb);
          return () => listeners.delete(cb);
        },
      },
    );
    expect(res.remotePath).toBe('/home/u/Downloads/zterm-inbox/dup (2).pdf');
  });
});
