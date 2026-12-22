import { describe, expect, it } from 'vitest';
import {
  TRANSFER_HUB_ITEM_DELIVERY_RULES,
  ZTERM_TRANSFER_HUB_UPDATED_EVENT,
  ZTERM_TRANSFER_ITEM_MIME,
  resolveTransferHubDelivery,
  type TransferHubDeliveryPayload,
} from './transfer-hub-policy';

describe('transfer-hub-policy', () => {
  it('exports stable MIME and refresh event constants', () => {
    expect(ZTERM_TRANSFER_ITEM_MIME).toBe('application/x-zterm-transfer-item');
    expect(ZTERM_TRANSFER_HUB_UPDATED_EVENT).toBe('zterm:transfer-hub-updated');
  });

  it('resolves every item kind via the declarative decision table', () => {
    expect(TRANSFER_HUB_ITEM_DELIVERY_RULES).toHaveLength(3);

    expect(resolveTransferHubDelivery('text')).toEqual({
      kind: 'text',
      deliveryAction: 'paste-text-to-active-app',
      actionLabel: '投到当前 APP（粘贴文字）',
    });
    expect(resolveTransferHubDelivery('image')).toEqual({
      kind: 'image',
      deliveryAction: 'paste-image-to-active-app',
      actionLabel: '投到当前 APP（粘贴图片）',
    });
    expect(resolveTransferHubDelivery('file')).toEqual({
      kind: 'file',
      deliveryAction: 'download-and-paste-path',
      actionLabel: '投到当前 APP（下载并贴入路径）',
    });
  });

  it('supports discriminated delivery payloads for text, image, and file', () => {
    const payloads: readonly TransferHubDeliveryPayload[] = [
      { kind: 'text', text: 'hello world', entryId: 't1', sourceDevice: 'MacStudio' },
      { kind: 'image', imagePngBase64: 'iVBORw0KGgo=', entryId: 'i1', sourceDevice: 'MacStudio' },
      { kind: 'file', itemId: 'f1', fileName: 'build.zip', bytes: 1024, hubRelPath: 'share/build.zip' },
    ];

    expect(payloads.map((item) => resolveTransferHubDelivery(item.kind).deliveryAction)).toEqual([
      'paste-text-to-active-app',
      'paste-image-to-active-app',
      'download-and-paste-path',
    ]);
  });
});
