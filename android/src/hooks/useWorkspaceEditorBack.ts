// @policy-pep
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
if ((!editorBack)) { return false; } else {
editorBack();
return true;
}
}

// Harmony's WebView delivers Back via history. Only the editor owns an entry,
// regardless of the number of changes to the draft or picker.
function armHistory() {
  if ((!releasingHistory && editorBack && !history.state?.ztermWorkspaceEditor)) {
    history.pushState({ ztermWorkspaceEditor: true }, '');
  }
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
if ((!open)) { return; } else {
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
return (releasingHistory || history.state?.ztermWorkspaceEditor) ? (() => { return; })() : (() => {
dispatchWorkspaceEditorBack();
queueMicrotask(armHistory);
})();
};
const escape = (event: KeyboardEvent) => {
return (!latest.current.allowEscape || event.key !== 'Escape' || event.isComposing) ? (() => { return; })() : (() => {
event.preventDefault();
event.stopImmediatePropagation();
if ((!event.repeat)) { dispatchWorkspaceEditorBack(); }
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
}
}, [open]);
}
