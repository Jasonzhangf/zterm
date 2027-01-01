package com.zterm.v3;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.content.pm.ApplicationInfo;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Thin Android host Activity for ZTerm v3.
 *
 * Serves the shared zero-dependency {@code assets/public/} UI and WASM binary
 * from {@code https://appassets.androidplatform.net/assets/public/} with explicit
 * MIME types (including {@code application/wasm}), native file/image chooser,
 * clipboard JS bridge, and live safe-area/IME CSS variable injection.
 */
public final class MainActivity extends Activity {
    private static final String TAG = "ZTermV3Web";
    private static final String HOST_BG_HEX = "#0d0f11";
    private static final String ASSET_SCHEME = "https";
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String ASSET_URL_PREFIX = "/assets/public/";
    private static final String START_URL = ASSET_SCHEME + "://" + ASSET_HOST + ASSET_URL_PREFIX + "index.html";
    private static final String APK_ASSET_ROOT = "public/";
    private static final int REQ_FILE_CHOOSER = 4101;

    private static final Map<String, String> MIME_TABLE = buildMimeTable();
    private static final Map<String, String> TEXT_ENCODING_TABLE = buildTextEncodingTable();

    private FrameLayout rootContainer;
    private WebView webView;
    private AndroidConnectionService connectionService;
    private boolean serviceBound;
    private boolean pageReady;
    private ValueCallback<Uri[]> filePathCallback;

    private float safeTopPx;
    private float safeBottomPx;
    private float safeLeftPx;
    private float safeRightPx;
    private float imeInsetPx;

    private final ServiceConnection serviceConnection = new ServiceConnection() {
        @Override
        public void onServiceConnected(ComponentName name, IBinder binder) {
            if (binder instanceof AndroidConnectionService.LocalBinder localBinder) {
                connectionService = localBinder.getService();
                connectionService.nextGeneration();
            }
        }

        @Override
        public void onServiceDisconnected(ComponentName name) {
            connectionService = null;
        }
    };

    private final class ClipboardBridge {
        @JavascriptInterface
        public String readText() {
            ClipboardManager manager = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null || !manager.hasPrimaryClip()) {
                return "";
            }
            ClipData clip = manager.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) {
                return "";
            }
            CharSequence text = clip.getItemAt(0).coerceToText(MainActivity.this);
            return text != null ? text.toString() : "";
        }

        @JavascriptInterface
        public boolean writeText(String text) {
            ClipboardManager manager = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null) {
                return false;
            }
            String safeText = text != null ? text : "";
            manager.setPrimaryClip(ClipData.newPlainText("zterm", safeText));
            return true;
        }
    }

    private static Map<String, String> buildMimeTable() {
        Map<String, String> table = new HashMap<>();
        table.put(".html", "text/html");
        table.put(".htm", "text/html");
        table.put(".mjs", "text/javascript");
        table.put(".js", "text/javascript");
        table.put(".css", "text/css");
        table.put(".json", "application/json");
        table.put(".wasm", "application/wasm");
        table.put(".svg", "image/svg+xml");
        table.put(".png", "image/png");
        table.put(".jpg", "image/jpeg");
        table.put(".jpeg", "image/jpeg");
        table.put(".ico", "image/x-icon");
        table.put(".txt", "text/plain");
        return Collections.unmodifiableMap(table);
    }

    private static Map<String, String> buildTextEncodingTable() {
        Map<String, String> table = new HashMap<>();
        table.put("text/html", "UTF-8");
        table.put("text/javascript", "UTF-8");
        table.put("text/css", "UTF-8");
        table.put("application/json", "UTF-8");
        table.put("image/svg+xml", "UTF-8");
        table.put("text/plain", "UTF-8");
        return Collections.unmodifiableMap(table);
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        int bgColor = Color.parseColor(HOST_BG_HEX);
        getWindow().getDecorView().setBackgroundColor(bgColor);

        rootContainer = new FrameLayout(this);
        rootContainer.setBackgroundColor(bgColor);
        rootContainer.setLayoutParams(new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));
        applySafeAreaAndImeInsets(rootContainer);

        webView = createConfiguredWebView(bgColor);
        rootContainer.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
        ));
        setContentView(rootContainer);

        Intent serviceIntent = new Intent(this, AndroidConnectionService.class);
        serviceBound = bindService(serviceIntent, serviceConnection, Context.BIND_AUTO_CREATE);

        webView.loadUrl(START_URL);
    }

    private void applySafeAreaAndImeInsets(View target) {
        target.setOnApplyWindowInsetsListener((view, insets) -> {
            float density = Math.max(1.0f, getResources().getDisplayMetrics().density);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                int left = Math.max(bars.left, ime.left);
                int top = Math.max(bars.top, ime.top);
                int right = Math.max(bars.right, ime.right);
                int bottom = Math.max(bars.bottom, ime.bottom);
                view.setPadding(left, top, right, bottom);
                safeTopPx = bars.top / density;
                safeBottomPx = bars.bottom / density;
                safeLeftPx = bars.left / density;
                safeRightPx = bars.right / density;
                imeInsetPx = ime.bottom / density;
                pushInsetCssVariables();
                return WindowInsets.CONSUMED;
            }
            int left = insets.getSystemWindowInsetLeft();
            int top = insets.getSystemWindowInsetTop();
            int right = insets.getSystemWindowInsetRight();
            int bottom = insets.getSystemWindowInsetBottom();
            view.setPadding(left, top, right, bottom);
            safeTopPx = top / density;
            safeBottomPx = bottom / density;
            safeLeftPx = left / density;
            safeRightPx = right / density;
            imeInsetPx = 0f;
            pushInsetCssVariables();
            return insets.consumeSystemWindowInsets();
        });
    }

    private void pushInsetCssVariables() {
        if (!pageReady || webView == null) {
            return;
        }
        String js = String.format(
                Locale.ROOT,
                "(function(){var s=document.documentElement.style;"
                        + "s.setProperty('--zt-safe-top-px','%.1fpx');"
                        + "s.setProperty('--zt-safe-bottom-px','%.1fpx');"
                        + "s.setProperty('--zt-safe-left-px','%.1fpx');"
                        + "s.setProperty('--zt-safe-right-px','%.1fpx');"
                        + "s.setProperty('--zt-ime-inset-px','%.1fpx');})();",
                safeTopPx, safeBottomPx, safeLeftPx, safeRightPx, imeInsetPx
        );
        webView.post(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    private WebView createConfiguredWebView(int bgColor) {
        boolean debuggable = (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        WebView.setWebContentsDebuggingEnabled(debuggable);

        WebView view = new WebView(this);
        view.setBackgroundColor(bgColor);
        view.setOverScrollMode(View.OVER_SCROLL_NEVER);
        view.addJavascriptInterface(new ClipboardBridge(), "ZTermV3Clipboard");

        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setMediaPlaybackRequiresUserGesture(true);

        view.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage message) {
                String line = message.message() + " (" + message.sourceId() + ":" + message.lineNumber() + ")";
                ConsoleMessage.MessageLevel level = message.messageLevel();
                if (level == ConsoleMessage.MessageLevel.ERROR) {
                    Log.e(TAG, line);
                } else if (level == ConsoleMessage.MessageLevel.WARNING) {
                    Log.w(TAG, line);
                } else {
                    Log.i(TAG, line);
                }
                return true;
            }

            @Override
            public boolean onShowFileChooser(
                    WebView wv,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params
            ) {
                clearPendingFileCallback();
                filePathCallback = callback;
                Intent chooserIntent;
                try {
                    chooserIntent = params.createIntent();
                } catch (RuntimeException err) {
                    Log.w(TAG, "Fallback file chooser intent: " + err.getMessage());
                    chooserIntent = new Intent(Intent.ACTION_GET_CONTENT);
                    chooserIntent.addCategory(Intent.CATEGORY_OPENABLE);
                    chooserIntent.setType("*/*");
                }
                try {
                    startActivityForResult(chooserIntent, REQ_FILE_CHOOSER);
                    return true;
                } catch (ActivityNotFoundException err) {
                    Log.e(TAG, "No file chooser activity available: " + err.getMessage());
                    clearPendingFileCallback();
                    return false;
                }
            }
        });

        view.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView wv, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && ASSET_SCHEME.equals(uri.getScheme()) && ASSET_HOST.equals(uri.getHost())) {
                    return false;
                }
                Log.w(TAG, "Blocked external navigation: " + uri);
                return true;
            }

            @Override
            public void onPageFinished(WebView wv, String url) {
                pageReady = true;
                pushInsetCssVariables();
            }

            @Override
            public WebResourceResponse shouldInterceptRequest(WebView wv, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri != null && ASSET_SCHEME.equals(uri.getScheme()) && ASSET_HOST.equals(uri.getHost())) {
                    return handleAppAssetRequest(uri);
                }
                return super.shouldInterceptRequest(wv, request);
            }

            @Override
            public void onReceivedError(WebView wv, WebResourceRequest request, WebResourceError error) {
                Log.e(TAG, "WebView error url=" + request.getUrl() + " code=" + error.getErrorCode()
                        + " desc=" + error.getDescription());
            }

            @Override
            public void onReceivedHttpError(WebView wv, WebResourceRequest request, WebResourceResponse errorResponse) {
                Log.e(TAG, "WebView HTTP " + errorResponse.getStatusCode() + " url=" + request.getUrl());
            }
        });

        return view;
    }

    private void clearPendingFileCallback() {
        if (filePathCallback != null) {
            filePathCallback.onReceiveValue(null);
            filePathCallback = null;
        }
    }

    @Override
    @SuppressWarnings("deprecation")
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            ValueCallback<Uri[]> cb = filePathCallback;
            filePathCallback = null;
            if (cb != null) {
                cb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private WebResourceResponse handleAppAssetRequest(Uri uri) {
        String rawPath = uri.getPath();
        if (rawPath == null) {
            return emptyResponse(404, "Not Found");
        }
        if ("/favicon.ico".equals(rawPath)) {
            return emptyResponse(204, "No Content");
        }
        if (!rawPath.startsWith(ASSET_URL_PREFIX)) {
            return emptyResponse(404, "Not Found");
        }

        String relPath = rawPath.substring(ASSET_URL_PREFIX.length());
        if (relPath.isEmpty() || relPath.endsWith("/")) {
            relPath = relPath + "index.html";
        }
        if (relPath.contains("..") || relPath.contains("\\") || relPath.startsWith("/")) {
            return emptyResponse(400, "Bad Request");
        }

        String assetPath = APK_ASSET_ROOT + relPath;
        String mimeType = resolveMimeType(relPath);
        String encoding = TEXT_ENCODING_TABLE.get(mimeType);
        AssetManager assets = getAssets();
        try {
            InputStream stream = assets.open(assetPath);
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "no-store");
            return new WebResourceResponse(mimeType, encoding, 200, "OK", headers, stream);
        } catch (IOException err) {
            Log.e(TAG, "Missing asset: " + assetPath + " (" + err.getMessage() + ")");
            return emptyResponse(404, "Not Found");
        }
    }

    private static String resolveMimeType(String relPath) {
        String lower = relPath.toLowerCase(Locale.ROOT);
        int dotIndex = lower.lastIndexOf('.');
        if (dotIndex < 0) {
            return "application/octet-stream";
        }
        String ext = lower.substring(dotIndex);
        String mapped = MIME_TABLE.get(ext);
        return mapped != null ? mapped : "application/octet-stream";
    }

    private static WebResourceResponse emptyResponse(int statusCode, String reason) {
        Map<String, String> headers = Collections.singletonMap("Cache-Control", "no-store");
        return new WebResourceResponse(
                "text/plain",
                "UTF-8",
                statusCode,
                reason,
                headers,
                new ByteArrayInputStream(new byte[0])
        );
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        pageReady = false;
        clearPendingFileCallback();
        if (serviceBound) {
            unbindService(serviceConnection);
            serviceBound = false;
        }
        if (webView != null) {
            rootContainer.removeView(webView);
            webView.stopLoading();
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
