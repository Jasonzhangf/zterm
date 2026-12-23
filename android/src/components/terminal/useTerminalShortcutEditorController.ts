// @policy-table
import { useEffect, useMemo, useRef, useState } from "react";
import type { TerminalShortcutAction } from "../../lib/types";
import { buildTerminalShortcutSequence } from "../../../../packages/shared/src/shortcuts/terminal-shortcut-composer";
import {
  SHORTCUT_COMMON_TOKENS,
  SHORTCUT_KEYBOARD_TOKENS,
  SHORTCUT_ROW_META,
  createShortcutActionId,
  isBuiltInShortcutAction,
  isSingleShortcutToken,
  normalizeShortcutActions,
  resolvePresetShortcutTokens,
  resolveShortcutComposerLabelFromSequence,
  sortShortcutActions,
  validateShortcutTokensForRow,
  type DraftShortcutAction,
  type ShortcutEditorMode,
  type ShortcutEditorTab,
  type ShortcutRow,
  type ShortcutToken,
} from "./terminal-quickbar-helpers";

export interface UseTerminalShortcutEditorControllerOptions {
  open: boolean;
  shortcutActions: TerminalShortcutAction[];
  onShortcutActionsChange?: (actions: TerminalShortcutAction[]) => void;
  onClose: () => void;
}

export function useTerminalShortcutEditorController({
  open,
  shortcutActions,
  onShortcutActionsChange,
  onClose,
}: UseTerminalShortcutEditorControllerOptions) {
  const shortcutEditorOverlayRef = useRef<HTMLDivElement | null>(null);
  const shortcutEditorScrollRef = useRef<HTMLDivElement | null>(null);
  const [shortcutEditorMode, setShortcutEditorMode] = useState<ShortcutEditorMode>("list");
  const [draftShortcutActions, setDraftShortcutActions] = useState<DraftShortcutAction[]>(() =>
    sortShortcutActions(shortcutActions),
  );
  const [editingShortcutId, setEditingShortcutId] = useState<string | null>(null);
  const [draftShortcutLabel, setDraftShortcutLabel] = useState("");
  const [draftShortcutSequence, setDraftShortcutSequence] = useState("");
  const [draftShortcutRow, setDraftShortcutRow] = useState<ShortcutRow>("top-scroll");
  const [draftShortcutTokens, setDraftShortcutTokens] = useState<ShortcutToken[]>([]);
  const [shortcutEditorTab, setShortcutEditorTab] = useState<ShortcutEditorTab>("keyboard");
  const [draftShortcutTextInput, setDraftShortcutTextInput] = useState("");

  useEffect(() => {
return (!open) ? (() => { return; })() : (() => {
setDraftShortcutActions(sortShortcutActions(shortcutActions));
setEditingShortcutId(null);
setDraftShortcutLabel("");
setDraftShortcutSequence("");
setDraftShortcutRow("top-scroll");
setDraftShortcutTokens([]);
setShortcutEditorTab("keyboard");
setDraftShortcutTextInput("");
setShortcutEditorMode("list");
})();
}, [open, shortcutActions]);

  useEffect(() => {
return (!open || !shortcutEditorScrollRef.current) ? (() => { return; })() : (() => {
const scrollElement = shortcutEditorScrollRef.current;
const resetScroll = () => {
      scrollElement.scrollTop = 0;
    };
resetScroll();
const rafId = window.requestAnimationFrame(resetScroll);
return () => {
      window.cancelAnimationFrame(rafId);
    };
})();
}, [editingShortcutId, shortcutEditorMode, open]);

  const draftShortcutBuild = useMemo(
    () => buildTerminalShortcutSequence(draftShortcutTokens),
    [draftShortcutTokens],
  );
  const draftShortcutRowError = useMemo(
    () =>
      validateShortcutTokensForRow(
        draftShortcutRow,
        draftShortcutTokens,
        draftShortcutBuild,
      ),
    [draftShortcutBuild, draftShortcutRow, draftShortcutTokens],
  );
  const draftShortcutEffectiveError = draftShortcutBuild.error || draftShortcutRowError;
  const editingShortcutIndex = editingShortcutId
    ? draftShortcutActions.findIndex((action) => action.id === editingShortcutId)
    : -1;
  const draftShortcutRowMeta = SHORTCUT_ROW_META[draftShortcutRow];
  const availableKeyboardShortcutTokens = useMemo(
    () =>
      draftShortcutRow === "top-scroll"
        ? SHORTCUT_KEYBOARD_TOKENS.filter(isSingleShortcutToken)
        : SHORTCUT_KEYBOARD_TOKENS,
    [draftShortcutRow],
  );
  const availableCommonShortcutTokens = useMemo(
    () =>
      draftShortcutRow === "top-scroll"
        ? SHORTCUT_COMMON_TOKENS.filter(isSingleShortcutToken)
        : SHORTCUT_COMMON_TOKENS,
    [draftShortcutRow],
  );

  const persistShortcutActions = (nextActions: DraftShortcutAction[]) => {
    const normalized = normalizeShortcutActions(nextActions);
    onShortcutActionsChange?.(normalized);
    setDraftShortcutActions(sortShortcutActions(normalized));
  };

  const syncDraftShortcutTokens = (tokens: ShortcutToken[]) => {
    const built = buildTerminalShortcutSequence(tokens);
    setDraftShortcutTokens(tokens);
    setDraftShortcutSequence(built.sequence);
  };

  const resetShortcutForm = () => {
    setEditingShortcutId(null);
    setDraftShortcutLabel("");
    setDraftShortcutSequence("");
    setDraftShortcutRow("top-scroll");
    setDraftShortcutTokens([]);
    setShortcutEditorTab("keyboard");
    setDraftShortcutTextInput("");
  };

  const openShortcutForm = (row: ShortcutRow, action?: DraftShortcutAction) => {
return (action && isBuiltInShortcutAction(action.id)) ? (() => {
      return;
    })() : (() => {
setDraftShortcutActions(sortShortcutActions(shortcutActions));
setShortcutEditorTab("keyboard");
setDraftShortcutTextInput("");
((action) ? (() => {
      setEditingShortcutId(action.id);
      setDraftShortcutLabel(action.label);
      setDraftShortcutRow(action.row);
      syncDraftShortcutTokens(resolvePresetShortcutTokens(action.label, action.sequence));
    })() : (() => {
      setEditingShortcutId(null);
      setDraftShortcutLabel("");
      setDraftShortcutRow(row);
      syncDraftShortcutTokens([]);
    })());
setShortcutEditorMode("form");
})();
};

  const backToShortcutList = () => {
    resetShortcutForm();
    setShortcutEditorMode("list");
  };

  const closeShortcutEditor = () => {
    setShortcutEditorMode("list");
    resetShortcutForm();
    onClose();
  };

  const appendShortcutToken = (token: ShortcutToken, row?: "top-scroll" | "bottom-scroll") => {
    setDraftShortcutTokens((current) => {
      const next = [...current, token];
      const built = buildTerminalShortcutSequence(next);
      setDraftShortcutSequence(built.sequence);
      return next;
    });
    ((row) ? (() => {
      setDraftShortcutRow(row);
    })() : undefined);
  };

  const removeShortcutToken = (index: number) => {
    setDraftShortcutTokens((current) => {
      const next = current.filter((_, tokenIndex) => tokenIndex !== index);
      const built = buildTerminalShortcutSequence(next);
      setDraftShortcutSequence(built.sequence);
      return next;
    });
  };

  const clearShortcutTokens = () => {
    setDraftShortcutTokens([]);
    setDraftShortcutSequence("");
  };

  const saveShortcutForm = () => {
return (editingShortcutId && isBuiltInShortcutAction(editingShortcutId)) ? (() => {
      return;
    })() : (() => {
const nextSequence = draftShortcutBuild.sequence;
return (!nextSequence || draftShortcutEffectiveError) ? (() => {
      return;
    })() : (() => {
const nextLabel = resolveShortcutComposerLabelFromSequence(
      draftShortcutLabel.trim() || draftShortcutBuild.preview,
    );
const nextActions = editingShortcutId
      ? draftShortcutActions.map((action) =>
          action.id === editingShortcutId
            ? { ...action, label: nextLabel, sequence: nextSequence, row: draftShortcutRow }
            : action,
        )
      : [
          ...draftShortcutActions,
          {
            id: createShortcutActionId(),
            label: nextLabel,
            sequence: nextSequence,
            row: draftShortcutRow,
            order: draftShortcutActions.filter((action) => action.row === draftShortcutRow).length,
          },
        ];
persistShortcutActions(nextActions);
backToShortcutList();
})();
})();
};

  const appendShortcutTextInput = () => {
const value = draftShortcutTextInput.trim();
return (!value) ? (() => { return; })() : (() => {
appendShortcutToken({ label: value, sequence: value, kind: "text" });
setDraftShortcutTextInput("");
})();
};

  return {
    shortcutEditorOverlayRef,
    shortcutEditorScrollRef,
    shortcutEditorMode,
    shortcutEditorTab,
    setShortcutEditorTab,
    draftShortcutActions,
    draftShortcutRow,
    draftShortcutRowMeta,
    editingShortcutIndex,
    draftShortcutLabel,
    setDraftShortcutLabel,
    draftShortcutTextInput,
    setDraftShortcutTextInput,
    draftShortcutTokens,
    draftShortcutSequence,
    draftShortcutBuild,
    draftShortcutEffectiveError,
    availableCommonShortcutTokens,
    availableKeyboardShortcutTokens,
    closeShortcutEditor,
    openShortcutForm,
    backToShortcutList,
    persistShortcutActions,
    appendShortcutToken,
    appendShortcutTextInput,
    removeShortcutToken,
    clearShortcutTokens,
    saveShortcutForm,
  };
}
