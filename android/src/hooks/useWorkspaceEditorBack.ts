import { useLayoutEffect, useRef } from 'react';

export const WORKSPACE_PICKER_BACK = 'zterm:workspace-picker-back';
let editorBack: (() => void) | undefined;
let releasingHistory = false;

export function dispatchWorkspaceEditorBack(): boolean {
  if (!editorBack) return false;
  editorBack();
  return true;
}

// Harmony's WebView delivers Back via history. Only the editor owns an entry,
// regardless of the number of changes to the draft or picker.
function armHistory() {
  if (!releasingHistory && editorBack && !history.state?.ztermWorkspaceEditor) {
    history.pushState({ ztermWorkspaceEditor: true }, '');
  }
}

function releaseHistory() {
  if (editorBack || releasingHistory || !history.state?.ztermWorkspaceEditor) return;
  releasingHistory = true;
  window.addEventListener('popstate', () => {
    releasingHistory = false;
    armHistory();
  }, { once: true });
  history.back();
}

export function useWorkspaceEditorBack(open: boolean, picking: boolean, onBack: () => void, allowEscape = true) {
  const latest = useRef({ picking, onBack, allowEscape });
  useLayoutEffect(() => { latest.current = { picking, onBack, allowEscape }; });
  useLayoutEffect(() => {
    if (!open) return;
    editorBack = () => {
      if (latest.current.picking && !window.dispatchEvent(new Event(WORKSPACE_PICKER_BACK, { cancelable: true }))) return;
      latest.current.onBack();
    };
    armHistory();
    const pop = () => {
      if (releasingHistory || history.state?.ztermWorkspaceEditor) return;
      dispatchWorkspaceEditorBack();
      queueMicrotask(armHistory);
    };
    const escape = (event: KeyboardEvent) => {
      if (!latest.current.allowEscape || event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!event.repeat) dispatchWorkspaceEditorBack();
    };
    window.addEventListener('popstate', pop);
    window.addEventListener('keydown', escape, true);
    return () => {
      window.removeEventListener('popstate', pop);
      window.removeEventListener('keydown', escape, true);
      editorBack = undefined;
      queueMicrotask(releaseHistory);
    };
  }, [open]);
}
