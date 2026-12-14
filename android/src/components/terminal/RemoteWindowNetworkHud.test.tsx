// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { RemoteWindowNetworkHud } from './RemoteWindowNetworkHud';

afterEach(cleanup);
it('labels received throughput separately from profile ceiling and shows actual decoded dimensions', () => {
  const props = { transportLabel: 'Tailscale', streamStatusText: '已连接', targetBitrateBps: 12000000, onClose: vi.fn() };
  const { rerender } = render(<RemoteWindowNetworkHud {...props} frameSize={{ width: 1920, height: 1080 }}
    sample={{ sampledAtMs: 1000, receivedBitrateBps: 3250000 }} />);
  expect(screen.getByText('接收：3.25 Mbps')).toBeTruthy();
  expect(screen.getByText('上限：12.0 Mbps')).toBeTruthy();
  expect(screen.getByText('解码：1920 × 1080')).toBeTruthy();
  rerender(<RemoteWindowNetworkHud {...props} sample={null} frameSize={null} />);
  expect(screen.getByText('接收：--')).toBeTruthy();
  expect(screen.queryByText(/1920/)).toBeNull();
});
