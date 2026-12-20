import { describe, expect, it, vi } from 'vitest';
import { uploadFileRevealChunks } from './mac-remote-window-stage-helpers';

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
