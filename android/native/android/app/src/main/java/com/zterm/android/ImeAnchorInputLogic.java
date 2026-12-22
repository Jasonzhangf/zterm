// @policy-table
package com.zterm.android;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * IME editable-snapshot to committed-input policy owner. Emit/reset decisions
 * are declared in the JSON policy table; UTF-8 chunk boundaries are delegated
 * to the pure {@link ImeUtf8Chunker} operator.
 */
class ImeAnchorInputLogic {
    static final int MAX_EMIT_INPUT_BYTES = 16 * 1024;

    enum EventType {
        EMIT_INPUT,
        EMIT_BACKSPACE,
        CLEAR_EDITABLE,
    }

    static class Event {
        final EventType type;
        final String text;
        final int count;

        private Event(EventType type, String text, int count) {
            this.type = type;
            this.text = text;
            this.count = count;
        }

        static Event emitInput(String text) {
            return new Event(EventType.EMIT_INPUT, text, 0);
        }

        static Event emitBackspace(int count) {
            return new Event(EventType.EMIT_BACKSPACE, null, Math.max(1, count));
        }

        static Event clearEditable() {
            return new Event(EventType.CLEAR_EDITABLE, null, 0);
        }
    }

    private static final AndroidPolicyTable POLICY = AndroidPolicyTable.fromJson("""
        {
          "editableChanged": {
            "rows": [
              {"when": "textEmpty || hasComposingText", "result": "NONE"},
              {"when": "true", "result": "EMIT"}
            ]
          },
          "commit": {
            "rows": [
              {"when": "textEmpty", "result": "RESET_ONLY"},
              {"when": "true", "result": "EMIT"}
            ]
          }
        }
        """);

    private enum EditableAction {
        NONE {
            @Override
            List<Event> apply(ImeAnchorInputLogic logic, String text) {
                return Collections.emptyList();
            }
        },
        EMIT {
            @Override
            List<Event> apply(ImeAnchorInputLogic logic, String text) {
                return logic.emitCommittedText(text);
            }
        };

        abstract List<Event> apply(ImeAnchorInputLogic logic, String text);
    }

    private enum CommitAction {
        RESET_ONLY {
            @Override
            List<Event> apply(ImeAnchorInputLogic logic, String text) {
                logic.reset();
                return Collections.emptyList();
            }
        },
        EMIT {
            @Override
            List<Event> apply(ImeAnchorInputLogic logic, String text) {
                return logic.emitCommittedText(text);
            }
        };

        abstract List<Event> apply(ImeAnchorInputLogic logic, String text);
    }

    private String lastEditableText = "";
    private boolean composing = false;

    List<Event> onEditableChanged(String currentText, boolean hasComposingText) {
        String nextText = Optional.ofNullable(currentText).orElse("");
        lastEditableText = nextText;
        composing = hasComposingText;
        Map<String, Object> facts = AndroidRouteHostFacts.facts(
            "textEmpty", nextText.isEmpty(),
            "hasComposingText", hasComposingText
        );
        EditableAction action = EditableAction.valueOf(POLICY.action("editableChanged", facts));
        return action.apply(this, nextText);
    }

    List<Event> onCommitText(String committedText) {
        String text = Optional.ofNullable(committedText).orElse("");
        return CommitAction.valueOf(POLICY.action("commit", AndroidRouteHostFacts.facts("textEmpty", text.isEmpty())))
            .apply(this, text);
    }

    List<Event> onFinishComposingText(String editableText) {
        String text = Optional.ofNullable(editableText).orElse("");
        return CommitAction.valueOf(POLICY.action("commit", AndroidRouteHostFacts.facts("textEmpty", text.isEmpty())))
            .apply(this, text);
    }

    void reset() {
        lastEditableText = "";
        composing = false;
    }

    @SuppressWarnings("unused")
    String getLastEditableText() {
        return lastEditableText;
    }

    @SuppressWarnings("unused")
    boolean isComposing() {
        return composing;
    }

    private List<Event> emitCommittedText(String text) {
        reset();
        List<Event> events = new ArrayList<>();
        for (String chunk : ImeUtf8Chunker.split(text, MAX_EMIT_INPUT_BYTES)) {
            events.add(Event.emitInput(chunk));
        }
        events.add(Event.clearEditable());
        return events;
    }
}
