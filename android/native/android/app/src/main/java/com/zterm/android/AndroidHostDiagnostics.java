package com.zterm.android;

import android.Manifest;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.accessibility.AccessibilityManager;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import java.io.File;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Read-only ROM and permission diagnostics for Android Host / Daemon mode.
 *
 * Never invokes {@code su} or mutates system state during checklist collection.
 * Settings navigation routes strictly through the declarative action table.
 */
final class AndroidHostDiagnostics {
    static final int MIN_SUPPORTED_API_LEVEL = 29;
    static final String DAEMON_BINARY_NAME = "libzterm_daemon_lite.so";
    static final String SHIZUKU_PACKAGE = "moe.shizuku.privileged.api";

    static final String STATUS_OK = "ok";
    static final String STATUS_WARN = "warn";
    static final String STATUS_FAIL = "fail";

    static final String ACTION_NOTIFICATIONS = "notifications";
    static final String ACTION_BATTERY = "battery";
    static final String ACTION_STORAGE = "storage";
    static final String ACTION_ACCESSIBILITY = "accessibility";
    static final String ACTION_OVERLAY = "overlay";
    static final String ACTION_APP_DETAILS = "app_details";
    static final String ACTION_WIRELESS_DEBUGGING = "wireless_debugging";

    static final List<String> SU_CANDIDATE_PATHS = Collections.unmodifiableList(
        Arrays.asList("/system/bin/su", "/system/xbin/su", "/sbin/su")
    );

    private static final Map<String, String> ROM_AUTOSTART_HINTS;

    static {
        Map<String, String> hints = new LinkedHashMap<>();
        hints.put("xiaomi", "MIUI / HyperOS: enable Autostart, disable Battery Saver restrictions, and lock zterm in Recents.");
        hints.put("redmi", "MIUI / HyperOS: enable Autostart, disable Battery Saver restrictions, and lock zterm in Recents.");
        hints.put("poco", "MIUI / HyperOS: enable Autostart, disable Battery Saver restrictions, and lock zterm in Recents.");
        hints.put("huawei", "EMUI / HarmonyOS: set App Launch to Manual (Auto-launch, Secondary launch, Run in background).");
        hints.put("honor", "MagicOS: set App Launch to Manual (Auto-launch, Secondary launch, Run in background).");
        hints.put("oppo", "ColorOS: allow Auto-launch and Background activity, and disable Sleep standby optimization.");
        hints.put("oneplus", "OxygenOS / ColorOS: allow Auto-launch and Background activity, and disable battery optimization.");
        hints.put("realme", "realme UI: allow Auto-launch and Background activity, and lock zterm in Recents.");
        hints.put("vivo", "OriginOS / FuntouchOS: allow Autostart and High background power usage.");
        hints.put("iqoo", "OriginOS: allow Autostart and High background power usage.");
        hints.put("samsung", "One UI: set Battery usage to Unrestricted and exclude zterm from Sleeping / Deep sleeping apps.");
        ROM_AUTOSTART_HINTS = Collections.unmodifiableMap(hints);
    }

    @FunctionalInterface
    private interface SettingsIntentBuilder {
        Intent build(Context context);
    }

    private static final Map<String, SettingsIntentBuilder> SETTINGS_ACTION_TABLE;

    static {
        Map<String, SettingsIntentBuilder> table = new LinkedHashMap<>();
        table.put(ACTION_NOTIFICATIONS, context -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                return new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, context.getPackageName());
            }
            return buildAppDetailsIntent(context);
        });
        table.put(ACTION_BATTERY, context -> buildBatteryOptimizationIntent(context));
        table.put(ACTION_STORAGE, context -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                return new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION)
                    .setData(packageUri(context));
            }
            return buildAppDetailsIntent(context);
        });
        table.put(ACTION_ACCESSIBILITY, context ->
            new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
        table.put(ACTION_OVERLAY, context -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                return new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION)
                    .setData(packageUri(context));
            }
            return buildAppDetailsIntent(context);
        });
        table.put(ACTION_APP_DETAILS, AndroidHostDiagnostics::buildAppDetailsIntent);
        table.put(ACTION_WIRELESS_DEBUGGING, context ->
            new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS));
        SETTINGS_ACTION_TABLE = Collections.unmodifiableMap(table);
    }

    static final class ChecklistItem {
        final String id;
        final String title;
        final String status;
        final String detail;
        final String actionKey;

        ChecklistItem(String id, String title, String status, String detail, String actionKey) {
            this.id = id;
            this.title = title;
            this.status = status;
            this.detail = detail;
            this.actionKey = actionKey;
        }

        JSONObject toJson() throws JSONException {
            JSONObject obj = new JSONObject();
            obj.put("id", id);
            obj.put("title", title);
            obj.put("status", status);
            obj.put("detail", detail);
            obj.put("actionKey", actionKey != null ? actionKey : JSONObject.NULL);
            return obj;
        }
    }

    private AndroidHostDiagnostics() {}

    static File resolveDaemonBinary(Context context) {
        ApplicationInfo info = context.getApplicationInfo();
        if (info == null || info.nativeLibraryDir == null || info.nativeLibraryDir.trim().isEmpty()) {
            return null;
        }
        return new File(info.nativeLibraryDir, DAEMON_BINARY_NAME);
    }

    static boolean isDaemonBinaryPresent(Context context) {
        File binary = resolveDaemonBinary(context);
        return binary != null && binary.exists() && binary.isFile() && binary.canExecute();
    }

    static JSONObject collectChecklistJson(Context context) throws JSONException {
        int apiLevel = Build.VERSION.SDK_INT;
        List<ChecklistItem> items = collectChecklist(context, apiLevel);
        JSONArray array = new JSONArray();
        for (ChecklistItem item : items) {
            array.put(item.toJson());
        }
        JSONObject result = new JSONObject();
        result.put("apiLevel", apiLevel);
        result.put("items", array);
        return result;
    }

    static List<ChecklistItem> collectChecklist(Context context, int apiLevel) {
        File binary = resolveDaemonBinary(context);
        boolean binaryExists = binary != null && binary.exists() && binary.isFile();
        boolean binaryExec = binaryExists && binary.canExecute();
        String binaryPath = binary != null ? binary.getAbsolutePath() : "nativeLibraryDir/" + DAEMON_BINARY_NAME;

        boolean notificationsEnabled = checkNotificationsEnabled(context);
        boolean ignoringBattery = checkIgnoringBatteryOptimizations(context);
        boolean storageGranted = checkStorageAccess(context, apiLevel);
        boolean accessibilityEnabled = checkAccessibilityEnabled(context);
        boolean shizukuInstalled = checkPackageInstalled(context, SHIZUKU_PACKAGE);
        String foundSuPath = findSuBinaryReadOnly();

        List<ChecklistItem> items = new ArrayList<>(9);
        items.add(evaluateApiLevel(apiLevel));
        items.add(evaluateDaemonBinary(binaryExists, binaryExec, binaryPath));
        items.add(evaluateNotifications(notificationsEnabled));
        items.add(evaluateBatteryOptimization(ignoringBattery));
        items.add(evaluateStorageAccess(apiLevel, storageGranted));
        items.add(evaluateAccessibility(accessibilityEnabled));
        items.add(evaluateShizuku(shizukuInstalled));
        items.add(evaluateRootSu(foundSuPath != null, foundSuPath));
        items.add(evaluateRomAutostart(Build.MANUFACTURER));
        return items;
    }

    static ChecklistItem evaluateApiLevel(int apiLevel) {
        boolean ok = apiLevel >= MIN_SUPPORTED_API_LEVEL;
        return new ChecklistItem(
            "api_level",
            "Android Version (API 29+)",
            ok ? STATUS_OK : STATUS_FAIL,
            ok
                ? "API " + apiLevel + " meets Android Host minimum baseline (API 29+)."
                : "API " + apiLevel + " is below minimum baseline (API 29+). Controller mode only.",
            null
        );
    }

    static ChecklistItem evaluateDaemonBinary(boolean exists, boolean canExecute, String binaryPath) {
        if (exists && canExecute) {
            return new ChecklistItem(
                "daemon_binary",
                "Daemon Binary",
                STATUS_OK,
                DAEMON_BINARY_NAME + " present and executable.",
                null
            );
        }
        String detail = exists
            ? DAEMON_BINARY_NAME + " exists but is not executable: " + binaryPath
            : DAEMON_BINARY_NAME + " is missing from nativeLibraryDir.";
        return new ChecklistItem("daemon_binary", "Daemon Binary", STATUS_FAIL, detail, null);
    }

    static ChecklistItem evaluateNotifications(boolean enabled) {
        return new ChecklistItem(
            "notifications",
            "Notifications",
            enabled ? STATUS_OK : STATUS_WARN,
            enabled
                ? "Notifications enabled for foreground daemon status and quick stop."
                : "Notifications are disabled. Enable them to keep host controls visible.",
            ACTION_NOTIFICATIONS
        );
    }

    static ChecklistItem evaluateBatteryOptimization(boolean ignoring) {
        return new ChecklistItem(
            "battery_optimization",
            "Battery Optimization",
            ignoring ? STATUS_OK : STATUS_WARN,
            ignoring
                ? "zterm is excluded from battery optimization."
                : "Battery optimization is active; background host may be killed when screen is off.",
            ACTION_BATTERY
        );
    }

    static ChecklistItem evaluateStorageAccess(int apiLevel, boolean granted) {
        String detail;
        if (granted) {
            detail = apiLevel >= Build.VERSION_CODES.R
                ? "All files access granted for shared-storage File Hub."
                : "Legacy external storage permissions granted.";
        } else {
            detail = apiLevel >= Build.VERSION_CODES.R
                ? "Grant All files access so File Hub can access shared storage."
                : "Grant storage read/write permissions for shared-storage File Hub.";
        }
        return new ChecklistItem(
            "storage_access",
            "Storage Access",
            granted ? STATUS_OK : STATUS_WARN,
            detail,
            ACTION_STORAGE
        );
    }

    static ChecklistItem evaluateAccessibility(boolean enabled) {
        return new ChecklistItem(
            "accessibility",
            "Accessibility Service",
            enabled ? STATUS_OK : STATUS_WARN,
            enabled
                ? "Accessibility service is active for Tier 0 input control."
                : "No accessibility service active (optional in M1; required for Tier 0 remote input).",
            ACTION_ACCESSIBILITY
        );
    }

    static ChecklistItem evaluateShizuku(boolean installed) {
        return new ChecklistItem(
            "shizuku",
            "Shizuku / Wireless ADB",
            installed ? STATUS_OK : STATUS_WARN,
            installed
                ? "Shizuku package detected for optional Tier 1 enhanced host mode."
                : "Shizuku not installed (optional; enables Tier 1 without root).",
            ACTION_WIRELESS_DEBUGGING
        );
    }

    static ChecklistItem evaluateRootSu(boolean found, String foundPath) {
        return new ChecklistItem(
            "root_su",
            "Root (su)",
            found ? STATUS_OK : STATUS_WARN,
            found
                ? "su binary detected at " + foundPath + " (read-only check; not invoked)."
                : "No su binary found in standard paths (optional; required only for Tier 2 root).",
            null
        );
    }

    static ChecklistItem evaluateRomAutostart(String manufacturer) {
        String normalized = manufacturer == null ? "" : manufacturer.trim().toLowerCase(Locale.ROOT);
        for (Map.Entry<String, String> entry : ROM_AUTOSTART_HINTS.entrySet()) {
            if (normalized.contains(entry.getKey())) {
                return new ChecklistItem(
                    "rom_autostart",
                    "ROM Background Keep-Alive",
                    STATUS_WARN,
                    entry.getValue(),
                    ACTION_APP_DETAILS
                );
            }
        }
        String label = (manufacturer == null || manufacturer.trim().isEmpty()) ? "Android" : manufacturer.trim();
        return new ChecklistItem(
            "rom_autostart",
            "ROM Background Keep-Alive",
            STATUS_OK,
            label + ": review App info > Battery to keep the foreground daemon uninterrupted.",
            ACTION_APP_DETAILS
        );
    }

    static boolean openPermissionSettings(Context context, String actionKey) {
        if (context == null || actionKey == null) {
            return false;
        }
        String key = actionKey.trim().toLowerCase(Locale.ROOT);
        SettingsIntentBuilder builder = SETTINGS_ACTION_TABLE.get(key);
        if (builder == null) {
            return false;
        }
        Intent primary = builder.build(context);
        if (tryStartSettingsIntent(context, primary)) {
            return true;
        }
        // Fallback for OEMs or API levels where app-scoped intents are missing.
        if (ACTION_BATTERY.equals(key)) {
            if (tryStartSettingsIntent(context, new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))) {
                return true;
            }
        }
        if (ACTION_STORAGE.equals(key) && Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (tryStartSettingsIntent(context, new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION))) {
                return true;
            }
        }
        if (!ACTION_APP_DETAILS.equals(key)) {
            return tryStartSettingsIntent(context, buildAppDetailsIntent(context));
        }
        return false;
    }

    private static boolean tryStartSettingsIntent(Context context, Intent intent) {
        if (intent == null) {
            return false;
        }
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    static Intent buildBatteryOptimizationIntent(Context context) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M && !checkIgnoringBatteryOptimizations(context)) {
            return new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                .setData(packageUri(context));
        }
        return new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
    }

    private static Uri packageUri(Context context) {
        return Uri.parse("package:" + context.getPackageName());
    }

    private static Intent buildAppDetailsIntent(Context context) {
        return new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).setData(packageUri(context));
    }

    private static boolean checkNotificationsEnabled(Context context) {
        try {
            boolean managerEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled();
            if (!managerEnabled) {
                return false;
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
                    == PackageManager.PERMISSION_GRANTED;
            }
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static boolean checkIgnoringBatteryOptimizations(Context context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) {
            return true;
        }
        try {
            PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
            return pm != null && pm.isIgnoringBatteryOptimizations(context.getPackageName());
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static boolean checkStorageAccess(Context context, int apiLevel) {
        try {
            if (apiLevel >= Build.VERSION_CODES.R) {
                return Environment.isExternalStorageManager();
            }
            return ContextCompat.checkSelfPermission(context, Manifest.permission.READ_EXTERNAL_STORAGE)
                == PackageManager.PERMISSION_GRANTED
                && ContextCompat.checkSelfPermission(context, Manifest.permission.WRITE_EXTERNAL_STORAGE)
                == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static boolean checkAccessibilityEnabled(Context context) {
        try {
            AccessibilityManager am = (AccessibilityManager) context.getSystemService(Context.ACCESSIBILITY_SERVICE);
            if (am == null || !am.isEnabled()) {
                return false;
            }
            List<AccessibilityServiceInfo> enabled =
                am.getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK);
            if (enabled == null || enabled.isEmpty()) {
                return false;
            }
            String pkg = context.getPackageName();
            for (AccessibilityServiceInfo info : enabled) {
                if (info != null && info.getId() != null && info.getId().startsWith(pkg + "/")) {
                    return true;
                }
            }
            return false;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static boolean checkPackageInstalled(Context context, String packageName) {
        try {
            context.getPackageManager().getPackageInfo(packageName, 0);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    private static String findSuBinaryReadOnly() {
        for (String path : SU_CANDIDATE_PATHS) {
            File candidate = new File(path);
            if (candidate.exists() && candidate.isFile()) {
                return path;
            }
        }
        return null;
    }
}
