package com.zterm.android;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Path;
import android.graphics.Rect;
import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.os.PowerManager;
import android.util.Base64;
import android.util.Log;
import android.view.Display;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;
import java.io.ByteArrayOutputStream;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Tier 0 dumb PEP AccessibilityService for remote gestures, global navigation
 * actions, text commit, bounded UI node tree export, and API 30+ screenshots.
 */
public class AndroidControlAccessibilityService extends AccessibilityService {
    private static final String TAG = "ZTermControlA11y";
    private static final Executor SCREENSHOT_EXECUTOR = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "zterm-a11y-shot");
        t.setDaemon(true);
        return t;
    });

    private static final Map<String, Integer> GLOBAL_ACTION_TABLE;

    static {
        Map<String, Integer> table = new LinkedHashMap<>();
        table.put("back", GLOBAL_ACTION_BACK);
        table.put("home", GLOBAL_ACTION_HOME);
        table.put("recents", GLOBAL_ACTION_RECENTS);
        table.put("notifications", GLOBAL_ACTION_NOTIFICATIONS);
        table.put("quick-settings", GLOBAL_ACTION_QUICK_SETTINGS);
        table.put("power", GLOBAL_ACTION_POWER_DIALOG);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            table.put("lock", GLOBAL_ACTION_LOCK_SCREEN);
        }
        GLOBAL_ACTION_TABLE = Collections.unmodifiableMap(table);
    }

    private static volatile AndroidControlAccessibilityService activeInstance = null;

    static boolean isServiceActive() {
        return activeInstance != null;
    }

    static AndroidControlAccessibilityService getActiveInstance() {
        return activeInstance;
    }

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        activeInstance = this;
        Log.i(TAG, "AndroidControlAccessibilityService connected");
        AndroidDaemonHostService.notifyExternalStatusChanged();
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // Dumb PEP: no background state accumulation.
    }

    @Override
    public void onInterrupt() {
        // Required override; no-op.
    }

    @Override
    public void onDestroy() {
        if (activeInstance == this) {
            activeInstance = null;
        }
        AndroidDaemonHostService.notifyExternalStatusChanged();
        super.onDestroy();
    }

    boolean dispatchTap(float x, float y, long durationMs) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            return false;
        }
        Path path = new Path();
        path.moveTo(x, y);
        long dur = Math.max(20L, Math.min(2_000L, durationMs));
        GestureDescription.StrokeDescription stroke = new GestureDescription.StrokeDescription(path, 0L, dur);
        GestureDescription gesture = new GestureDescription.Builder().addStroke(stroke).build();
        return dispatchGesture(gesture, null, null);
    }

    boolean dispatchSwipe(float startX, float startY, float endX, float endY, long durationMs) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            return false;
        }
        Path path = new Path();
        path.moveTo(startX, startY);
        path.lineTo(endX, endY);
        long dur = Math.max(40L, Math.min(3_000L, durationMs));
        GestureDescription.StrokeDescription stroke = new GestureDescription.StrokeDescription(path, 0L, dur);
        GestureDescription gesture = new GestureDescription.Builder().addStroke(stroke).build();
        return dispatchGesture(gesture, null, null);
    }

    boolean dispatchPinch(float centerX, float centerY, float startDistance, float endDistance, long durationMs) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N) {
            return false;
        }
        float halfStart = Math.max(10f, startDistance / 2f);
        float halfEnd = Math.max(10f, endDistance / 2f);
        long dur = Math.max(80L, Math.min(2_000L, durationMs));
        Path p1 = new Path();
        p1.moveTo(centerX - halfStart, centerY);
        p1.lineTo(centerX - halfEnd, centerY);
        Path p2 = new Path();
        p2.moveTo(centerX + halfStart, centerY);
        p2.lineTo(centerX + halfEnd, centerY);
        GestureDescription gesture = new GestureDescription.Builder()
            .addStroke(new GestureDescription.StrokeDescription(p1, 0L, dur))
            .addStroke(new GestureDescription.StrokeDescription(p2, 0L, dur))
            .build();
        return dispatchGesture(gesture, null, null);
    }

    static boolean performAndroidAction(String rawAction, Context context) {
        if (rawAction == null || rawAction.trim().isEmpty()) {
            return false;
        }
        String action = rawAction.trim().toLowerCase(Locale.ROOT);
        if ("wake".equals(action)) {
            if (context == null) {
                return false;
            }
            try {
                PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
                if (pm == null) {
                    return false;
                }
                @SuppressWarnings("deprecation")
                PowerManager.WakeLock wl = pm.newWakeLock(
                    PowerManager.SCREEN_DIM_WAKE_LOCK | PowerManager.ACQUIRE_CAUSES_WAKEUP,
                    "zterm:remote-wake"
                );
                wl.setReferenceCounted(false);
                wl.acquire(3_000L);
                return true;
            } catch (Throwable error) {
                Log.w(TAG, "Failed to wake screen via PowerManager: " + error.getMessage());
                return false;
            }
        }
        if ("volume-up".equals(action) || "volume-down".equals(action)) {
            if (context == null) {
                return false;
            }
            AudioManager am = (AudioManager) context.getSystemService(Context.AUDIO_SERVICE);
            if (am == null) {
                return false;
            }
            int direction = "volume-up".equals(action) ? AudioManager.ADJUST_RAISE : AudioManager.ADJUST_LOWER;
            am.adjustStreamVolume(AudioManager.STREAM_MUSIC, direction, AudioManager.FLAG_SHOW_UI);
            return true;
        }
        AndroidControlAccessibilityService svc = activeInstance;
        if (svc == null) {
            return false;
        }
        Integer globalAction = GLOBAL_ACTION_TABLE.get(action);
        if (globalAction == null) {
            return false;
        }
        return svc.performGlobalAction(globalAction);
    }

    boolean dispatchPatternPath(List<float[]> points, long totalDurationMs) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.N || points == null || points.size() < 2) {
            return false;
        }
        Path path = new Path();
        float[] first = points.get(0);
        path.moveTo(first[0], first[1]);
        for (int i = 1; i < points.size(); i++) {
            float[] pt = points.get(i);
            path.lineTo(pt[0], pt[1]);
        }
        long dur = Math.max(120L, Math.min(3_000L, totalDurationMs));
        GestureDescription.StrokeDescription stroke = new GestureDescription.StrokeDescription(path, 0L, dur);
        GestureDescription gesture = new GestureDescription.Builder().addStroke(stroke).build();
        return dispatchGesture(gesture, null, null);
    }

    boolean isInputMethodWindowVisible() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.LOLLIPOP) {
            return false;
        }
        try {
            List<AccessibilityWindowInfo> windows = getWindows();
            if (windows == null) {
                return false;
            }
            for (AccessibilityWindowInfo win : windows) {
                if (win != null && win.getType() == AccessibilityWindowInfo.TYPE_INPUT_METHOD) {
                    return true;
                }
            }
        } catch (Throwable ignored) {
        }
        return false;
    }

    JSONObject attemptAccessibilityUnlock(
        String rawMethod,
        String secret,
        JSONArray patternPath,
        int displayW,
        int displayH
    ) throws JSONException {
        JSONObject out = new JSONObject();
        String method = rawMethod == null ? "pin" : rawMethod.trim().toLowerCase(Locale.ROOT);
        int w = displayW > 0 ? displayW : 1080;
        int h = displayH > 0 ? displayH : 2400;

        performAndroidAction("wake", getApplicationContext());
        sleepQuietly(180L);
        dispatchSwipe(w * 0.5f, h * 0.84f, w * 0.5f, h * 0.22f, 320L);
        sleepQuietly(450L);

        if ("swipe".equals(method)) {
            return out.put("ok", true).put("method", "swipe");
        }
        if ("pattern".equals(method)) {
            if (patternPath == null || patternPath.length() < 2) {
                return out.put("ok", false).put("error", "invalid_pattern");
            }
            java.util.ArrayList<float[]> pts = new java.util.ArrayList<>(patternPath.length());
            float gridLeft = w * 0.20f;
            float gridTop = h * 0.48f;
            float gridStepX = w * 0.30f;
            float gridStepY = w * 0.30f;
            for (int i = 0; i < patternPath.length(); i++) {
                int idx = patternPath.optInt(i, -1);
                if (idx < 0 || idx > 8) {
                    continue;
                }
                int row = idx / 3;
                int col = idx % 3;
                pts.add(new float[]{gridLeft + col * gridStepX, gridTop + row * gridStepY});
            }
            boolean ok = dispatchPatternPath(pts, Math.max(400L, pts.size() * 140L));
            return out.put("ok", ok).put("method", "pattern");
        }
        if ("pin".equals(method)) {
            if (secret == null || secret.isEmpty()) {
                return out.put("ok", false).put("error", "missing_secret");
            }
            boolean allClicked = true;
            for (int i = 0; i < secret.length(); i++) {
                String digit = String.valueOf(secret.charAt(i));
                if (!clickNodeByExactLabel(digit)) {
                    allClicked = false;
                    break;
                }
                sleepQuietly(70L);
            }
            if (!allClicked) {
                allClicked = setTextOnEditableNode(secret);
            }
            if (allClicked) {
                sleepQuietly(80L);
                clickEnterOrConfirmNode();
            }
            return out.put("ok", allClicked).put("method", "pin");
        }
        if ("password".equals(method)) {
            if (secret == null || secret.isEmpty()) {
                return out.put("ok", false).put("error", "missing_secret");
            }
            boolean setOk = setTextOnEditableNode(secret);
            if (setOk) {
                sleepQuietly(80L);
                clickEnterOrConfirmNode();
            }
            return out.put("ok", setOk).put("method", "password");
        }
        return out.put("ok", false).put("error", "unsupported_unlock_method");
    }

    private boolean clickNodeByExactLabel(String label) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) {
            return false;
        }
        try {
            return clickNodeByLabelRecursive(root, label, 0);
        } finally {
            root.recycle();
        }
    }

    private boolean clickNodeByLabelRecursive(AccessibilityNodeInfo node, String label, int depth) {
        if (node == null || depth > 14) {
            return false;
        }
        CharSequence t = node.getText();
        CharSequence d = node.getContentDescription();
        boolean matches = (t != null && label.equals(t.toString().trim()))
            || (d != null && label.equals(d.toString().trim()));
        if (matches && node.isClickable() && node.performAction(AccessibilityNodeInfo.ACTION_CLICK)) {
            return true;
        }
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) {
                continue;
            }
            try {
                if (clickNodeByLabelRecursive(child, label, depth + 1)) {
                    return true;
                }
            } finally {
                child.recycle();
            }
        }
        return false;
    }

    private boolean setTextOnEditableNode(String secret) {
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) {
            return false;
        }
        try {
            AccessibilityNodeInfo target = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (target == null) {
                target = findEditableRecursive(root, 0);
            }
            if (target == null) {
                return false;
            }
            try {
                Bundle args = new Bundle();
                args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, secret);
                boolean ok = target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
                if (ok && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    target.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId());
                }
                return ok;
            } finally {
                target.recycle();
            }
        } finally {
            root.recycle();
        }
    }

    private AccessibilityNodeInfo findEditableRecursive(AccessibilityNodeInfo node, int depth) {
        if (node == null || depth > 12) {
            return null;
        }
        if (node.isEditable()) {
            return AccessibilityNodeInfo.obtain(node);
        }
        for (int i = 0; i < node.getChildCount(); i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) {
                continue;
            }
            try {
                AccessibilityNodeInfo found = findEditableRecursive(child, depth + 1);
                if (found != null) {
                    return found;
                }
            } finally {
                child.recycle();
            }
        }
        return null;
    }

    private void clickEnterOrConfirmNode() {
        String[] labels = new String[]{"OK", "Enter", "Done", "Unlock", "确认", "确定", "完成", "解锁"};
        for (String label : labels) {
            if (clickNodeByExactLabel(label)) {
                return;
            }
        }
    }

    private static void sleepQuietly(long ms) {
        try {
            Thread.sleep(ms);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        }
    }

    boolean commitTextToFocusedNode(String text) {
        if (text == null) {
            return false;
        }
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) {
            return false;
        }
        try {
            AccessibilityNodeInfo focused = root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
            if (focused == null) {
                return false;
            }
            try {
                Bundle args = new Bundle();
                CharSequence existing = focused.getText();
                String merged = (existing != null && !focused.isShowingHintText() ? existing.toString() : "") + text;
                args.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, merged);
                return focused.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args);
            } finally {
                focused.recycle();
            }
        } finally {
            root.recycle();
        }
    }

    JSONObject dumpUiTree(int maxDepth, int maxNodes) throws JSONException {
        int depthLimit = Math.max(1, Math.min(12, maxDepth));
        int nodeLimit = Math.max(1, Math.min(500, maxNodes));
        AccessibilityNodeInfo root = getRootInActiveWindow();
        if (root == null) {
            JSONObject empty = new JSONObject();
            empty.put("platform", "android");
            empty.put("nodeCount", 0);
            empty.put("root", JSONObject.NULL);
            return empty;
        }
        try {
            AtomicInteger count = new AtomicInteger(0);
            JSONObject serialized = serializeNode(root, 0, depthLimit, nodeLimit, count);
            JSONObject result = new JSONObject();
            result.put("platform", "android");
            result.put("nodeCount", count.get());
            result.put("root", serialized != null ? serialized : JSONObject.NULL);
            return result;
        } finally {
            root.recycle();
        }
    }

    private JSONObject serializeNode(
        AccessibilityNodeInfo node,
        int depth,
        int maxDepth,
        int maxNodes,
        AtomicInteger counter
    ) throws JSONException {
        if (node == null || depth > maxDepth || counter.get() >= maxNodes) {
            return null;
        }
        counter.incrementAndGet();
        JSONObject obj = new JSONObject();
        Rect bounds = new Rect();
        node.getBoundsInScreen(bounds);
        obj.put("role", safeStr(node.getClassName()));
        obj.put("text", safeStr(node.getText()));
        obj.put("contentDescription", safeStr(node.getContentDescription()));
        obj.put("resourceId", safeStr(node.getViewIdResourceName()));
        obj.put("packageName", safeStr(node.getPackageName()));
        obj.put("clickable", node.isClickable());
        obj.put("editable", node.isEditable());
        obj.put("focused", node.isFocused());
        obj.put("enabled", node.isEnabled());
        JSONObject b = new JSONObject();
        b.put("x", bounds.left);
        b.put("y", bounds.top);
        b.put("width", Math.max(0, bounds.width()));
        b.put("height", Math.max(0, bounds.height()));
        obj.put("bounds", b);

        JSONArray children = new JSONArray();
        int childCount = node.getChildCount();
        for (int i = 0; i < childCount && counter.get() < maxNodes; i++) {
            AccessibilityNodeInfo child = node.getChild(i);
            if (child == null) {
                continue;
            }
            try {
                JSONObject childJson = serializeNode(child, depth + 1, maxDepth, maxNodes, counter);
                if (childJson != null) {
                    children.put(childJson);
                }
            } finally {
                child.recycle();
            }
        }
        if (children.length() > 0) {
            obj.put("children", children);
        }
        return obj;
    }

    JSONObject captureScreenshotJson(int maxEdge, String format, int quality) throws JSONException {
        JSONObject resp = new JSONObject();
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            resp.put("ok", false);
            resp.put("error", "accessibility_screenshot_requires_api_30");
            return resp;
        }
        int clampedEdge = Math.max(240, Math.min(2560, maxEdge));
        int clampedQuality = Math.max(20, Math.min(95, quality));
        boolean usePng = "png".equalsIgnoreCase(format);

        CountDownLatch latch = new CountDownLatch(1);
        AtomicReference<JSONObject> out = new AtomicReference<>();
        takeScreenshot(Display.DEFAULT_DISPLAY, SCREENSHOT_EXECUTOR, new TakeScreenshotCallback() {
            @Override
            public void onSuccess(ScreenshotResult screenshot) {
                try {
                    Bitmap hw = Bitmap.wrapHardwareBuffer(
                        screenshot.getHardwareBuffer(),
                        screenshot.getColorSpace()
                    );
                    screenshot.getHardwareBuffer().close();
                    if (hw == null) {
                        JSONObject err = new JSONObject();
                        err.put("ok", false);
                        err.put("error", "screenshot_bitmap_null");
                        out.set(err);
                        return;
                    }
                    Bitmap sw = hw.copy(Bitmap.Config.ARGB_8888, false);
                    hw.recycle();
                    Bitmap scaled = scaleDownIfNeeded(sw, clampedEdge);
                    if (scaled != sw) {
                        sw.recycle();
                    }
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    scaled.compress(
                        usePng ? Bitmap.CompressFormat.PNG : Bitmap.CompressFormat.JPEG,
                        clampedQuality,
                        baos
                    );
                    int w = scaled.getWidth();
                    int h = scaled.getHeight();
                    scaled.recycle();
                    JSONObject ok = new JSONObject();
                    ok.put("ok", true);
                    ok.put("format", usePng ? "png" : "jpeg");
                    ok.put("width", w);
                    ok.put("height", h);
                    ok.put("secureSurfaceBlocked", false);
                    ok.put("dataBase64", Base64.encodeToString(baos.toByteArray(), Base64.NO_WRAP));
                    out.set(ok);
                } catch (Throwable error) {
                    JSONObject err = new JSONObject();
                    try {
                        err.put("ok", false);
                        err.put("error", "screenshot_encode_failed");
                    } catch (JSONException ignored) {
                    }
                    out.set(err);
                } finally {
                    latch.countDown();
                }
            }

            @Override
            public void onFailure(int errorCode) {
                JSONObject err = new JSONObject();
                try {
                    err.put("ok", false);
                    err.put("error", errorCode == ERROR_TAKE_SCREENSHOT_SECURE_WINDOW
                        ? "secure_surface_blocked"
                        : "screenshot_failed_" + errorCode);
                    if (errorCode == ERROR_TAKE_SCREENSHOT_SECURE_WINDOW) {
                        err.put("secureSurfaceBlocked", true);
                    }
                } catch (JSONException ignored) {
                }
                out.set(err);
                latch.countDown();
            }
        });

        try {
            if (!latch.await(5, TimeUnit.SECONDS)) {
                resp.put("ok", false);
                resp.put("error", "screenshot_timeout");
                return resp;
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            resp.put("ok", false);
            resp.put("error", "screenshot_interrupted");
            return resp;
        }
        return out.get() != null ? out.get() : resp.put("ok", false).put("error", "screenshot_empty");
    }

    private static Bitmap scaleDownIfNeeded(Bitmap src, int maxEdge) {
        int w = src.getWidth();
        int h = src.getHeight();
        int longest = Math.max(w, h);
        if (longest <= maxEdge || longest <= 0) {
            return src;
        }
        float scale = (float) maxEdge / (float) longest;
        int tw = Math.max(1, Math.round(w * scale));
        int th = Math.max(1, Math.round(h * scale));
        return Bitmap.createScaledBitmap(src, tw, th, true);
    }

    private static String safeStr(CharSequence cs) {
        return cs == null ? "" : cs.toString();
    }
}
