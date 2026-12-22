import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { WorkspaceContent } from '../lib/types';

// @table:decisions object=WorkspaceTabLabel module=workspace_tab_label
const WORKSPACE_TAB_LABEL_RULES: readonly {
  readonly kind: 'non-tui' | 'tui';
  readonly hasOwner: boolean;
  readonly source: 'owner' | 'content-title' | 'page-title';
}[] = [
  { kind: 'non-tui', hasOwner: true, source: 'owner' },
  { kind: 'non-tui', hasOwner: false, source: 'content-title' },
  { kind: 'tui', hasOwner: false, source: 'page-title' },
];

const VIRTUAL_DISPLAY_PREFIXES = [
  '触控扩展屏 · ',
  '虚拟适配屏 · ',
  '触控扩展屏 ',
  '虚拟适配屏 ',
] as const;
const SUBTITLE_SEPARATORS = [' · ', ' — ', ' - '] as const;

function stripToAppName(raw: string | undefined): string {
  let text = (raw ?? '').trim();
  for (const prefix of VIRTUAL_DISPLAY_PREFIXES) {
    if (text.startsWith(prefix)) {
      text = text.slice(prefix.length).trim();
    }
  }
  for (const sep of SUBTITLE_SEPARATORS) {
    const idx = text.indexOf(sep);
    if (idx > 0) {
      text = text.slice(0, idx).trim();
    }
  }
  return text;
}

export function formatCompactWorkspaceTabLabel(
  content: WorkspaceContent | undefined,
  fallbackTitle: string,
): string {
  const isNonTui = Boolean(content && content.kind !== 'tui');
  const owner = isNonTui && content && 'ownerName' in content ? (content.ownerName?.trim() ?? '') : '';
  const { source } = decideWorkspaceExact(WORKSPACE_TAB_LABEL_RULES, {
    kind: isNonTui ? 'non-tui' : 'tui',
    hasOwner: Boolean(isNonTui && owner),
  });
  if (source === 'owner') {
    return stripToAppName(owner) || owner;
  }
  if (source === 'content-title' && content && content.kind !== 'tui') {
    const appTitle = stripToAppName(content.title);
    if (appTitle) return appTitle;
  }
  return stripToAppName(fallbackTitle) || fallbackTitle.trim();
}
