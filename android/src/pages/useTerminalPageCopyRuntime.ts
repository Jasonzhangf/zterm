// @policy-table
import * as React from "react";
import {
  type CopySelectionState,
  EMPTY_COPY_SELECTION_STATE,
  resolveCopySelectionBufferOrWarn,
  terminalBufferRowsToPlainText,
  writeTextToClipboard,
  logAsyncCleanupFailure,
} from "./terminal-copy-selection";

export { EMPTY_COPY_SELECTION_STATE, type CopySelectionState };

export interface UseTerminalPageCopyRuntimeOptions {
  uiSessionId: string | null;
  activeSessionId: string | null;
  splitVisible: boolean;
  findPaneForSession: (sessionId: string) => { id: string } | null;
  onSwitchSession: (sessionId: string) => void;
  setActivePane: (paneId: string) => void;
  keepTerminalInputFocused: () => void;
  sessionBufferStore: import("../lib/session-render-buffer-store").SessionRenderBufferStore | null | undefined;
}

export interface UseTerminalPageCopyRuntimeResult {
  copySelection: CopySelectionState;
  setCopySelection: React.Dispatch<React.SetStateAction<CopySelectionState>>;
  copySelectionRef: React.MutableRefObject<CopySelectionState>;
  handleLongPressCopyRow: (
    sessionId: string,
    rowIndex: number,
    clientX: number,
    clientY: number,
  ) => void;
  handleCopySelectionStart: () => void;
  handleCopySelectionEnd: () => void;
  handleCopySelectedText: () => void;
  handleCloseCopyMenu: () => void;
  resetCopySelectionForTabChange: () => void;
  handleQuickBarToggleCopyMode: () => void;
}

export function useTerminalPageCopyRuntime({
  uiSessionId,
  activeSessionId,
  splitVisible,
  findPaneForSession,
  onSwitchSession,
  setActivePane,
  keepTerminalInputFocused,
  sessionBufferStore,
}: UseTerminalPageCopyRuntimeOptions): UseTerminalPageCopyRuntimeResult {
  const [copySelection, setCopySelection] = React.useState<CopySelectionState>(
    EMPTY_COPY_SELECTION_STATE,
  );
  const copySelectionRef = React.useRef<CopySelectionState>(copySelection);

  const handleLongPressCopyRow = React.useCallback(
    (sessionId: string, rowIndex: number, clientX: number, clientY: number) => {
      const targetPane = splitVisible ? findPaneForSession(sessionId) : null;
      ((targetPane) ? (() => {
        setActivePane(targetPane.id);
        ((sessionId !== activeSessionId) ? (() => {
          onSwitchSession(sessionId);
        })() : undefined);
      })() : undefined);
      setCopySelection((current) => {
return (!current.active ||
          (current.sessionId !== null && current.sessionId !== sessionId)) ? (() => {
          return current;
        })() : (() => {
return { ...current, sessionId, menu: { x: clientX, y: clientY, rowIndex } };
})();
});
    },
    [activeSessionId, findPaneForSession, onSwitchSession, setActivePane, splitVisible],
  );

  const handleCopySelectionStart = React.useCallback(() => {
    setCopySelection((current) => {
return (!current.active || !current.menu) ? (() => {
        return current;
      })() : (() => {
return { ...current, startRowIndex: current.menu.rowIndex, endRowIndex: null, menu: null };
})();
});
  }, []);

  /** Copy text and reset copy mode to inactive on success; preserve state on failure. */
  const copyTextAndResetOnSuccess = React.useCallback((text: string) => {
    void writeTextToClipboard(text)
      .then(() => {
        setCopySelection(EMPTY_COPY_SELECTION_STATE);
      })
      .catch((error) => {
        logAsyncCleanupFailure("[CopyRuntime] writeTextToClipboard", error);
      });
  }, []);

  const handleCopySelectionEnd = React.useCallback(() => {
    const current = copySelectionRef.current;
    const pendingCopy =
      current.active && current.menu && current.startRowIndex !== null && current.sessionId
        ? {
            sessionId: current.sessionId,
            startRowIndex: current.startRowIndex,
            endRowIndex: current.menu.rowIndex,
          }
        : null;
    setCopySelection((current) => {
return (!current.active || !current.menu || current.startRowIndex === null) ? (() => {
        return current;
      })() : (() => {
return { ...current, endRowIndex: current.menu.rowIndex, menu: null };
})();
});
    for (let __policyOnce2 = (pendingCopy?.sessionId) ? 1 : 0; __policyOnce2-- > 0;) {
      const livePendingCopy = pendingCopy!;
      const buffer = resolveCopySelectionBufferOrWarn(
        sessionBufferStore,
        livePendingCopy.sessionId,
        livePendingCopy.startRowIndex,
        livePendingCopy.endRowIndex,
      );
      const text = terminalBufferRowsToPlainText(
        buffer,
        livePendingCopy.startRowIndex,
        livePendingCopy.endRowIndex,
      );
      for (let __policyOnce2 = (!text) ? 1 : 0; __policyOnce2-- > 0;) {
        logAsyncCleanupFailure(
          `[CopyRuntime] selected text is empty, session=${livePendingCopy.sessionId}, rows=${Math.min(livePendingCopy.startRowIndex, livePendingCopy.endRowIndex)}-${Math.max(livePendingCopy.startRowIndex, livePendingCopy.endRowIndex)}`,
          new Error("empty copy selection"),
        );
        keepTerminalInputFocused();
        return;
      }
      copyTextAndResetOnSuccess(text);
      keepTerminalInputFocused();
    }
  }, [keepTerminalInputFocused, sessionBufferStore, copyTextAndResetOnSuccess]);

  const handleCopySelectedText = React.useCallback(() => {
const current = copySelectionRef.current;
const sessionId = current.sessionId;
return (!sessionId || current.startRowIndex === null) ? (() => {
      return;
    })() : (() => {
const endRowIndex = current.endRowIndex ?? current.startRowIndex;
const buffer = resolveCopySelectionBufferOrWarn(
      sessionBufferStore,
      sessionId,
      current.startRowIndex,
      endRowIndex,
    );
const text = terminalBufferRowsToPlainText(buffer, current.startRowIndex, endRowIndex);
return (!text) ? (() => {
      logAsyncCleanupFailure(
        `[CopyRuntime] selected text is empty, session=${sessionId}, rows=${Math.min(current.startRowIndex, endRowIndex)}-${Math.max(current.startRowIndex, endRowIndex)}`,
        new Error("empty copy selection"),
      );
      return;
    })() : (() => {
copyTextAndResetOnSuccess(text);
keepTerminalInputFocused();
})();
})();
}, [keepTerminalInputFocused, sessionBufferStore, copyTextAndResetOnSuccess]);

  const handleCloseCopyMenu = React.useCallback(() => {
    setCopySelection(EMPTY_COPY_SELECTION_STATE);
    keepTerminalInputFocused();
  }, [keepTerminalInputFocused]);

  const resetCopySelectionForTabChange = React.useCallback(() => {
    setCopySelection(EMPTY_COPY_SELECTION_STATE);
  }, []);

  const handleQuickBarToggleCopyMode = React.useCallback(() => {
    setCopySelection((current) => {
return (current.active) ? (() => {
        return EMPTY_COPY_SELECTION_STATE;
      })() : (() => {
return { active: true, sessionId: null, startRowIndex: null, endRowIndex: null, menu: null };
})();
});
  }, []);

  // Keep ref in sync
  React.useEffect(() => {
    copySelectionRef.current = copySelection;
  }, [copySelection]);

  // Reset when active session changes
  React.useEffect(() => {
    setCopySelection((current) => {
return (!current.active || !current.sessionId) ? (() => {
        return current;
      })() : (() => {
return current.sessionId === uiSessionId ? current : EMPTY_COPY_SELECTION_STATE;
})();
});
  }, [uiSessionId]);

  return {
    copySelection,
    setCopySelection,
    copySelectionRef,
    handleLongPressCopyRow,
    handleCopySelectionStart,
    handleCopySelectionEnd,
    handleCopySelectedText,
    handleCloseCopyMenu,
    resetCopySelectionForTabChange,
    handleQuickBarToggleCopyMode,
  };
}
