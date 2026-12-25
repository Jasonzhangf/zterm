import { useLayoutEffect, useRef } from 'react';

let editorBack: (() => void) | undefined;
let pickerBackHandlers: Array<() => boolean> = [];
let releasingHistory = false;

export function registerWorkspacePickerBackHandler(handler: () => boolean): () => void {
  pickerBackHandlers.push(handler);
  return () => {
    pickerBackHandlers = pickerBackHandlers.filter((entry) => entry !== handler);
  };
}

export function dispatchWorkspaceEditorBack(): boolean {
if ((!editorBack)) return false;
editorBack();
return true;
}

// Harmony's WebView delivers Back via history. Only the editor owns an entry,
// regardless of the number of changes to the draft or picker.
function armHistory() {
    if ((!releasingHistory && editorBack && !history.state?.ztermWorkspaceEditor)) history.pushState({ ztermWorkspaceEditor: true }, '');
}

function releaseHistory() {
if ((editorBack || releasingHistory || !history.state?.ztermWorkspaceEditor)) return undefined;
releasingHistory = true;
window.addEventListener('popstate', () => {
    releasingHistory = false;
    armHistory();
  }, { once: true });
history.back();
return undefined;
}

export function useWorkspaceEditorBack(open: boolean, picking: boolean, onBack: () => void, allowEscape = true) {
  const latest = useRef({ picking, onBack, allowEscape });
  useLayoutEffect(() => { latest.current = { picking, onBack, allowEscape }; });
  useLayoutEffect(() => {
if ((!open)) return undefined;
editorBack = () => {
      if ((latest.current.picking)) {
        for (let index = pickerBackHandlers.length - 1; index >= 0; index -= 1) {
          if ((pickerBackHandlers[index]!())) { return; }
        }
      }
      latest.current.onBack();
    };
armHistory();
const pop = () => {
if ((releasingHistory || history.state?.ztermWorkspaceEditor)) return undefined;
dispatchWorkspaceEditorBack();
queueMicrotask(armHistory);
return undefined;
};
const escape = (event: KeyboardEvent) => {
if ((!latest.current.allowEscape || event.key !== 'Escape' || event.isComposing)) return undefined;
event.preventDefault();
event.stopImmediatePropagation();
if ((!event.repeat)) dispatchWorkspaceEditorBack();
return undefined;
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
