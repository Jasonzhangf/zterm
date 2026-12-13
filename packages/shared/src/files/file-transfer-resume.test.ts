import { expect, it } from 'vitest';
import { createFileDownloadRuntime, createFileUploadRuntime, foldFileTransferRowMemory, projectTransferRowView } from './file-transfer-resume';

const item = { id: 'one', fileName: 'empty', remotePath: '/empty', localDir: '/', totalBytes: 0 };

it('resumes only acknowledged chunks and stops an obsolete pump on pause or failure', () => {
  const states: string[] = [];
  const runtime = createFileUploadRuntime(row => states.push(row.status));
  const row = { ...item, direction: 'upload' as const, status: 'transferring' as const,
    totalChunks: 2, totalBytes: 16385, completedChunks: 0 };
  const first = runtime.begin(row, ['first', 'last'])!;
  runtime.progress({ requestId: first.requestId, chunkIndex: 1, totalChunks: 2 });
  runtime.pause(row.id);
  expect(first.current()).toBe(false);
  const resumed = runtime.begin(row)!;
  expect(resumed.start).toBe(1);
  expect(first.current()).toBe(false);
  runtime.pause(row.id);
  runtime.fail({ requestId: resumed.requestId, error: 'disconnected' });
  expect(states.at(-1)).toBe('error');
  const retry = runtime.begin(row)!;
  expect(retry.requestId).not.toBe(first.requestId);
  expect(retry.start).toBe(0);
  runtime.dispose();
  expect(retry.current()).toBe(false);
});

it('rejects old wire messages after reopening the same row', () => {
  const downloads = createFileDownloadRuntime();
  const old = downloads.start(item);
  downloads.dispose();
  const current = downloads.start(item);
  expect(downloads.receive({ ...old, chunkIndex: 0, totalChunks: 1, dataBase64: '' })).toBeNull();
  expect(downloads.complete(old)).toBeNull();
  expect(downloads.fail(old.requestId, 'late')).toBeNull();
  expect(downloads.complete(current)).toMatchObject({ id: item.id });
});

it('projects a committed row without inventing progress or replaying a local save', () => {
  const upload = { id: 'sent', direction: 'upload', totalBytes: 100, status: 'done' } as const;
  expect(foldFileTransferRowMemory(upload)).toMatchObject({
    state: 'DONE', bytesTransferred: 100, lastTransitionReason: null,
  });
  expect(projectTransferRowView(upload)).toMatchObject({ tone: 'success', canCancel: false });
  const saving = { ...upload, direction: 'download', status: 'saving', bytesTransferred: 99 } as const;
  expect(foldFileTransferRowMemory(saving)).toMatchObject({
    state: 'SAVING', bytesTransferred: 99, lastTransitionReason: null,
  });
});

it('does not let an old save settle or fail a replacement download with the same id', () => {
  const downloads = createFileDownloadRuntime();
  function beginSave() {
    const request = downloads.start(item);
    const save = downloads.complete(request);
    if (!save || 'error' in save) throw new Error('empty download should enter saving');
    return save;
  }
  const old = beginSave();
  downloads.dispose();
  const current = beginSave();
  expect(old.isSaving()).toBe(false);
  expect(old.saved()).toBe(false);
  expect(old.fail('late write error')).toBeNull();
  expect(current.isSaving()).toBe(true);
  expect(current.saved()).toBe(true);
  expect(current.saved()).toBe(false);
});

it('keeps the failed attempt available for retry after a late success callback', async () => {
  const downloads = createFileDownloadRuntime();
  const request = downloads.start(item);
  const save = downloads.complete(request);
  if (!save || 'error' in save) throw new Error('missing save');
  expect(save.fail('disk full')).toEqual({ id: item.id, error: 'disk full' });
  expect(save.saved()).toBe(false);
  expect(await downloads.resume(item.id)).toMatchObject({ startChunkIndex: 0 });
});
