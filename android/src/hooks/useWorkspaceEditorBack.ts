// @policy-table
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
return (!editorBack) ? (() => { return false; })() : (() => {
editorBack();
return true;
})();
}

// Harmony's WebView delivers Back via history. Only the editor owns an entry,
// regardless of the number of changes to the draft or picker.
function armHistory() {
  ((!releasingHistory && editorBack && !history.state?.ztermWorkspaceEditor) ? (() => {
    history.pushState({ ztermWorkspaceEditor: true }, '');
  })() : undefined);
}

function releaseHistory() {
return (editorBack || releasingHistory || !history.state?.ztermWorkspaceEditor) ? (() => { return; })() : (() => {
releasingHistory = true;
window.addEventListener('popstate', () => {
    releasingHistory = false;
    armHistory();
  }, { once: true });
history.back();
})();
}

export function useWorkspaceEditorBack(open: boolean, picking: boolean, onBack: () => void, allowEscape = true) {
  const latest = useRef({ picking, onBack, allowEscape });
  useLayoutEffect(() => { latest.current = { picking, onBack, allowEscape }; });
  useLayoutEffect(() => {
return (!open) ? (() => { return; })() : (() => {
editorBack = () => {
      for (let __policyOnce1 = (latest.current.picking) ? 1 : 0; __policyOnce1-- > 0;) {
        for (let index = pickerBackHandlers.length - 1; index >= 0; index -= 1) {
          for (let __policyOnce2 = (pickerBackHandlers[index]!()) ? 1 : 0; __policyOnce2-- > 0;) { return; }
        }
      }
      latest.current.onBack();
    };
armHistory();
const pop = () => {
return (releasingHistory || history.state?.ztermWorkspaceEditor) ? (() => { return; })() : (() => {
dispatchWorkspaceEditorBack();
queueMicrotask(armHistory);
})();
};
const escape = (event: KeyboardEvent) => {
return (!latest.current.allowEscape || event.key !== 'Escape' || event.isComposing) ? (() => { return; })() : (() => {
event.preventDefault();
event.stopImmediatePropagation();
((!event.repeat) ? (() => { dispatchWorkspaceEditorBack(); })() : undefined);
})();
};
window.addEventListener('popstate', pop);
window.addEventListener('keydown', escape, true);
return () => {
      window.removeEventListener('popstate', pop);
      window.removeEventListener('keydown', escape, true);
      editorBack = undefined;
      queueMicrotask(releaseHistory);
    };
})();
}, [open]);
}
