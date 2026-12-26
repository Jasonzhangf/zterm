package com.zterm.android;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import org.json.JSONException;

/**
 * Capacitor plugin bridge for Android Host / Daemon mode.
 *
 * Pushes live {@code hostStatusChanged} events on every service/lease/capture
 * state transition, writes relay credentials exclusively to an owner-only (0600)
 * config.json, and exposes Tier 0 MediaProjection + local emergency pause controls.
 */
@CapacitorPlugin(name = "AndroidDaemonHost")
public class AndroidDaemonHostPlugin extends Plugin {
    private final AndroidDaemonHostService.StatusListener statusListener = snapshot -> {
        try {
            notifyListeners("hostStatusChanged", JSObject.fromJSONObject(snapshot.toJson()), true);
        } catch (JSONException ignored) {
        }
    };

    @Override
    public void load() {
        AndroidDaemonHostService.addStatusListener(statusListener);
    }

    @Override
    protected void handleOnDestroy() {
        AndroidDaemonHostService.removeStatusListener(statusListener);
        super.handleOnDestroy();
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        resolveStatus(call, getContext());
    }

    @PluginMethod
    public void getRomChecklist(PluginCall call) {
        try {
            call.resolve(JSObject.fromJSONObject(AndroidHostDiagnostics.collectChecklistJson(getContext())));
        } catch (JSONException error) {
            call.reject("checklist serialization failed: " + error.getMessage());
        }
    }

    @PluginMethod
    public void startHost(PluginCall call) {
        Context context = getContext();
        AndroidDaemonHostService.HostLaunchOptions opts =
            AndroidDaemonHostService.HostLaunchOptions.fromJson(call.getData());

        if (!AndroidDaemonHostService.isApiSupported(Build.VERSION.SDK_INT)) {
            AndroidDaemonHostService.recordErrorState(
                opts.tier,
                opts.hostId,
                opts.port,
                "Android Host requires API 29+ (current API " + Build.VERSION.SDK_INT + ")."
            );
            resolveStatus(call, context);
            return;
        }

        if (!AndroidHostDiagnostics.isDaemonBinaryPresent(context)) {
            AndroidDaemonHostService.recordErrorState(
                opts.tier,
                opts.hostId,
                opts.port,
                AndroidHostDiagnostics.DAEMON_BINARY_NAME + " is missing from nativeLibraryDir."
            );
            resolveStatus(call, context);
            return;
        }

        try {
            File ztermDir = AndroidDaemonHostService.getDaemonZtermDir(context);
            AndroidDaemonHostService.writeConfigFileAtomic(ztermDir, opts);
            AndroidDaemonHostService.recordStartingState(opts);
            AndroidDaemonHostService.requestStart(context, opts);
        } catch (Throwable error) {
            String message = error.getMessage() != null ? error.getMessage() : error.getClass().getSimpleName();
            AndroidDaemonHostService.recordErrorState(
                opts.tier,
                opts.hostId,
                opts.port,
                "Failed to start Android Host: " + AndroidDaemonHostService.sanitizeLogLine(message)
            );
        }
        resolveStatus(call, context);
    }

    @PluginMethod
    public void stopHost(PluginCall call) {
        Context context = getContext();
        AndroidDaemonHostService.requestStop(context);
        resolveStatus(call, context);
    }

    @PluginMethod
    public void requestMediaProjection(PluginCall call) {
        Context context = getContext();
        if (!AndroidDaemonHostService.isApiSupported(Build.VERSION.SDK_INT)) {
            call.reject("MediaProjection host mode requires API 29+");
            return;
        }
        MediaProjectionManager mgr =
            (MediaProjectionManager) context.getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        if (mgr == null) {
            call.reject("MediaProjectionManager unavailable");
            return;
        }
        Intent captureIntent = mgr.createScreenCaptureIntent();
        startActivityForResult(call, captureIntent, "handleMediaProjectionResult");
    }

    @ActivityCallback
    private void handleMediaProjectionResult(PluginCall call, ActivityResult result) {
        if (call == null) {
            return;
        }
        if (result != null && result.getResultCode() == Activity.RESULT_OK && result.getData() != null) {
            AndroidMediaProjectionService.storeGrant(getContext(), result.getResultCode(), result.getData());
        }
        resolveStatus(call, getContext());
    }

    @PluginMethod
    public void stopMediaProjection(PluginCall call) {
        Context context = getContext();
        AndroidDaemonHostService.handleEmergencyDisconnect();
        AndroidMediaProjectionService.stop(context);
        resolveStatus(call, context);
    }

    @PluginMethod
    public void setLocalPause(PluginCall call) {
        boolean paused = Boolean.TRUE.equals(call.getBoolean("paused", false));
        AndroidDaemonHostService.setLocalPause(paused);
        resolveStatus(call, getContext());
    }

    @PluginMethod
    public void getPrivilegedActivationCommand(PluginCall call) {
        try {
            call.resolve(JSObject.fromJSONObject(AndroidDaemonHostService.getPrivilegedActivationInfoJson()));
        } catch (JSONException error) {
            call.reject("activation command serialization failed: " + error.getMessage());
        }
    }

    @PluginMethod
    public void connectPrivilegedWorker(PluginCall call) {
        int port = call.getInt("port", AndroidPrivilegedWorkerClient.DEFAULT_PORT);
        String token = call.getString("token", "");
        new Thread(() -> {
            try {
                org.json.JSONObject resp = AndroidDaemonHostService.connectPrivilegedWorker(port, token);
                if (!resp.optBoolean("ok", false)) {
                    call.reject(resp.optString("error", "privileged_worker_connect_failed"));
                    return;
                }
                resolveStatus(call, getContext());
            } catch (Throwable error) {
                call.reject(error.getMessage() != null ? error.getMessage() : "privileged_worker_connect_failed");
            }
        }, "zterm-worker-connect").start();
    }

    @PluginMethod
    public void disconnectPrivilegedWorker(PluginCall call) {
        new Thread(() -> {
            AndroidDaemonHostService.disconnectPrivilegedWorker();
            resolveStatus(call, getContext());
        }, "zterm-worker-disconnect").start();
    }

    @PluginMethod
    public void startRootWorker(PluginCall call) {
        Context context = getContext();
        new Thread(() -> {
            try {
                org.json.JSONObject resp = AndroidDaemonHostService.startRootWorker(context);
                if (!resp.optBoolean("ok", false)) {
                    call.reject(resp.optString("error", "root_worker_start_failed"));
                    return;
                }
                resolveStatus(call, context);
            } catch (Throwable error) {
                call.reject(error.getMessage() != null ? error.getMessage() : "root_worker_start_failed");
            }
        }, "zterm-root-worker-start").start();
    }

    @PluginMethod
    public void stopRootWorker(PluginCall call) {
        Context context = getContext();
        new Thread(() -> {
            AndroidDaemonHostService.stopRootWorker();
            resolveStatus(call, context);
        }, "zterm-root-worker-stop").start();
    }

    @PluginMethod
    public void setPreferredMode(PluginCall call) {
        Context context = getContext();
        String mode = call.getString("mode", AndroidDaemonHostService.MODE_STANDARD);
        new Thread(() -> {
            try {
                org.json.JSONObject resp = AndroidDaemonHostService.setPreferredMode(context, mode);
                JSObject out = JSObject.fromJSONObject(AndroidDaemonHostService.buildStatusSnapshot(context).toJson());
                out.put("modeSwitchOk", resp.optBoolean("ok", true));
                if (resp.has("error")) {
                    out.put("modeSwitchError", resp.optString("error", ""));
                }
                call.resolve(out);
            } catch (Throwable error) {
                call.reject(error.getMessage() != null ? error.getMessage() : "set_preferred_mode_failed");
            }
        }, "zterm-mode-switch").start();
    }

    @PluginMethod
    public void enableAccessibilityAuto(PluginCall call) {
        Context context = getContext();
        boolean openSettingsFallback = Boolean.TRUE.equals(call.getBoolean("openSettingsFallback", true));
        new Thread(() -> {
            try {
                org.json.JSONObject resp = AndroidDaemonHostService.enableAccessibilityAuto(context, openSettingsFallback);
                call.resolve(JSObject.fromJSONObject(resp));
            } catch (Throwable error) {
                call.reject(error.getMessage() != null ? error.getMessage() : "enable_accessibility_failed");
            }
        }, "zterm-enable-a11y").start();
    }

    @PluginMethod
    public void requestShizukuPermission(PluginCall call) {
        Context context = getContext();
        AndroidDaemonHostService.requestShizukuPermission((granted, error) -> {
            try {
                JSObject out = new JSObject();
                out.put("granted", granted);
                if (error != null) {
                    out.put("error", error);
                }
                out.put("status", JSObject.fromJSONObject(
                    AndroidDaemonHostService.buildStatusSnapshot(context).toJson()
                ));
                call.resolve(out);
            } catch (JSONException jsonErr) {
                call.reject("shizuku_permission_serialization_failed");
            }
        });
    }

    @PluginMethod
    public void startShizukuWorker(PluginCall call) {
        Context context = getContext();
        new Thread(() -> {
            try {
                org.json.JSONObject resp = AndroidDaemonHostService.startShizukuWorker(context);
                if (!resp.optBoolean("ok", false)) {
                    call.reject(resp.optString("error", "shizuku_worker_start_failed"));
                    return;
                }
                resolveStatus(call, context);
            } catch (Throwable error) {
                call.reject(error.getMessage() != null ? error.getMessage() : "shizuku_worker_start_failed");
            }
        }, "zterm-shizuku-worker-start").start();
    }

    @PluginMethod
    public void stopShizukuWorker(PluginCall call) {
        Context context = getContext();
        new Thread(() -> {
            try {
                AndroidDaemonHostService.stopShizukuWorker(context);
            } catch (Throwable ignored) {
            }
            resolveStatus(call, context);
        }, "zterm-shizuku-worker-stop").start();
    }

    @PluginMethod
    public void getUnlockStatus(PluginCall call) {
        try {
            call.resolve(JSObject.fromJSONObject(AndroidDaemonHostService.getUnlockStatusJson(getContext())));
        } catch (JSONException error) {
            call.reject("unlock status serialization failed: " + error.getMessage());
        }
    }

    @PluginMethod
    public void configureUnlockPolicy(PluginCall call) {
        Integer maxAttempts = call.hasOption("maxAttempts") ? call.getInt("maxAttempts") : null;
        boolean clearSaved = Boolean.TRUE.equals(call.getBoolean("clearSaved", false));
        try {
            call.resolve(JSObject.fromJSONObject(
                AndroidDaemonHostService.configureUnlockPolicyJson(getContext(), maxAttempts, clearSaved)
            ));
        } catch (JSONException error) {
            call.reject("unlock policy update failed: " + error.getMessage());
        }
    }

    @PluginMethod
    public void exportMagiskModule(PluginCall call) {
        try {
            call.resolve(JSObject.fromJSONObject(AndroidDaemonHostService.exportMagiskModuleJson(getContext())));
        } catch (Throwable error) {
            call.reject(error.getMessage() != null ? error.getMessage() : "magisk_module_export_failed");
        }
    }

    @PluginMethod
    public void openPermissionSettings(PluginCall call) {
        String actionKey = call.getString("actionKey", "");
        boolean opened = AndroidHostDiagnostics.openPermissionSettings(getContext(), actionKey);
        JSObject result = new JSObject();
        result.put("opened", opened);
        call.resolve(result);
    }

    private void resolveStatus(PluginCall call, Context context) {
        try {
            call.resolve(JSObject.fromJSONObject(
                AndroidDaemonHostService.buildStatusSnapshot(context).toJson()
            ));
        } catch (JSONException error) {
            call.reject("status serialization failed: " + error.getMessage());
        }
    }
}
