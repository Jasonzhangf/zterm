package com.zterm.android;

import android.Manifest;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.provider.Settings;
import androidx.core.content.ContextCompat;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Helper for automatically enabling {@link AndroidControlAccessibilityService}
 * in Standard (non-root) mode via:
 * 1) Already-active service short-circuit;
 * 2) Direct {@code Settings.Secure} write when {@code WRITE_SECURE_SETTINGS} is granted;
 * 3) Active privileged worker (Root / Shizuku-ADB) {@code enable_accessibility} RPC;
 * 4) Shizuku UserService Binder grant + enable (grants {@code WRITE_SECURE_SETTINGS} for future runs);
 * 5) Optional fallback intent opening system Accessibility settings highlighted to our service.
 */
final class AndroidAccessibilityAutoEnabler {
    static final String SERVICE_COMPONENT =
        "com.zterm.android/com.zterm.android.AndroidControlAccessibilityService";
    static final String SERVICE_COMPONENT_SHORT =
        "com.zterm.android/.AndroidControlAccessibilityService";

    private AndroidAccessibilityAutoEnabler() {}

    static boolean isWriteSecureSettingsGranted(Context context) {
        if (context == null) {
            return false;
        }
        try {
            return ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.WRITE_SECURE_SETTINGS
            ) == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable ignored) {
            return false;
        }
    }

    static String buildMergedEnabledServicesValue(String existing, String componentName) {
        String target = (componentName == null || componentName.trim().isEmpty())
            ? SERVICE_COMPONENT
            : componentName.trim();
        String targetShort = toShortComponent(target);
        String targetFull = toFullComponent(target);
        Set<String> items = new LinkedHashSet<>();
        boolean alreadyPresent = false;
        if (existing != null) {
            String trimmed = existing.trim();
            if (!trimmed.isEmpty() && !"null".equalsIgnoreCase(trimmed)) {
                for (String raw : trimmed.split(":")) {
                    String entry = raw.trim();
                    if (entry.isEmpty()) {
                        continue;
                    }
                    items.add(entry);
                    if (entry.equals(target) || entry.equals(targetShort) || entry.equals(targetFull)) {
                        alreadyPresent = true;
                    }
                }
            }
        }
        if (!alreadyPresent) {
            items.add(targetFull);
        }
        List<String> ordered = new ArrayList<>(items);
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < ordered.size(); i++) {
            if (i > 0) {
                sb.append(':');
            }
            sb.append(ordered.get(i));
        }
        return sb.toString();
    }

    private static String toShortComponent(String component) {
        int slash = component.indexOf('/');
        if (slash <= 0 || slash >= component.length() - 1) {
            return component;
        }
        String pkg = component.substring(0, slash);
        String cls = component.substring(slash + 1);
        if (cls.startsWith(pkg + ".")) {
            return pkg + "/" + cls.substring(pkg.length());
        }
        return component;
    }

    private static String toFullComponent(String component) {
        int slash = component.indexOf('/');
        if (slash <= 0 || slash >= component.length() - 1) {
            return component;
        }
        String pkg = component.substring(0, slash);
        String cls = component.substring(slash + 1);
        if (cls.startsWith(".")) {
            return pkg + "/" + pkg + cls;
        }
        return component;
    }

    static JSONObject tryAutoEnable(
        Context context,
        AndroidPrivilegedWorkerClient workerClient,
        AndroidShizukuLauncher shizukuLauncher,
        boolean openSettingsFallback
    ) throws JSONException {
        JSONObject result = new JSONObject();
        boolean alreadyEnabled = AndroidControlAccessibilityService.isServiceActive();
        boolean hasContext = context != null;
        boolean writeSecureGranted = hasContext && isWriteSecureSettingsGranted(context);
        boolean hasPrivilegedWorker = workerClient != null && workerClient.isConnected();
        boolean shizukuReady = shizukuLauncher != null && shizukuLauncher.isBinderAlive() && shizukuLauncher.isPermissionGranted();
        AndroidHostLifecyclePolicy.A11yEnableStrategy strategy = AndroidHostLifecyclePolicy.decideA11yEnableStrategy(
            alreadyEnabled, hasContext, writeSecureGranted, hasPrivilegedWorker, shizukuReady, openSettingsFallback
        );
        if (strategy == AndroidHostLifecyclePolicy.A11yEnableStrategy.ALREADY_ENABLED) {
            return result.put("ok", true).put("enabled", true).put("method", "already-active");
        }
        if (strategy == AndroidHostLifecyclePolicy.A11yEnableStrategy.CONTEXT_UNAVAILABLE) {
            return result.put("ok", false).put("enabled", false).put("error", "context_unavailable");
        }
        if (writeSecureGranted) {
            boolean wrote = writeSecureSettings(context);
            boolean active = wrote && waitForServiceActive(900L);
            if (wrote) {
                return result.put("ok", true).put("enabled", active).put("method", "secure-settings");
            }
        }
        if (hasPrivilegedWorker) {
            try {
                JSONObject resp = workerClient.enableAccessibility(context.getPackageName(), SERVICE_COMPONENT);
                if (resp.optBoolean("ok", false)) {
                    boolean active = waitForServiceActive(1_100L);
                    return result.put("ok", true)
                        .put("enabled", active)
                        .put("method", workerClient.getActiveTier());
                }
            } catch (Throwable ignored) {
            }
        }
        if (shizukuReady) {
            boolean ok = shizukuLauncher.grantSecureSettingsAndEnableAccessibility(context);
            if (ok) {
                boolean active = waitForServiceActive(1_100L);
                return result.put("ok", true).put("enabled", active).put("method", "shizuku");
            }
        }
        if (openSettingsFallback) {
            boolean opened = openAccessibilitySettingsHighlighted(context);
            return result
                .put("ok", false)
                .put("enabled", false)
                .put("openedSettings", opened)
                .put("method", "settings-intent");
        }
        return result
            .put("ok", false)
            .put("enabled", false)
            .put("openedSettings", false)
            .put("error", "write_secure_settings_required");
    }

    private static boolean writeSecureSettings(Context context) {
        try {
            ContentResolver cr = context.getContentResolver();
            String existing = Settings.Secure.getString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES);
            String merged = buildMergedEnabledServicesValue(existing, SERVICE_COMPONENT);
            boolean s1 = Settings.Secure.putString(cr, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES, merged);
            boolean s2 = Settings.Secure.putInt(cr, Settings.Secure.ACCESSIBILITY_ENABLED, 1);
            return s1 && s2;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static boolean waitForServiceActive(long timeoutMs) {
        long deadline = System.currentTimeMillis() + Math.max(100L, timeoutMs);
        while (System.currentTimeMillis() < deadline) {
            if (AndroidControlAccessibilityService.isServiceActive()) {
                return true;
            }
            try {
                Thread.sleep(60L);
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
                break;
            }
        }
        return AndroidControlAccessibilityService.isServiceActive();
    }

    static boolean openAccessibilitySettingsHighlighted(Context context) {
        if (context == null) {
            return false;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS);
            Bundle args = new Bundle();
            args.putString(":settings:fragment_args_key", SERVICE_COMPONENT);
            intent.putExtra(":settings:fragment_args_key", SERVICE_COMPONENT);
            intent.putExtra(":settings:show_fragment_args", args);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            return true;
        } catch (Throwable ignored) {
            return AndroidHostDiagnostics.openPermissionSettings(context, "accessibility");
        }
    }
}
