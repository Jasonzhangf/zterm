// @policy-table
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import type { WorkspaceContent } from '../lib/types';
import { WORKSPACE_TAB_LABEL_RULES } from './workspace-tab-label.tables.generated';

const evalStreamTarget = makeV3Chip<
  {
    readonly op: 'format-compact-tab-label';
    readonly isNonTui: boolean;
    readonly ownerName: string;
    readonly contentTitle: string;
    readonly fallbackTitle: string;
  },
  { readonly label: string }
>('workspace_stream_target_eval');

function readNonTuiField(
  content: WorkspaceContent | undefined,
  field: 'ownerName' | 'title',
  trimValue: boolean,
): string {
  const table: Record<'true' | 'false', { (): string }> = {
    true: function present() {
      const record = content as Partial<Record<'ownerName' | 'title', string>>;
      const raw = record[field] ?? '';
      const trimTable: Record<'true' | 'false', string> = { true: raw.trim(), false: raw };
      return trimTable[String(trimValue) as 'true' | 'false'];
    },
    false: function absent() { return ''; },
  };
  const valid = Boolean(content && content.kind !== 'tui' && field in content);
  return table[String(valid) as 'true' | 'false']();
}

export function formatCompactWorkspaceTabLabel(
  content: WorkspaceContent | undefined,
  fallbackTitle: string,
): string {
  const isNonTui = Boolean(content && content.kind !== 'tui');
  return evalStreamTarget({
    op: 'format-compact-tab-label',
    isNonTui,
    ownerName: readNonTuiField(content, 'ownerName', true),
    contentTitle: readNonTuiField(content, 'title', false),
    fallbackTitle,
  }).label;
}

export { WORKSPACE_TAB_LABEL_RULES };
