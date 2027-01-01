package com.zterm.android;

import android.app.PictureInPictureParams;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Rect;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.util.Rational;
import android.view.InputDevice;
import android.view.KeyEvent;
import android.view.MotionEvent;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.WebSettings;
import android.webkit.WebView;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.core.view.WindowInsetsControllerCompat;
import com.getcapacitor.BridgeActivity;
import java.util.Arrays;
import java.util.Collections;

/**
 * MainActivity - Capacitor main Activity
 */
public class MainActivity extends BridgeActivity {
    private static final String TAG = "ZTermMainActivity";
    private static final String PREFS_NAME = "zterm_webview_cache_version";
    private static final String PREF_VERSION_CODE = "versionCode";
    private boolean webViewCacheUpgradePending;
    private int nativeSafeTopPx = 0;
    private int nativeImeBottomPx = 0;
    private boolean remoteWindowPipEligible = false;
    private int pipAspectWidth = 16;
    private int pipAspectHeight = 9;
    private volatile boolean gamepadCaptureActive = false;
    private boolean loggedFirstGamepadKey = false;
    private boolean loggedFirstGamepadMotion = false;
    private int nativeGamepadButtons = 0;
    private int nativeLeftTrigger = 0;
    private int nativeRightTrigger = 0;
    private int nativeThumbLx = 0;
    private int nativeThumbLy = 0;
    private int nativeThumbRx = 0;
    private int nativeThumbRy = 0;
    private volatile boolean immersiveBarsActive = false;
    private volatile boolean remoteAndroidGestureCaptureActive = false;
    private OnBackPressedCallback remoteAndroidBackCallback;


    @Override
    public void onCreate(Bundle savedInstanceState) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            setRecentsScreenshotEnabled(false);
        }
        // 默认固定竖屏锁定：不管手机处于什么姿势都不做横竖屏自动切换；
        // 方向切换只由客户端角落转换按钮（ScreenOrientationPlugin.setOrientation）触发
        setRequestedOrientation(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT);
        webViewCacheUpgradePending = clearWebViewAssetCacheAfterUpgrade();
        registerPlugin(ImeAnchorPlugin.class);
        registerPlugin(AppUpdatePlugin.class);
        registerPlugin(DeviceClipboardPlugin.class);
        registerPlugin(DebugInputPlugin.class);
        registerPlugin(PickedImageUriPlugin.class);
        registerPlugin(StoragePermissionPlugin.class);
        registerPlugin(AndroidConnectionServicePlugin.class);
        registerPlugin(AndroidDaemonHostPlugin.class);
        registerPlugin(DagpipeCorePlugin.class);
        registerPlugin(ScreenOrientationPlugin.class);
        registerPlugin(NetworkIdentityPlugin.class);
        registerPlugin(VirtualMicAudioPlugin.class);
        registerPlugin(RemoteWindowPipPlugin.class);
        registerPlugin(ShareIntentPlugin.class);
        super.onCreate(savedInstanceState);
        Log.i(TAG, "onCreate()");
        AndroidDaemonHostService.startIfPreviouslyEnabled(this);
        Window window = getWindow();
        if (window != null) {
            window.setBackgroundDrawable(new ColorDrawable(0xFF1E1E1E));
            window.setNavigationBarColor(0xFF0B0F17);
            window.setStatusBarColor(0xFF0B0F17);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                window.setNavigationBarContrastEnforced(false);
            }
            WindowInsetsControllerCompat controller = WindowCompat.getInsetsController(window, window.getDecorView());
            if (controller != null) {
                controller.setAppearanceLightNavigationBars(false);
                controller.setAppearanceLightStatusBars(false);
            }
        }
        if (getBridge() != null && getBridge().getWebView() != null) {
            final WebView wv = getBridge().getWebView();
            remoteAndroidBackCallback = new OnBackPressedCallback(false) {
                @Override
                public void handleOnBackPressed() {
                    if (getBridge() != null && getBridge().getWebView() != null) {
                        getBridge().getWebView().post(() ->
                            getBridge().getWebView().evaluateJavascript(
                                "if(window.__ztermNativeBridge&&window.__ztermNativeBridge.emitRemoteAndroidBack){window.__ztermNativeBridge.emitRemoteAndroidBack();}",
                                null
                            )
                        );
                    }
                }
            };
            getOnBackPressedDispatcher().addCallback(this, remoteAndroidBackCallback);
            wv.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> {
                if (remoteAndroidGestureCaptureActive) {
                    applyRemoteAndroidGestureExclusions(wv, true);
                }
            });
            if (webViewCacheUpgradePending) {
                wv.clearCache(true);
                wv.reload();
                webViewCacheUpgradePending = false;
                wv.postDelayed(() -> {
                    if (nativeSafeTopPx > 0) {
                        injectNativeSafeTopPx(wv, nativeSafeTopPx);
                    }
                }, 600L);
                wv.postDelayed(() -> {
                    if (nativeSafeTopPx > 0) {
                        injectNativeSafeTopPx(wv, nativeSafeTopPx);
                    }
                }, 1600L);
            }
            wv.addJavascriptInterface(new Object() {
                @JavascriptInterface
                public void setLight(final boolean isLight) {
                    runOnUiThread(() -> {
                        Window w = getWindow();
                        if (w == null) return;
                        int barColor = isLight ? 0xFFF0F2F4 : 0xFF0B0F17;
                        w.setBackgroundDrawable(new ColorDrawable(barColor));
                        w.setStatusBarColor(barColor);
                        w.setNavigationBarColor(barColor);
                        if (getBridge() != null && getBridge().getWebView() != null) {
                            WebView bridgeWv = getBridge().getWebView();
                            bridgeWv.setBackgroundColor(barColor);
                            if (bridgeWv.getParent() instanceof View) {
                                ((View) bridgeWv.getParent()).setBackgroundColor(barColor);
                            }
                        }
                        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, w.getDecorView());
                        if (c != null) {
                            c.setAppearanceLightStatusBars(isLight);
                            c.setAppearanceLightNavigationBars(isLight);
                        }
                    });
                }

                @JavascriptInterface
                public void setImmersive(final boolean immersive) {
                    immersiveBarsActive = immersive;
                    runOnUiThread(() -> {
                        Window w = getWindow();
                        if (w == null) return;
                        WindowCompat.setDecorFitsSystemWindows(w, !immersive);
                        WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, w.getDecorView());
                        if (c != null) {
                            if (immersive) {
                                c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                                c.hide(WindowInsetsCompat.Type.systemBars());
                            } else if (remoteAndroidGestureCaptureActive) {
                                c.show(WindowInsetsCompat.Type.statusBars());
                                c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                                c.hide(WindowInsetsCompat.Type.navigationBars());
                            } else {
                                c.show(WindowInsetsCompat.Type.systemBars());
                            }
                        }
                    });
                }

                @JavascriptInterface
                public void setRemoteAndroidGestureCapture(final boolean active) {
                    remoteAndroidGestureCaptureActive = active;
                    runOnUiThread(() -> {
                        if (remoteAndroidBackCallback != null) {
                            remoteAndroidBackCallback.setEnabled(active);
                        }
                        Window w = getWindow();
                        if (w != null && !immersiveBarsActive) {
                            WindowInsetsControllerCompat c = WindowCompat.getInsetsController(w, w.getDecorView());
                            if (c != null) {
                                if (active) {
                                    c.setSystemBarsBehavior(WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
                                    c.hide(WindowInsetsCompat.Type.navigationBars());
                                } else {
                                    c.show(WindowInsetsCompat.Type.navigationBars());
                                }
                            }
                        }
                        if (getBridge() != null && getBridge().getWebView() != null) {
                            applyRemoteAndroidGestureExclusions(getBridge().getWebView(), active);
                        }
                    });
                }
            }, "ZTermSystemBars");
            wv.addJavascriptInterface(new Object() {
                @JavascriptInterface
                public void setCaptureActive(final boolean active) {
                    gamepadCaptureActive = active;
                    Log.i(TAG, "ZTermGamepad.setCaptureActive(" + active + ")");
                    if (!active) {
                        nativeGamepadButtons = 0;
                        nativeLeftTrigger = 0;
                        nativeRightTrigger = 0;
                        nativeThumbLx = 0;
                        nativeThumbLy = 0;
                        nativeThumbRx = 0;
                        nativeThumbRy = 0;
                        loggedFirstGamepadKey = false;
                        loggedFirstGamepadMotion = false;
                    } else {
                        InputDevice connected = findConnectedGamepadDevice();
                        if (connected != null) {
                            Log.i(TAG, "ZTermGamepad initial connected device: " + connected.getName());
                            emitNativeGamepadState(connected);
                        }
                    }
                }
            }, "ZTermGamepad");
            wv.setOverScrollMode(View.OVER_SCROLL_NEVER);
            wv.setVerticalScrollBarEnabled(false);
            wv.setHorizontalScrollBarEnabled(false);
            WebSettings settings = wv.getSettings();
            settings.setSupportZoom(false);
            settings.setBuiltInZoomControls(false);
            settings.setDisplayZoomControls(false);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                // Do not waive renderer priority when the Activity is not
                // visible. Android/WebView repeatedly cached and collected this
                // renderer, which killed every same-document WebSocket and
                // forced a real reconnect even though the app process stayed
                // alive.
                wv.setRendererPriorityPolicy(
                    WebView.RENDERER_PRIORITY_IMPORTANT,
                    false
                );
            }
            // WebView 与父容器背景与深色主题一致：后台切前台或首帧重绘时绝不露白屏
            wv.setBackgroundColor(0xFF1E1E1E);
            if (wv.getParent() instanceof View) {
                ((View) wv.getParent()).setBackgroundColor(0xFF1E1E1E);
            }
            // Block Android WebView native long-press so its floating selection
            // ActionMode toolbar (全选 / 剪切 / 复制 / 分享) does NOT appear.
            // JS touch events are received in real-time BEFORE this listener
            // fires, so the 420ms JS long-press timer in copy-mode still runs
            // and shows our app-owned copy menu.
            wv.setLongClickable(true);
            wv.setOnLongClickListener(new View.OnLongClickListener() {
                @Override
                public boolean onLongClick(View v) {
                    return true;
                }
            });
            View decorView = getWindow() != null ? getWindow().getDecorView() : wv;
            ViewCompat.setOnApplyWindowInsetsListener(decorView, (v, windowInsets) -> {
                Insets sysBars = windowInsets.getInsets(
                    WindowInsetsCompat.Type.statusBars() | WindowInsetsCompat.Type.displayCutout());
                Insets imeInsets = windowInsets.getInsets(WindowInsetsCompat.Type.ime());
                float density = getResources().getDisplayMetrics().density;
                int topCssPx = density > 0f ? Math.round(sysBars.top / density) : 0;
                int imeCssPx = density > 0f ? Math.round(imeInsets.bottom / density) : 0;
                if (topCssPx != nativeSafeTopPx) {
                    nativeSafeTopPx = topCssPx;
                    injectNativeSafeTopPx(wv, topCssPx);
                }
                if (imeCssPx != nativeImeBottomPx) {
                    nativeImeBottomPx = imeCssPx;
                    injectNativeImeBottomPx(wv, imeCssPx);
                }
                return windowInsets;
            });
            ViewCompat.requestApplyInsets(decorView);
        }
    }

    private void applyRemoteAndroidGestureExclusions(View targetView, boolean active) {
        if (targetView == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) {
            return;
        }
        if (!active) {
            ViewCompat.setSystemGestureExclusionRects(targetView, Collections.emptyList());
            return;
        }
        int width = targetView.getWidth();
        int height = targetView.getHeight();
        if (width <= 0 || height <= 0) {
            return;
        }
        float density = getResources().getDisplayMetrics().density;
        int edgeWidthPx = Math.max(1, Math.round(48f * density));
        int maxBandHeightPx = Math.max(1, Math.min(height, Math.round(200f * density)));
        // Prioritize the lower-middle thumb swipe zone (45%–85% of viewport height).
        int bottom = Math.min(height, Math.round(height * 0.85f));
        int top = Math.max(0, bottom - maxBandHeightPx);
        Rect leftEdge = new Rect(0, top, Math.min(edgeWidthPx, width), bottom);
        Rect rightEdge = new Rect(Math.max(0, width - edgeWidthPx), top, width, bottom);
        ViewCompat.setSystemGestureExclusionRects(targetView, Arrays.asList(leftEdge, rightEdge));
    }

    private void injectNativeSafeTopPx(WebView wv, int topCssPx) {
        if (wv == null || topCssPx <= 0) {
            return;
        }
        String script = "window.__ztermNativeSafeTopPx=" + topCssPx
            + ";if(document.documentElement){document.documentElement.style.setProperty('--zterm-native-safe-top','"
            + topCssPx + "px');}"
            + "if(window.__ztermNativeBridge&&window.__ztermNativeBridge.emitSafeAreaChange){window.__ztermNativeBridge.emitSafeAreaChange(" + topCssPx + ");}";
        wv.post(() -> wv.evaluateJavascript(script, null));
    }

    private void injectNativeImeBottomPx(WebView wv, int imeBottomCssPx) {
        if (wv == null) {
            return;
        }
        int clamped = Math.max(0, imeBottomCssPx);
        String script = "window.__ztermNativeImeBottomPx=" + clamped
            + ";if(document.documentElement){document.documentElement.style.setProperty('--zterm-native-ime-bottom','"
            + clamped + "px');}"
            + "if(window.__ztermNativeBridge&&window.__ztermNativeBridge.emitImeInsetsChange){window.__ztermNativeBridge.emitImeInsetsChange(" + clamped + ");}";
        wv.post(() -> wv.evaluateJavascript(script, null));
    }

    private long readCurrentVersionCode() throws PackageManager.NameNotFoundException {
        PackageInfo packageInfo = getPackageManager().getPackageInfo(getPackageName(), 0);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return packageInfo.getLongVersionCode();
        }
        return packageInfo.versionCode;
    }

    private boolean clearWebViewAssetCacheAfterUpgrade() {
        try {
            long currentVersionCode = readCurrentVersionCode();
            SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            long lastVersionCode = prefs.getLong(PREF_VERSION_CODE, -1L);
            if (lastVersionCode == currentVersionCode) {
                return false;
            }

            deleteRecursively(new java.io.File(getCacheDir(), "WebView/Default/HTTP Cache"));
            deleteRecursively(getCodeCacheDir());
            prefs.edit().putLong(PREF_VERSION_CODE, currentVersionCode).apply();
            Log.i(TAG, "cleared WebView asset cache for versionCode=" + currentVersionCode + " previous=" + lastVersionCode);
            return true;
        } catch (Exception error) {
            Log.e(TAG, "failed to clear WebView asset cache after upgrade", error);
            return false;
        }
    }

    private void deleteRecursively(java.io.File file) {
        if (file == null || !file.exists()) {
            return;
        }
        if (file.isDirectory()) {
            java.io.File[] children = file.listFiles();
            if (children != null) {
                for (java.io.File child : children) {
                    deleteRecursively(child);
                }
            }
        }
        if (!file.delete() && file.exists()) {
            Log.w(TAG, "failed to delete cache path: " + file.getAbsolutePath());
        }
    }

    @Override
    public void onStop() {
        super.onStop();
        boolean inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode();
        Log.i(TAG, "onStop() inPip=" + inPip);
        if (!inPip) {
            AndroidConnectionService.notifyForegroundPause();
        }
    }

    @Override
    public void onStart() {
        super.onStart();
        Log.i(TAG, "onStart()");
    }

    @Override
    public void onResume() {
        super.onResume();
        boolean inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode();
        Log.i(TAG, "onResume() inPip=" + inPip);
        AndroidConnectionService.notifyForegroundResume();
        dispatchPipStateToWebView(inPip);
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView wv = getBridge().getWebView();
            if (!inPip) {
                wv.onResume();
                wv.resumeTimers();
                wv.requestApplyInsets();
                wv.postDelayed(() -> {
                    if (getBridge() != null && getBridge().getWebView() != null) {
                        WebView activeWv = getBridge().getWebView();
                        activeWv.invalidate();
                        activeWv.evaluateJavascript("window.dispatchEvent(new Event('resize'));", null);
                    }
                }, 180L);
            }
            wv.postInvalidateOnAnimation();
            if (nativeSafeTopPx > 0) {
                injectNativeSafeTopPx(wv, nativeSafeTopPx);
                wv.postDelayed(() -> {
                    if (nativeSafeTopPx > 0) {
                        injectNativeSafeTopPx(wv, nativeSafeTopPx);
                    }
                }, 400L);
            }
        }
    }

    public void setRemoteWindowPipState(boolean enabled, int width, int height) {
        this.remoteWindowPipEligible = enabled;
        this.pipAspectWidth = Math.max(1, width);
        this.pipAspectHeight = Math.max(1, height);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S
                && getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) {
            try {
                PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder()
                    .setAspectRatio(buildClampedPipRatio(this.pipAspectWidth, this.pipAspectHeight))
                    .setAutoEnterEnabled(enabled);
                setPictureInPictureParams(builder.build());
            } catch (Throwable t) {
                Log.w(TAG, "setPictureInPictureParams failed", t);
            }
        }
    }

    private Rational buildClampedPipRatio(int width, int height) {
        double ratio = (double) Math.max(1, width) / (double) Math.max(1, height);
        if (ratio < 0.42) {
            return new Rational(42, 100);
        }
        if (ratio > 2.38) {
            return new Rational(238, 100);
        }
        return new Rational(Math.max(1, width), Math.max(1, height));
    }

    private void dispatchPipStateToWebView(boolean active) {
        if (getBridge() == null || getBridge().getWebView() == null) {
            return;
        }
        WebView wv = getBridge().getWebView();
        String flag = active ? "true" : "false";
        String attrStmt = active
            ? "document.documentElement.dataset.ztermPip='1';"
            : "delete document.documentElement.dataset.ztermPip;";
        String script = "window.__ztermPipActive=" + flag + ";"
            + "if(document.documentElement){" + attrStmt + "}"
            + "if(window.__ztermNativeBridge&&window.__ztermNativeBridge.emitPipState){window.__ztermNativeBridge.emitPipState(" + flag + ");}";
        wv.post(() -> wv.evaluateJavascript(script, null));
    }

    @Override
    public void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (!remoteWindowPipEligible || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            return;
        }
        // Android 12+ (API 31+) uses PictureInPictureParams.setAutoEnterEnabled(true)
        // which only enters PiP on Home/Recents swipe and NEVER misfires when opening
        // child Activities such as the system Photo/File Picker.
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return;
        }
        if (!getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) {
            return;
        }
        if (isInPictureInPictureMode()) {
            return;
        }
        try {
            PictureInPictureParams params = new PictureInPictureParams.Builder()
                .setAspectRatio(buildClampedPipRatio(pipAspectWidth, pipAspectHeight))
                .build();
            boolean entered = enterPictureInPictureMode(params);
            dispatchPipStateToWebView(entered);
        } catch (Throwable t) {
            dispatchPipStateToWebView(false);
            Log.w(TAG, "enterPictureInPictureMode failed", t);
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        if (getBridge() != null && getBridge().getWebView() != null) {
            WebView wv = getBridge().getWebView();
            if (!isInPictureInPictureMode) {
                wv.onResume();
                wv.resumeTimers();
                wv.requestApplyInsets();
            }
            dispatchPipStateToWebView(isInPictureInPictureMode);
            if (!isInPictureInPictureMode) {
                if (nativeSafeTopPx > 0) {
                    injectNativeSafeTopPx(wv, nativeSafeTopPx);
                }
                wv.postDelayed(() -> {
                    if (nativeSafeTopPx > 0) {
                        injectNativeSafeTopPx(wv, nativeSafeTopPx);
                    }
                    wv.evaluateJavascript("window.dispatchEvent(new Event('resize'));", null);
                }, 250L);
            }
        }
    }

    @Override
    public void onPause() {
        super.onPause();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && isInPictureInPictureMode()) {
            if (getBridge() != null && getBridge().getWebView() != null) {
                WebView wv = getBridge().getWebView();
                wv.onResume();
                wv.resumeTimers();
            }
        }
    }

    private static int androidGamepadKeyMask(int keyCode) {
        switch (keyCode) {
            case KeyEvent.KEYCODE_BUTTON_A: return 0x1000;
            case KeyEvent.KEYCODE_BUTTON_B: return 0x2000;
            case KeyEvent.KEYCODE_BUTTON_X: return 0x4000;
            case KeyEvent.KEYCODE_BUTTON_Y: return 0x8000;
            case KeyEvent.KEYCODE_BUTTON_L1: return 0x0100;
            case KeyEvent.KEYCODE_BUTTON_R1: return 0x0200;
            case KeyEvent.KEYCODE_BUTTON_SELECT: return 0x0020;
            case KeyEvent.KEYCODE_BUTTON_START: return 0x0010;
            case KeyEvent.KEYCODE_BUTTON_THUMBL: return 0x0040;
            case KeyEvent.KEYCODE_BUTTON_THUMBR: return 0x0080;
            case KeyEvent.KEYCODE_DPAD_UP: return 0x0001;
            case KeyEvent.KEYCODE_DPAD_DOWN: return 0x0002;
            case KeyEvent.KEYCODE_DPAD_LEFT: return 0x0004;
            case KeyEvent.KEYCODE_DPAD_RIGHT: return 0x0008;
            case KeyEvent.KEYCODE_BUTTON_MODE: return 0x0400;
            default: return 0;
        }
    }

    private static int scaleSignedAxis(float v, boolean invert) {
        if (Math.abs(v) < 0.08f) return 0;
        float clamped = Math.max(-1.0f, Math.min(1.0f, v));
        float rescaled = ((Math.abs(clamped) - 0.08f) / 0.92f) * Math.signum(clamped);
        float oriented = invert ? -rescaled : rescaled;
        return oriented >= 0 ? Math.min(32767, Math.round(oriented * 32767.0f)) : Math.max(-32768, Math.round(oriented * 32768.0f));
    }

    private static int scaleTrigger(float v) {
        float clamped = Math.max(0.0f, Math.min(1.0f, v));
        return Math.min(255, Math.max(0, Math.round(clamped * 255.0f)));
    }

    private static boolean isGamepadDevice(InputDevice dev) {
        if (dev == null) return false;
        int src = dev.getSources();
        return (src & InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD
            || (src & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK;
    }

    private static InputDevice findConnectedGamepadDevice() {
        for (int id : InputDevice.getDeviceIds()) {
            InputDevice dev = InputDevice.getDevice(id);
            if (isGamepadDevice(dev)) {
                return dev;
            }
        }
        return null;
    }

    private void emitNativeGamepadState(InputDevice device) {
        if (getBridge() == null || getBridge().getWebView() == null) return;
        WebView wv = getBridge().getWebView();
        String rawName = device != null && device.getName() != null ? device.getName() : "Bluetooth Controller";
        String name = rawName.replace("\\", "\\\\").replace("'", "\\'").replace("\n", " ").replace("\r", " ");
        String script = "if(window.__ztermNativeGamepadEvent){window.__ztermNativeGamepadEvent({"
            + "kind:'gamepad',padIndex:0,connected:true,"
            + "buttons:" + nativeGamepadButtons
            + ",leftTrigger:" + nativeLeftTrigger
            + ",rightTrigger:" + nativeRightTrigger
            + ",thumbLx:" + nativeThumbLx
            + ",thumbLy:" + nativeThumbLy
            + ",thumbRx:" + nativeThumbRx
            + ",thumbRy:" + nativeThumbRy
            + "},'" + name + "');}";
        wv.post(() -> wv.evaluateJavascript(script, null));
    }

    @Override
    public boolean dispatchTouchEvent(MotionEvent ev) {
        int actionMasked = ev != null ? ev.getActionMasked() : -1;
        if (actionMasked == MotionEvent.ACTION_DOWN) {
            ImeAnchorPlugin.notifyActivityTouchStart();
        }
        boolean handled = super.dispatchTouchEvent(ev);
        if (actionMasked == MotionEvent.ACTION_UP || actionMasked == MotionEvent.ACTION_CANCEL) {
            ImeAnchorPlugin.notifyActivityTouchEnd();
        }
        return handled;
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (gamepadCaptureActive) {
            int src = event.getSource();
            InputDevice dev = event.getDevice();
            boolean isGamepad = (src & InputDevice.SOURCE_GAMEPAD) == InputDevice.SOURCE_GAMEPAD
                || (src & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK
                || ((src & InputDevice.SOURCE_DPAD) == InputDevice.SOURCE_DPAD && isGamepadDevice(dev));
            if (isGamepad) {
                int keyCode = event.getKeyCode();
                if (keyCode == KeyEvent.KEYCODE_BUTTON_L2 || keyCode == KeyEvent.KEYCODE_BUTTON_R2) {
                    if (event.getAction() == KeyEvent.ACTION_DOWN || event.getAction() == KeyEvent.ACTION_UP) {
                        int val = event.getAction() == KeyEvent.ACTION_DOWN ? 255 : 0;
                        if (keyCode == KeyEvent.KEYCODE_BUTTON_L2) {
                            nativeLeftTrigger = val;
                        } else {
                            nativeRightTrigger = val;
                        }
                        if (!loggedFirstGamepadKey) {
                            loggedFirstGamepadKey = true;
                            Log.i(TAG, "ZTermGamepad first key event: code=" + keyCode + " src=0x" + Integer.toHexString(src));
                        }
                        emitNativeGamepadState(dev);
                        return true;
                    }
                }
                int mask = androidGamepadKeyMask(keyCode);
                if (mask != 0) {
                    if (event.getAction() == KeyEvent.ACTION_DOWN) {
                        nativeGamepadButtons |= mask;
                        if (!loggedFirstGamepadKey) {
                            loggedFirstGamepadKey = true;
                            Log.i(TAG, "ZTermGamepad first key event: code=" + keyCode + " src=0x" + Integer.toHexString(src));
                        }
                        emitNativeGamepadState(dev);
                        return true;
                    } else if (event.getAction() == KeyEvent.ACTION_UP) {
                        nativeGamepadButtons &= ~mask;
                        emitNativeGamepadState(dev);
                        return true;
                    }
                }
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public boolean dispatchGenericMotionEvent(MotionEvent event) {
        InputDevice dev = event.getDevice();
        if (gamepadCaptureActive
                && event.getAction() == MotionEvent.ACTION_MOVE
                && (((event.getSource() & InputDevice.SOURCE_JOYSTICK) == InputDevice.SOURCE_JOYSTICK)
                    || isGamepadDevice(dev))) {
            float hatX = event.getAxisValue(MotionEvent.AXIS_HAT_X);
            float hatY = event.getAxisValue(MotionEvent.AXIS_HAT_Y);
            int dpadCleared = nativeGamepadButtons & ~0x000F;
            if (hatY < -0.5f) dpadCleared |= 0x0001;
            if (hatY > 0.5f) dpadCleared |= 0x0002;
            if (hatX < -0.5f) dpadCleared |= 0x0004;
            if (hatX > 0.5f) dpadCleared |= 0x0008;
            nativeGamepadButtons = dpadCleared;
            nativeThumbLx = scaleSignedAxis(event.getAxisValue(MotionEvent.AXIS_X), false);
            nativeThumbLy = scaleSignedAxis(event.getAxisValue(MotionEvent.AXIS_Y), true);
            boolean hasZRz = dev != null
                && dev.getMotionRange(MotionEvent.AXIS_Z) != null
                && dev.getMotionRange(MotionEvent.AXIS_RZ) != null;
            boolean hasDedicatedTriggers = dev != null
                && (dev.getMotionRange(MotionEvent.AXIS_LTRIGGER) != null
                    || dev.getMotionRange(MotionEvent.AXIS_RTRIGGER) != null
                    || dev.getMotionRange(MotionEvent.AXIS_BRAKE) != null
                    || dev.getMotionRange(MotionEvent.AXIS_GAS) != null);
            float rawRx;
            float rawRy;
            if (hasZRz && hasDedicatedTriggers) {
                rawRx = event.getAxisValue(MotionEvent.AXIS_Z);
                rawRy = event.getAxisValue(MotionEvent.AXIS_RZ);
                if (Math.abs(rawRx) < 0.01f && Math.abs(rawRy) < 0.01f) {
                    float altRx = event.getAxisValue(MotionEvent.AXIS_RX);
                    float altRy = event.getAxisValue(MotionEvent.AXIS_RY);
                    if (Math.abs(altRx) >= 0.01f || Math.abs(altRy) >= 0.01f) {
                        rawRx = altRx;
                        rawRy = altRy;
                    }
                }
            } else if (dev != null
                && dev.getMotionRange(MotionEvent.AXIS_RX) != null
                && dev.getMotionRange(MotionEvent.AXIS_RY) != null) {
                rawRx = event.getAxisValue(MotionEvent.AXIS_RX);
                rawRy = event.getAxisValue(MotionEvent.AXIS_RY);
            } else {
                rawRx = event.getAxisValue(MotionEvent.AXIS_Z);
                rawRy = event.getAxisValue(MotionEvent.AXIS_RZ);
            }
            nativeThumbRx = scaleSignedAxis(rawRx, false);
            nativeThumbRy = scaleSignedAxis(rawRy, true);
            float lt = Math.max(event.getAxisValue(MotionEvent.AXIS_LTRIGGER), event.getAxisValue(MotionEvent.AXIS_BRAKE));
            float rt = Math.max(event.getAxisValue(MotionEvent.AXIS_RTRIGGER), event.getAxisValue(MotionEvent.AXIS_GAS));
            if (lt > 0.0f || hasDedicatedTriggers) {
                nativeLeftTrigger = scaleTrigger(lt);
            }
            if (rt > 0.0f || hasDedicatedTriggers) {
                nativeRightTrigger = scaleTrigger(rt);
            }
            if (!loggedFirstGamepadMotion) {
                loggedFirstGamepadMotion = true;
                Log.i(TAG, "ZTermGamepad first motion event: src=0x" + Integer.toHexString(event.getSource())
                    + " hasZRz=" + hasZRz + " hasTriggers=" + hasDedicatedTriggers);
            }
            emitNativeGamepadState(dev);
            return true;
        }
        return super.dispatchGenericMotionEvent(event);
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus && remoteAndroidGestureCaptureActive && getBridge() != null && getBridge().getWebView() != null) {
            applyRemoteAndroidGestureExclusions(getBridge().getWebView(), true);
        }
    }

    @Override
    public void onDestroy() {
        gamepadCaptureActive = false;
        super.onDestroy();
    }

}
