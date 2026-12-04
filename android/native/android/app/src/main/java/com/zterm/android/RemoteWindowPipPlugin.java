package com.zterm.android;

import android.app.Activity;
import android.os.Build;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "RemoteWindowPip")
public class RemoteWindowPipPlugin extends Plugin {
    @PluginMethod
    public void setPipEligible(PluginCall call) {
        final boolean enabled = Boolean.TRUE.equals(call.getBoolean("enabled", false));
        final Integer rawWidth = call.getInt("width");
        final Integer rawHeight = call.getInt("height");
        final int width = rawWidth != null && rawWidth > 0 ? rawWidth : 16;
        final int height = rawHeight != null && rawHeight > 0 ? rawHeight : 9;
        final Activity activity = getActivity();
        if (activity instanceof MainActivity) {
            activity.runOnUiThread(() -> {
                ((MainActivity) activity).setRemoteWindowPipState(enabled, width, height);
                call.resolve();
            });
            return;
        }
        call.resolve();
    }

    @PluginMethod
    public void isPipActive(PluginCall call) {
        JSObject result = new JSObject();
        Activity activity = getActivity();
        boolean active = false;
        if (activity != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            active = activity.isInPictureInPictureMode();
        }
        result.put("active", active);
        call.resolve(result);
    }
}
