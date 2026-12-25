package com.zterm.android;

import android.content.Context;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import org.json.JSONException;

/**
 * Capacitor plugin bridge for Android Host / Daemon mode.
 *
 * Writes relay credentials exclusively to an owner-only (0600) config.json inside
 * the app's private filesDir; never passes secrets in CLI argv, env vars, Intent
 * extras, or logcat.
 */
@CapacitorPlugin(name = "AndroidDaemonHost")
public class AndroidDaemonHostPlugin extends Plugin {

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
