// @policy-table
import { createTypedSignalChannel } from '../fsm/storage-schema-table';
import { decideWorkspaceExact } from '../workspace/workspace-policy-wasm';

export const ZTERM_TRANSFER_ITEM_MIME = 'application/x-zterm-transfer-item' as const;
export const ZTERM_TRANSFER_HUB_UPDATED_EVENT = 'zterm:transfer-hub-updated' as const;
export const transferHubUpdatedSignalChannel = createTypedSignalChannel<void>();
export const TRANSFER_HUB_GLOBAL_CLIPBOARD_FILE_NAME = '.zterm-global-clipboard.json' as const;
export const TRANSFER_HUB_GLOBAL_CLIPBOARD_MAX_ITEMS = 100 as const;

export type TransferHubItemKind = 'text' | 'image' | 'file';

export type TransferHubDeliveryAction =
  | 'paste-text-to-active-app'
  | 'paste-image-to-active-app'
  | 'download-and-paste-path';

export type TransferHubDeliveryPayload =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly entryId?: string;
      readonly sourceDevice?: string;
    }
  | {
      readonly kind: 'image';
      readonly imagePngBase64: string;
      readonly entryId?: string;
      readonly sourceDevice?: string;
    }
  | {
      readonly kind: 'file';
      readonly itemId: string;
      readonly fileName: string;
      readonly bytes?: number;
      readonly hubRelPath?: string;
      readonly sourceDevice?: string;
    };

export interface TransferHubItemDeliveryRule {
  readonly kind: TransferHubItemKind;
  readonly deliveryAction: TransferHubDeliveryAction;
  readonly actionLabel: string;
}

// @table:decisions module=transfer_hub_policy object=TransferHubItemDeliveryPolicy
export const TRANSFER_HUB_ITEM_DELIVERY_RULES: readonly TransferHubItemDeliveryRule[] = Object.freeze([
  {
    kind: 'text',
    deliveryAction: 'paste-text-to-active-app',
    actionLabel: '投到当前 APP（粘贴文字）',
  },
  {
    kind: 'image',
    deliveryAction: 'paste-image-to-active-app',
    actionLabel: '投到当前 APP（粘贴图片）',
  },
  {
    kind: 'file',
    deliveryAction: 'download-and-paste-path',
    actionLabel: '投到当前 APP（下载并贴入路径）',
  },
]);

export function resolveTransferHubDelivery(kind: TransferHubItemKind): TransferHubItemDeliveryRule {
  return decideWorkspaceExact(TRANSFER_HUB_ITEM_DELIVERY_RULES, { kind });
}
