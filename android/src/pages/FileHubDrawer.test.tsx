// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Host } from '../lib/types';
import { FileHubDrawer } from './FileHubDrawer';

const SAMPLE_HOSTS: Host[] = [
  {
    id: 't2s',
    name: 'T2S',
    bridgeHost: '100.77.11.8',
    bridgePort: 3333,
    sessionName: 'main',
    authType: 'password',
    authToken: 'token-1',
    autoReconnect: true,
    tags: [],
    pinned: false,
    createdAt: 1,
    updatedAt: 1,
  },
];

describe('Android FileHubDrawer', () => {
  it('stages shared intent files and exposes one-click hub upload action', () => {
    render(
      <FileHubDrawer
        open
        hosts={SAMPLE_HOSTS}
        initialSharedPayload={{
          items: [
            {
              fileName: 'wechat-photo.jpg',
              mimeType: 'image/jpeg',
              bytes: 4096,
              cachePath: '/data/cache/zterm-shared-inbox/1/wechat-photo.jpg',
            },
          ],
          text: '来自微信分享',
        }}
        onConsumeInitialShared={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByTestId('android-file-hub-drawer')).toBeTruthy();
    expect(screen.getByText(/wechat-photo\.jpg/)).toBeTruthy();
    expect(screen.getByText('一键投放到中转站 (1)')).toBeTruthy();
  });
});
