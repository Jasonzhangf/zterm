package com.zterm.android;

import android.content.Context;
import android.graphics.Rect;
import android.os.Handler;
import android.os.Looper;
import android.text.Editable;
import android.text.InputType;
import android.text.Spannable;
import android.text.TextWatcher;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewTreeObserver;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputConnectionWrapper;
import android.view.inputmethod.InputMethodManager;
import android.widget.FrameLayout;
import androidx.appcompat.widget.AppCompatEditText;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;

@CapacitorPlugin(name = "ImeAnchor")
public class ImeAnchorPlugin extends Plugin {
    private static final String TAG = "ImeAnchor";

    static final class SpecialKeySpec {
        final String key;
        final String code;

        SpecialKeySpec(String key, String code) {
            this.key = key;
            this.code = code;
        }
    }

    static final class ModifiedSymbolKeySpec {
        final String unshiftedKey;
        final String shiftedKey;
        final String code;

        ModifiedSymbolKeySpec(String unshiftedKey, String shiftedKey, String code) {
            this.unshiftedKey = unshiftedKey;
            this.shiftedKey = shiftedKey;
            this.code = code;
        }
    }

    static final Map<Integer, SpecialKeySpec> SPECIAL_KEY_SPEC_TABLE;
    static final Map<Integer, ModifiedSymbolKeySpec> MODIFIED_SYMBOL_KEY_SPEC_TABLE;
    static final Set<Integer> ENTER_EDITOR_ACTION_SET;

    static {
        Map<Integer, SpecialKeySpec> special = new HashMap<>();
        special.put(KeyEvent.KEYCODE_ESCAPE, new SpecialKeySpec("Escape", "Escape"));
        special.put(KeyEvent.KEYCODE_DEL, new SpecialKeySpec("Backspace", "Backspace"));
        special.put(KeyEvent.KEYCODE_FORWARD_DEL, new SpecialKeySpec("Delete", "Delete"));
        special.put(KeyEvent.KEYCODE_DPAD_UP, new SpecialKeySpec("ArrowUp", "ArrowUp"));
        special.put(KeyEvent.KEYCODE_DPAD_DOWN, new SpecialKeySpec("ArrowDown", "ArrowDown"));
        special.put(KeyEvent.KEYCODE_DPAD_LEFT, new SpecialKeySpec("ArrowLeft", "ArrowLeft"));
        special.put(KeyEvent.KEYCODE_DPAD_RIGHT, new SpecialKeySpec("ArrowRight", "ArrowRight"));
        special.put(KeyEvent.KEYCODE_TAB, new SpecialKeySpec("Tab", "Tab"));
        special.put(KeyEvent.KEYCODE_ENTER, new SpecialKeySpec("Enter", "Enter"));
        special.put(KeyEvent.KEYCODE_NUMPAD_ENTER, new SpecialKeySpec("Enter", "NumpadEnter"));
        SPECIAL_KEY_SPEC_TABLE = Collections.unmodifiableMap(special);

        Map<Integer, ModifiedSymbolKeySpec> modified = new HashMap<>();
        modified.put(KeyEvent.KEYCODE_LEFT_BRACKET, new ModifiedSymbolKeySpec("[", "[", "BracketLeft"));
        modified.put(KeyEvent.KEYCODE_RIGHT_BRACKET, new ModifiedSymbolKeySpec("]", "]", "BracketRight"));
        modified.put(KeyEvent.KEYCODE_BACKSLASH, new ModifiedSymbolKeySpec("\\", "\\", "Backslash"));
        modified.put(KeyEvent.KEYCODE_SPACE, new ModifiedSymbolKeySpec(" ", "@", "Space"));
        modified.put(KeyEvent.KEYCODE_MINUS, new ModifiedSymbolKeySpec("-", "_", "Minus"));
        modified.put(KeyEvent.KEYCODE_GRAVE, new ModifiedSymbolKeySpec("`", "~", "Backquote"));
        modified.put(KeyEvent.KEYCODE_EQUALS, new ModifiedSymbolKeySpec("=", "+", "Equal"));
        MODIFIED_SYMBOL_KEY_SPEC_TABLE = Collections.unmodifiableMap(modified);

        ENTER_EDITOR_ACTION_SET = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            EditorInfo.IME_ACTION_UNSPECIFIED,
            EditorInfo.IME_ACTION_DONE,
            EditorInfo.IME_ACTION_SEND,
            EditorInfo.IME_ACTION_GO,
            EditorInfo.IME_ACTION_NEXT,
            EditorInfo.IME_ACTION_SEARCH
        )));
    }

    static final class TouchFocusRestoreCoordinator {
        enum Action {
            NOOP,
            DEFER_UNTIL_TOUCH_END,
            SCHEDULE_IMMEDIATE_RESTORE,
            SCHEDULE_POST_TOUCH_RESTORE,
        }

        private boolean touchGestureInProgress = false;
        private boolean pendingRestoreAfterTouch = false;

        boolean isTouchGestureInProgress() {
            return touchGestureInProgress;
        }

        boolean hasPendingRestoreAfterTouch() {
            return pendingRestoreAfterTouch;
        }

        boolean onTouchDown() {
            touchGestureInProgress = true;
            return true;
        }

        Action onAnchorFocusLost(boolean shouldMaintainAnchor) {
            if (!shouldMaintainAnchor) {
                return Action.NOOP;
            }
            if (touchGestureInProgress) {
                pendingRestoreAfterTouch = true;
                return Action.DEFER_UNTIL_TOUCH_END;
            }
            return Action.SCHEDULE_IMMEDIATE_RESTORE;
        }

        Action onTouchEnd(boolean shouldRestoreAnchor) {
            touchGestureInProgress = false;
            if (pendingRestoreAfterTouch || shouldRestoreAnchor) {
                pendingRestoreAfterTouch = false;
                return Action.SCHEDULE_POST_TOUCH_RESTORE;
            }
            return Action.NOOP;
        }

        boolean deferIfTouchInProgress() {
            if (touchGestureInProgress) {
                pendingRestoreAfterTouch = true;
                return true;
            }
            return false;
        }

        boolean onAnchorDisabled() {
            pendingRestoreAfterTouch = false;
            return true;
        }

        boolean canRestoreNow(boolean shouldMaintainAnchor) {
            return shouldMaintainAnchor && !touchGestureInProgress;
        }
    }

    private static final long FOCUS_RESTORE_IDLE_DELAY_MS = 32L;
    private static final long FOCUS_RESTORE_POST_TOUCH_DELAY_MS = 80L;
    private static volatile ImeAnchorPlugin activeInstance;

    private ImeAnchorEditText imeEditText;
    private FrameLayout rootView;
    private ViewTreeObserver.OnGlobalLayoutListener keyboardLayoutListener;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final TouchFocusRestoreCoordinator touchFocusCoordinator = new TouchFocusRestoreCoordinator();
    private final Runnable focusRestoreRunnable = () -> {
        if (imeEditText == null || imeEditText.hasFocus()) {
            return;
        }
        if (!touchFocusCoordinator.canRestoreNow(shouldMaintainAnchor())) {
            return;
        }
        Log.i(TAG, "imeEditText focus lost while terminal IME active; restoring anchor focus");
        requestFocusAndShowKeyboard();
    };
    private boolean suppressTextChange = false;
    private boolean suppressFrameworkEditableDispatch = false;
    private boolean pasteInProgress = false;
    private boolean pendingShowRequest = false;
    private boolean lastKeyboardVisible = false;
    private int lastKeyboardHeight = 0;
    private final ImeAnchorInputLogic inputLogic = new ImeAnchorInputLogic();

    static void notifyActivityTouchStart() {
        ImeAnchorPlugin instance = activeInstance;
        if (instance != null) {
            instance.onActivityTouchStart();
        }
    }

    static void notifyActivityTouchEnd() {
        ImeAnchorPlugin instance = activeInstance;
        if (instance != null) {
            instance.onActivityTouchEnd();
        }
    }

    private boolean shouldMaintainAnchor() {
        return imeEditText != null
            && pendingShowRequest
            && imeEditText.hasWindowFocus()
            && imeEditText.isAttachedToWindow()
            && imeEditText.isFocusable();
    }

    private void cancelScheduledFocusRestore() {
        mainHandler.removeCallbacks(focusRestoreRunnable);
    }

    private void scheduleFocusRestore(long delayMs) {
        cancelScheduledFocusRestore();
        mainHandler.postDelayed(focusRestoreRunnable, delayMs);
    }

    private void onActivityTouchStart() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post(this::onActivityTouchStart);
            return;
        }
        if (touchFocusCoordinator.onTouchDown()) {
            cancelScheduledFocusRestore();
        }
    }

    private void onActivityTouchEnd() {
        if (Looper.myLooper() != Looper.getMainLooper()) {
            mainHandler.post(this::onActivityTouchEnd);
            return;
        }
        boolean shouldRestoreIfUnfocused = shouldMaintainAnchor() && !imeEditText.hasFocus();
        TouchFocusRestoreCoordinator.Action action = touchFocusCoordinator.onTouchEnd(shouldRestoreIfUnfocused);
        if (action == TouchFocusRestoreCoordinator.Action.SCHEDULE_POST_TOUCH_RESTORE) {
            Log.i(TAG, "touch ended while terminal IME active; deferring anchor focus restore by "
                + FOCUS_RESTORE_POST_TOUCH_DELAY_MS + "ms");
            scheduleFocusRestore(FOCUS_RESTORE_POST_TOUCH_DELAY_MS);
        }
    }

    @Override
    public void load() {
        super.load();
        activeInstance = this;
        Log.d(TAG, "load()");
        getActivity().runOnUiThread(this::ensureImeAnchor);
    }

    @Override
    protected void handleOnDestroy() {
        cancelScheduledFocusRestore();
        if (activeInstance == this) {
            activeInstance = null;
        }
        super.handleOnDestroy();
    }

    @PluginMethod
    public void show(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Log.i(TAG, "show()");
            ensureImeAnchor();
            pendingShowRequest = true;
            setTerminalAnchorInputEnabled(true);
            requestFocusAndShowKeyboard();
            call.resolve(buildState("show"));
        });
    }

    @PluginMethod
    public void hide(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Log.i(TAG, "hide()");
            pendingShowRequest = false;
            if (touchFocusCoordinator.onAnchorDisabled()) {
                cancelScheduledFocusRestore();
            }
            hideKeyboard();
            setTerminalAnchorInputEnabled(false);
            call.resolve();
        });
    }

    @PluginMethod
    public void blur(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            Log.i(TAG, "blur()");
            pendingShowRequest = false;
            if (touchFocusCoordinator.onAnchorDisabled()) {
                cancelScheduledFocusRestore();
            }
            if (imeEditText != null) {
                imeEditText.clearFocus();
            }
            hideKeyboard();
            setTerminalAnchorInputEnabled(false);
            call.resolve();
        });
    }

    @PluginMethod
    public void getState(PluginCall call) {
        getActivity().runOnUiThread(() -> call.resolve(buildState("getState")));
    }

    @PluginMethod
    public void debugEmitInput(PluginCall call) {
        String text = call.getString("text", "");
        Log.i(TAG, "debugEmitInput(): text=" + text);
        JSObject payload = new JSObject();
        payload.put("text", text);
        notifyListeners("input", payload);
        call.resolve(buildState("debugEmitInput"));
    }

    @PluginMethod
    public void setEditorActive(PluginCall call) {
        boolean active = call.getBoolean("active", false);
        boolean showKeyboard = call.getBoolean("showKeyboard", false);
        getActivity().runOnUiThread(() -> {
            Log.i(TAG, "setEditorActive(): active=" + active + " showKeyboard=" + showKeyboard);
            if (imeEditText != null) {
                if (active) {
                    pendingShowRequest = false;
                    if (touchFocusCoordinator.onAnchorDisabled()) {
                        cancelScheduledFocusRestore();
                    }
                }
                setTerminalAnchorInputEnabled(false);
            }
            Optional.ofNullable(active ? getBridge() : null)
                .map(bridge -> bridge.getWebView())
                .ifPresent(webView -> {
                    Optional.of(webView)
                        .filter(view -> !view.hasFocus())
                        .ifPresent(view -> {
                            view.requestFocusFromTouch();
                            view.requestFocus();
                        });
                    Optional.of(webView)
                        .filter(ignored -> showKeyboard)
                        .ifPresent(this::showWebViewSoftKeyboard);
                });
            call.resolve(buildState("setEditorActive"));
        });
    }

    private void showWebViewSoftKeyboard(View webView) {
        Optional.ofNullable(
            (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE)
        ).ifPresent(imm -> {
            boolean shown = imm.showSoftInput(webView, InputMethodManager.SHOW_IMPLICIT);
            Log.i(TAG, "showWebViewSoftKeyboard(): initial shown=" + shown
                + " hasFocus=" + webView.hasFocus()
                + " windowFocus=" + webView.hasWindowFocus());
            mainHandler.postDelayed(() -> Optional.of(webView)
                .filter(view -> !lastKeyboardVisible && !pendingShowRequest && view.hasWindowFocus())
                .ifPresent(view -> {
                    Optional.of(view)
                        .filter(v -> !v.hasFocus())
                        .ifPresent(v -> {
                            v.requestFocusFromTouch();
                            v.requestFocus();
                        });
                    Optional.ofNullable(
                        (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE)
                    ).ifPresent(fallbackImm -> {
                        boolean fallbackShown = fallbackImm.showSoftInput(view, InputMethodManager.SHOW_FORCED);
                        Log.i(TAG, "showWebViewSoftKeyboard(): fallback forced shown=" + fallbackShown);
                    });
                }), 120);
        });
    }

    private void ensureImeAnchor() {
        if (imeEditText != null) {
            Log.i(TAG, "ensureImeAnchor(): reuse existing anchor");
            return;
        }

        rootView = getActivity().findViewById(android.R.id.content);
        ensureKeyboardObserver();
        if (rootView == null) {
            Log.w(TAG, "ensureImeAnchor(): rootView is null");
            return;
        }

        imeEditText = new ImeAnchorEditText(getContext());
        imeEditText.setPlugin(this);
        imeEditText.setBackground(null);
        imeEditText.setTextColor(0x00000000);
        imeEditText.setHintTextColor(0x00000000);
        imeEditText.setCursorVisible(false);
        imeEditText.setIncludeFontPadding(false);
        imeEditText.setPadding(0, 0, 0, 0);
        imeEditText.setHighlightColor(0x00000000);
        imeEditText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16);
        imeEditText.setImeOptions(
            EditorInfo.IME_ACTION_UNSPECIFIED
                | EditorInfo.IME_FLAG_NO_EXTRACT_UI
                | EditorInfo.IME_FLAG_NO_FULLSCREEN
                | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING
        );
        imeEditText.setInputType(
            InputType.TYPE_CLASS_TEXT
                | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS
        );
        imeEditText.setSingleLine(true);
        imeEditText.setMinLines(1);
        imeEditText.setMaxLines(1);
        imeEditText.setMinHeight(dpToPx(48));
        imeEditText.setGravity(Gravity.CENTER_VERTICAL);
        imeEditText.setAlpha(1.0f);
        imeEditText.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
        imeEditText.setFocusable(true);
        imeEditText.setFocusableInTouchMode(true);
        imeEditText.setShowSoftInputOnFocus(false);
        imeEditText.setOnFocusChangeListener((view, hasFocus) -> {
            Log.i(
                TAG,
                "imeEditText focus=" + hasFocus
                    + " windowFocus=" + view.hasWindowFocus()
                    + " attached=" + view.isAttachedToWindow()
            );
            if (!hasFocus) {
                TouchFocusRestoreCoordinator.Action action =
                    touchFocusCoordinator.onAnchorFocusLost(shouldMaintainAnchor());
                if (action == TouchFocusRestoreCoordinator.Action.DEFER_UNTIL_TOUCH_END) {
                    Log.i(TAG, "imeEditText focus lost during active touch; deferring restore until touch end");
                    cancelScheduledFocusRestore();
                } else if (action == TouchFocusRestoreCoordinator.Action.SCHEDULE_IMMEDIATE_RESTORE) {
                    scheduleFocusRestore(FOCUS_RESTORE_IDLE_DELAY_MS);
                }
            } else {
                cancelScheduledFocusRestore();
            }
        });

        imeEditText.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}

            @Override
            public void onTextChanged(CharSequence s, int start, int before, int count) {}

            @Override
            public void afterTextChanged(Editable editable) {
                handleEditableChanged(editable);
            }
        });

        FrameLayout.LayoutParams layoutParams = new FrameLayout.LayoutParams(
            dpToPx(240),
            dpToPx(48)
        );
        layoutParams.gravity = Gravity.BOTTOM | Gravity.CENTER_HORIZONTAL;
        layoutParams.bottomMargin = dpToPx(12);
        rootView.addView(imeEditText, layoutParams);
        setTerminalAnchorInputEnabled(false);
        Log.i(TAG, "ensureImeAnchor(): anchor attached");
    }

    private void setTerminalAnchorInputEnabled(boolean enabled) {
        if (imeEditText == null) {
            return;
        }
        if (!enabled && imeEditText.hasFocus()) {
            imeEditText.clearFocus();
        }
        imeEditText.setEnabled(enabled);
        imeEditText.setFocusable(enabled);
        imeEditText.setFocusableInTouchMode(enabled);
        imeEditText.setShowSoftInputOnFocus(enabled);
        imeEditText.setVisibility(enabled ? View.VISIBLE : View.INVISIBLE);
    }

    private void ensureKeyboardObserver() {
        if (rootView == null || keyboardLayoutListener != null) {
            return;
        }

        keyboardLayoutListener = () -> {
            if (rootView == null) {
                return;
            }

            Rect visibleFrame = new Rect();
            rootView.getWindowVisibleDisplayFrame(visibleFrame);
            int occludedHeight = Math.max(0, rootView.getRootView().getHeight() - visibleFrame.bottom);
            boolean keyboardVisible = occludedHeight > dpToPx(80);
            int keyboardHeight = keyboardVisible ? occludedHeight : 0;

            if (keyboardVisible == lastKeyboardVisible && keyboardHeight == lastKeyboardHeight) {
                return;
            }

            lastKeyboardVisible = keyboardVisible;
            lastKeyboardHeight = keyboardHeight;
            if (!keyboardVisible && pendingShowRequest) {
                pendingShowRequest = false;
                setTerminalAnchorInputEnabled(false);
                if (touchFocusCoordinator.onAnchorDisabled()) {
                    cancelScheduledFocusRestore();
                }
            }
            Log.i(TAG, "keyboardState(): visible=" + keyboardVisible + " height=" + keyboardHeight);
            JSObject payload = new JSObject();
            payload.put("visible", keyboardVisible);
            payload.put("height", keyboardHeight);
            notifyListeners("keyboardState", payload);
        };

        rootView.getViewTreeObserver().addOnGlobalLayoutListener(keyboardLayoutListener);
    }

    private void handleEditableChanged(Editable editable) {
        if (suppressTextChange || suppressFrameworkEditableDispatch || imeEditText == null) {
            return;
        }

        String currentText = editable.toString();
        boolean composing = hasComposingText(editable);
        Log.i(TAG, "handleEditableChanged(): composing=" + composing + " length=" + editable.length());
        dispatchInputLogicEvents(
            inputLogic.onEditableChanged(currentText, composing),
            "editableChanged"
        );
    }

    private void clearImeEditText() {
        inputLogic.reset();
        if (imeEditText == null || imeEditText.getText() == null) {
            return;
        }
        suppressTextChange = true;
        imeEditText.getText().clear();
        suppressTextChange = false;
    }

    void emitBackspace(int count) {
        Log.i(TAG, "emitBackspace(): count=" + count);
        JSObject payload = new JSObject();
        payload.put("count", Math.max(1, count));
        notifyListeners("backspace", payload);
        clearImeEditText();
    }

    void emitInputText(String text, String source) {
        if (text == null || text.isEmpty()) {
            return;
        }

        Log.i(TAG, "emitInputText(): source=" + source + " text=" + text);
        JSObject payload = new JSObject();
        payload.put("text", text);
        notifyListeners("input", payload);
        clearImeEditText();
    }

    void emitHardwareKey(
        String key,
        String code,
        boolean ctrlKey,
        boolean altKey,
        boolean metaKey,
        boolean shiftKey
    ) {
        if (key == null || key.isEmpty()) {
            return;
        }

        Log.i(TAG, "emitHardwareKey(): key=" + key + " code=" + code);
        JSObject payload = new JSObject();
        payload.put("key", key);
        payload.put("code", code == null ? "" : code);
        payload.put("ctrlKey", ctrlKey);
        payload.put("altKey", altKey);
        payload.put("metaKey", metaKey);
        payload.put("shiftKey", shiftKey);
        notifyListeners("key", payload);
    }

    void flushPendingEditableBeforeEnter(String source) {
        if (imeEditText == null) {
            return;
        }
        Editable editable = imeEditText.getText();
        if (editable == null || editable.length() == 0 || isLineBreakOnly(editable)) {
            return;
        }
        dispatchInputLogicEvents(
            inputLogic.onFinishComposingText(editable.toString()),
            source
        );
    }

    private void emitImeEnterKey(String source) {
        Log.i(TAG, "emitImeEnterKey(): source=" + source);
        emitHardwareKey("Enter", "Enter", false, false, false, false);
    }

    private void emitImeShiftEnterKey(String source) {
        Log.i(TAG, "emitImeShiftEnterKey(): source=" + source);
        emitHardwareKey("Enter", "Enter", false, false, false, true);
    }

    private boolean isLineBreakOnly(CharSequence text) {
        if (text == null || text.length() == 0) {
            return false;
        }
        for (int index = 0; index < text.length(); index += 1) {
            char ch = text.charAt(index);
            if (ch != '\n' && ch != '\r') {
                return false;
            }
        }
        return true;
    }

    static String mapHardwareKeyEventToKey(int keyCode, KeyEvent event) {
        return mapHardwareKeyToKey(
            keyCode,
            event != null && event.isCtrlPressed(),
            event != null && event.isAltPressed(),
            event != null && event.isShiftPressed()
        );
    }

    static String mapHardwareKeyEventToCode(int keyCode, KeyEvent event) {
        return mapHardwareKeyToCode(
            keyCode,
            event != null && event.isCtrlPressed(),
            event != null && event.isAltPressed()
        );
    }

    static String mapHardwareKeyToKey(int keyCode, boolean ctrlPressed, boolean altPressed, boolean shiftPressed) {
        SpecialKeySpec special = SPECIAL_KEY_SPEC_TABLE.get(keyCode);
        if (special != null) {
            return special.key;
        }
        if (!ctrlPressed && !altPressed) {
            return null;
        }
        if (keyCode >= KeyEvent.KEYCODE_A && keyCode <= KeyEvent.KEYCODE_Z) {
            char base = (char) ('a' + (keyCode - KeyEvent.KEYCODE_A));
            return String.valueOf(shiftPressed ? Character.toUpperCase(base) : base);
        }
        ModifiedSymbolKeySpec symbol = MODIFIED_SYMBOL_KEY_SPEC_TABLE.get(keyCode);
        return symbol == null ? null : (shiftPressed ? symbol.shiftedKey : symbol.unshiftedKey);
    }

    static String mapHardwareKeyToCode(int keyCode, boolean ctrlPressed, boolean altPressed) {
        SpecialKeySpec special = SPECIAL_KEY_SPEC_TABLE.get(keyCode);
        if (special != null) {
            return special.code;
        }
        if (!ctrlPressed && !altPressed) {
            return null;
        }
        if (keyCode >= KeyEvent.KEYCODE_A && keyCode <= KeyEvent.KEYCODE_Z) {
            return "Key" + (char) ('A' + (keyCode - KeyEvent.KEYCODE_A));
        }
        ModifiedSymbolKeySpec symbol = MODIFIED_SYMBOL_KEY_SPEC_TABLE.get(keyCode);
        return symbol == null ? null : symbol.code;
    }

    static boolean isEnterEditorAction(int actionCode) {
        return ENTER_EDITOR_ACTION_SET.contains(actionCode);
    }

    private void dispatchInputLogicEvents(List<ImeAnchorInputLogic.Event> events, String source) {
        for (ImeAnchorInputLogic.Event event : events) {
            if (event.type == ImeAnchorInputLogic.EventType.EMIT_INPUT && event.text != null && !event.text.isEmpty()) {
                Log.i(TAG, "dispatchInputLogicEvents(): source=" + source + " emitInput=" + event.text);
                JSObject payload = new JSObject();
                payload.put("text", event.text);
                notifyListeners("input", payload);
                continue;
            }
            if (event.type == ImeAnchorInputLogic.EventType.EMIT_BACKSPACE && event.count > 0) {
                Log.i(TAG, "dispatchInputLogicEvents(): source=" + source + " emitBackspace=" + event.count);
                JSObject payload = new JSObject();
                payload.put("count", event.count);
                notifyListeners("backspace", payload);
                continue;
            }
            if (event.type == ImeAnchorInputLogic.EventType.CLEAR_EDITABLE) {
                Log.i(TAG, "dispatchInputLogicEvents(): source=" + source + " clearEditable");
                clearImeEditText();
            }
        }
    }

    private boolean hasComposingText(Editable editable) {
        if (!(editable instanceof Spannable)) {
            return false;
        }
        Spannable spannable = editable;
        return BaseInputConnectionCompat.getComposingSpanStart(spannable) >= 0
            || BaseInputConnectionCompat.getComposingSpanEnd(spannable) >= 0;
    }

    private void requestFocusAndShowKeyboard() {
        if (imeEditText == null) {
            Log.w(TAG, "requestFocusAndShowKeyboard(): imeEditText is null");
            return;
        }

        if (getBridge() != null && getBridge().getWebView() != null) {
            View webView = getBridge().getWebView();
            Log.i(TAG, "requestFocusAndShowKeyboard(): clearing webview focus hasFocus=" + webView.hasFocus());
            webView.clearFocus();
        }

        imeEditText.requestFocusFromTouch();
        boolean focusGranted = imeEditText.requestFocus();
        imeEditText.setSelection(imeEditText.getText() == null ? 0 : imeEditText.getText().length());
        imeEditText.bringToFront();
        imeEditText.requestRectangleOnScreen(
            new Rect(0, 0, Math.max(1, imeEditText.getWidth()), Math.max(1, imeEditText.getHeight())),
            false
        );
        Log.i(
            TAG,
            "requestFocusAndShowKeyboard(): focusGranted=" + focusGranted
                + " hasFocus=" + imeEditText.hasFocus()
                + " windowFocus=" + imeEditText.hasWindowFocus()
                + " attached=" + imeEditText.isAttachedToWindow()
                + " token=" + (imeEditText.getWindowToken() != null)
        );
        imeEditText.postDelayed(() -> showKeyboardWithStableInput("initial"), 48);
        Log.i(TAG, "requestFocusAndShowKeyboard(): stable toggle show scheduled without repeat guards");
    }

    private void hideKeyboard() {
        if (imeEditText == null) {
            Log.w(TAG, "hideKeyboard(): imeEditText is null");
            return;
        }
        InputMethodManager imm =
            (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm != null) {
            boolean hidden = imm.hideSoftInputFromWindow(imeEditText.getWindowToken(), 0);
            Log.i(TAG, "hideKeyboard(): hidden=" + hidden + " token=" + (imeEditText.getWindowToken() != null));
        } else {
            Log.w(TAG, "hideKeyboard(): InputMethodManager is null");
        }
    }

    private void showKeyboardWithStableInput(String reason) {
        if (imeEditText == null || !pendingShowRequest) {
            Log.i(TAG, "showKeyboardWithStableInput(" + reason + "): skip pending=" + pendingShowRequest);
            return;
        }

        if (!imeEditText.hasWindowFocus()) {
            Log.i(TAG, "showKeyboardWithStableInput(" + reason + "): waiting for window focus");
            imeEditText.postDelayed(() -> showKeyboardWithStableInput(reason), 32);
            return;
        }

        if (touchFocusCoordinator.deferIfTouchInProgress()) {
            Log.i(TAG, "showKeyboardWithStableInput(" + reason + "): deferred during active touch");
            return;
        }

        if (!imeEditText.hasFocus()) {
            imeEditText.requestFocusFromTouch();
            imeEditText.requestFocus();
        }
        imeEditText.setSelection(imeEditText.getText() == null ? 0 : imeEditText.getText().length());
        InputMethodManager imm =
            (InputMethodManager) getContext().getSystemService(Context.INPUT_METHOD_SERVICE);
        if (imm == null) {
            Log.w(TAG, "showKeyboardWithStableInput(" + reason + "): InputMethodManager is null");
            return;
        }

        Log.i(
            TAG,
            "showKeyboardWithStableInput(" + reason + "): directShow"
                + " hasFocus=" + imeEditText.hasFocus()
                + " windowFocus=" + imeEditText.hasWindowFocus()
                + " token=" + (imeEditText.getWindowToken() != null)
        );
        mainHandler.postDelayed(() -> {
            if (imeEditText == null || !pendingShowRequest || !imeEditText.hasWindowFocus()) {
                return;
            }
            if (touchFocusCoordinator.deferIfTouchInProgress()) {
                Log.i(TAG, "showKeyboardWithStableInput(" + reason + "): delayed show deferred during active touch");
                return;
            }
            if (!imeEditText.hasFocus()) {
                imeEditText.requestFocusFromTouch();
                imeEditText.requestFocus();
            }
            imeEditText.bringToFront();
            imeEditText.requestRectangleOnScreen(
                new Rect(0, 0, Math.max(1, imeEditText.getWidth()), Math.max(1, imeEditText.getHeight())),
                false
            );
            boolean shown = imm.showSoftInput(imeEditText, InputMethodManager.SHOW_IMPLICIT);
            Log.i(
                TAG,
                "showKeyboardWithStableInput(" + reason + "): shown=" + shown
                    + " hasFocus=" + imeEditText.hasFocus()
                    + " windowFocus=" + imeEditText.hasWindowFocus()
                    + " token=" + (imeEditText.getWindowToken() != null)
            );
        }, 160);
    }

    private JSObject buildState(String source) {
        JSObject state = new JSObject();
        state.put("source", source);
        state.put("pendingShowRequest", pendingShowRequest);
        state.put("keyboardVisible", lastKeyboardVisible);
        state.put("keyboardHeight", lastKeyboardHeight);
        state.put("hasAnchor", imeEditText != null);
        state.put("hasFocus", imeEditText != null && imeEditText.hasFocus());
        state.put("hasWindowFocus", imeEditText != null && imeEditText.hasWindowFocus());
        state.put("isAttached", imeEditText != null && imeEditText.isAttachedToWindow());
        state.put("hasWindowToken", imeEditText != null && imeEditText.getWindowToken() != null);
        state.put("inputEnabled", imeEditText != null && imeEditText.isEnabled());
        state.put("textLength", imeEditText != null && imeEditText.getText() != null ? imeEditText.getText().length() : 0);
        return state;
    }

    private int dpToPx(int dp) {
        return Math.round(
            TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                dp,
                getContext().getResources().getDisplayMetrics()
            )
        );
    }

    private static class ImeAnchorEditText extends AppCompatEditText {
        private ImeAnchorPlugin plugin;

        ImeAnchorEditText(Context context) {
            super(context);
        }

        void setPlugin(ImeAnchorPlugin plugin) {
            this.plugin = plugin;
        }

        @Override
        public boolean dispatchTouchEvent(MotionEvent event) {
            return false;
        }

        @Override
        public boolean onKeyDown(int keyCode, KeyEvent event) {
            if (plugin != null) {
                String key = mapHardwareKeyEventToKey(keyCode, event);
                if (key != null) {
                    plugin.emitHardwareKey(
                        key,
                        mapHardwareKeyEventToCode(keyCode, event),
                        event.isCtrlPressed(),
                        event.isAltPressed(),
                        event.isMetaPressed(),
                        event.isShiftPressed()
                    );
                    return true;
                }
            }
            return super.onKeyDown(keyCode, event);
        }

        @Override
        public void onEditorAction(int actionCode) {
            if (plugin != null && isEnterEditorAction(actionCode)) {
                plugin.flushPendingEditableBeforeEnter("onEditorAction");
                plugin.emitImeEnterKey("onEditorAction");
                plugin.clearImeEditText();
                return;
            }
            super.onEditorAction(actionCode);
        }

        @Override
        public InputConnection onCreateInputConnection(EditorInfo outAttrs) {
            Log.i(TAG, "onCreateInputConnection()");
            InputConnection target = super.onCreateInputConnection(outAttrs);
            if (target == null) {
                Log.w(TAG, "onCreateInputConnection(): target is null");
                return null;
            }

            return new InputConnectionWrapper(target, true) {
                @Override
                public boolean deleteSurroundingText(int beforeLength, int afterLength) {
                    Editable editable = getText();
                    if (plugin != null && beforeLength > 0 && afterLength == 0 && (editable == null || editable.length() == 0)) {
                        plugin.emitBackspace(beforeLength);
                        return true;
                    }
                    return super.deleteSurroundingText(beforeLength, afterLength);
                }

                @Override
                public boolean sendKeyEvent(KeyEvent event) {
                    if (plugin != null && event != null) {
                        int keyCode = event.getKeyCode();
                        if (keyCode == KeyEvent.KEYCODE_ENTER || keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER) {
                            if (event.getAction() == KeyEvent.ACTION_DOWN) {
                                plugin.flushPendingEditableBeforeEnter("sendKeyEvent");
                                plugin.emitHardwareKey(
                                    "Enter",
                                    mapHardwareKeyEventToCode(keyCode, event),
                                    event.isCtrlPressed(),
                                    event.isAltPressed(),
                                    event.isMetaPressed(),
                                    event.isShiftPressed()
                                );
                                plugin.clearImeEditText();
                            }
                            return true;
                        }
                        if (event.getAction() == KeyEvent.ACTION_DOWN && keyCode == KeyEvent.KEYCODE_DEL) {
                            Editable editable = getText();
                            if (editable == null || editable.length() == 0) {
                                plugin.emitBackspace(1);
                                return true;
                            }
                        }
                    }
                    return super.sendKeyEvent(event);
                }

                @Override
                public boolean commitText(CharSequence text, int newCursorPosition) {
                    if (plugin != null) {
                        if (!plugin.pasteInProgress && plugin.isLineBreakOnly(text)) {
                            plugin.emitImeShiftEnterKey("commitText");
                            plugin.clearImeEditText();
                            return true;
                        }
                        plugin.suppressFrameworkEditableDispatch = true;
                        boolean handled;
                        try {
                            handled = super.commitText(text, newCursorPosition);
                        } finally {
                            plugin.suppressFrameworkEditableDispatch = false;
                        }
                        plugin.dispatchInputLogicEvents(
                            plugin.inputLogic.onCommitText(text == null ? "" : text.toString()),
                            "commitText"
                        );
                        return handled;
                    }
                    return super.commitText(text, newCursorPosition);
                }

                @Override
                public boolean finishComposingText() {
                    if (plugin != null) {
                        Editable editable = getText();
                        if (!plugin.pasteInProgress && plugin.isLineBreakOnly(editable)) {
                            plugin.emitImeShiftEnterKey("finishComposingText");
                            plugin.clearImeEditText();
                            return true;
                        }
                        plugin.suppressFrameworkEditableDispatch = true;
                        boolean handled;
                        try {
                            handled = super.finishComposingText();
                        } finally {
                            plugin.suppressFrameworkEditableDispatch = false;
                        }
                        Editable currentEditable = getText();
                        plugin.dispatchInputLogicEvents(
                            plugin.inputLogic.onFinishComposingText(currentEditable == null ? "" : currentEditable.toString()),
                            "finishComposingText"
                        );
                        return handled;
                    }
                    return super.finishComposingText();
                }

                @Override
                public boolean performEditorAction(int actionCode) {
                    if (plugin != null && isEnterEditorAction(actionCode)) {
                        plugin.flushPendingEditableBeforeEnter("performEditorAction");
                        plugin.emitImeEnterKey("performEditorAction");
                        plugin.clearImeEditText();
                        return true;
                    }
                    return super.performEditorAction(actionCode);
                }
            };
        }

        @Override
        public boolean onTextContextMenuItem(int id) {
            if (plugin == null || (id != android.R.id.paste && id != android.R.id.pasteAsPlainText)) {
                return super.onTextContextMenuItem(id);
            }
            plugin.pasteInProgress = true;
            try {
                return super.onTextContextMenuItem(id);
            } finally {
                plugin.pasteInProgress = false;
            }
        }

        @Override
        public void onWindowFocusChanged(boolean hasWindowFocus) {
            super.onWindowFocusChanged(hasWindowFocus);
            if (hasWindowFocus && plugin != null && plugin.pendingShowRequest) {
                Log.i(TAG, "ImeAnchorEditText.onWindowFocusChanged(): scheduling show");
                post(() -> plugin.showKeyboardWithStableInput("window-focus"));
            }
        }
    }

    private static class BaseInputConnectionCompat {
        static int getComposingSpanStart(Spannable text) {
            return android.view.inputmethod.BaseInputConnection.getComposingSpanStart(text);
        }

        static int getComposingSpanEnd(Spannable text) {
            return android.view.inputmethod.BaseInputConnection.getComposingSpanEnd(text);
        }
    }
}
