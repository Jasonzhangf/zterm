package com.zterm.android;

import android.content.ComponentName;
import android.content.Context;
import android.content.ServiceConnection;
import android.content.pm.PackageManager;
import android.os.IBinder;
import android.util.Log;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONException;
import org.json.JSONObject;
import rikka.shizuku.Shizuku;

/**
 * Native Shizuku SDK launcher (Tier 1) binding {@link AndroidShizukuWorkerService}
 * as a UserService (UID 2000 shell) without manual ADB commands.
 *
 * All direct {@link Shizuku} calls are guarded against {@link Throwable} so JVM
 * unit tests without Binder/Shizuku stay hermetic.
 */
final class AndroidShizukuLauncher {
    private static final String TAG = "ZTermShizukuLauncher";
    static final String SHIZUKU_PACKAGE = "moe.shizuku.privileged.api";

    interface PermissionCallback {
        void onResult(boolean granted, String error);
    }

    private final Runnable statusChangedCallback;
    private final Object bindLock = new Object();
    private final AtomicInteger nextReqCode = new AtomicInteger(42000);
    private final ConcurrentHashMap<Integer, PermissionCallback> pendingPermCallbacks = new ConcurrentHashMap<>();
    private volatile boolean listenersRegistered = false;
    private volatile IZTermShizukuWorker activeService = null;
    private volatile ServiceConnection activeConnection = null;
    private volatile Shizuku.UserServiceArgs activeArgs = null;

    AndroidShizukuLauncher(Runnable statusChangedCallback) {
        this.statusChangedCallback = statusChangedCallback;
        ensureListenersRegistered();
    }

    private void ensureListenersRegistered() {
        if (listenersRegistered) {
            return;
        }
        try {
            Shizuku.addBinderReceivedListenerSticky(() -> {
                Log.i(TAG, "Shizuku binder received");
                notifyStatusChanged();
            });
            Shizuku.addBinderDeadListener(() -> {
                Log.i(TAG, "Shizuku binder dead");
                synchronized (bindLock) {
                    activeService = null;
                    activeConnection = null;
                    activeArgs = null;
                }
                notifyStatusChanged();
            });
            Shizuku.addRequestPermissionResultListener((requestCode, grantResult) -> {
                boolean granted = grantResult == PackageManager.PERMISSION_GRANTED;
                PermissionCallback cb = pendingPermCallbacks.remove(requestCode);
                notifyStatusChanged();
                if (cb != null) {
                    cb.onResult(granted, granted ? null : "shizuku_permission_denied");
                }
            });
            listenersRegistered = true;
        } catch (Throwable ignored) {
            // Safe no-op in JVM unit tests without Android Binder.
        }
    }

    boolean isInstalled(Context context) {
        if (context == null) {
            return false;
        }
        try {
            context.getPackageManager().getPackageInfo(SHIZUKU_PACKAGE, 0);
            return true;
        } catch (Throwable ignored) {
            return false;
        }
    }

    boolean isBinderAlive() {
        ensureListenersRegistered();
        try {
            return Shizuku.pingBinder();
        } catch (Throwable ignored) {
            return false;
        }
    }

    boolean isPermissionGranted() {
        if (!isBinderAlive()) {
            return false;
        }
        try {
            if (Shizuku.isPreV11()) {
                return false;
            }
            return Shizuku.checkSelfPermission() == PackageManager.PERMISSION_GRANTED;
        } catch (Throwable ignored) {
            return false;
        }
    }

    boolean isServiceBound() {
        return activeService != null;
    }

    void requestPermission(PermissionCallback callback) {
        if (!isBinderAlive()) {
            if (callback != null) {
                callback.onResult(false, "shizuku_not_running");
            }
            return;
        }
        if (isPermissionGranted()) {
            if (callback != null) {
                callback.onResult(true, null);
            }
            return;
        }
        try {
            if (Shizuku.isPreV11()) {
                if (callback != null) {
                    callback.onResult(false, "shizuku_version_unsupported");
                }
                return;
            }
            int reqCode = nextReqCode.incrementAndGet();
            if (callback != null) {
                pendingPermCallbacks.put(reqCode, callback);
            }
            Shizuku.requestPermission(reqCode);
        } catch (Throwable error) {
            if (callback != null) {
                callback.onResult(false, String.valueOf(error.getMessage()));
            }
        }
    }

    private IZTermShizukuWorker bindServiceBlocking(Context context) throws InterruptedException {
        synchronized (bindLock) {
            if (activeService != null) {
                return activeService;
            }
        }
        ComponentName component = new ComponentName(
            context.getPackageName(),
            AndroidShizukuWorkerService.class.getName()
        );
        Shizuku.UserServiceArgs args = new Shizuku.UserServiceArgs(component)
            .daemon(false)
            .processNameSuffix("shizuku_worker")
            .debuggable(BuildConfig.DEBUG)
            .version(BuildConfig.VERSION_CODE);
        CountDownLatch latch = new CountDownLatch(1);
        final IZTermShizukuWorker[] holder = new IZTermShizukuWorker[1];
        ServiceConnection conn = new ServiceConnection() {
            @Override
            public void onServiceConnected(ComponentName name, IBinder binder) {
                IZTermShizukuWorker svc = IZTermShizukuWorker.Stub.asInterface(binder);
                synchronized (bindLock) {
                    activeService = svc;
                    activeConnection = this;
                    activeArgs = args;
                }
                holder[0] = svc;
                latch.countDown();
            }

            @Override
            public void onServiceDisconnected(ComponentName name) {
                synchronized (bindLock) {
                    if (activeConnection == this) {
                        activeService = null;
                        activeConnection = null;
                        activeArgs = null;
                    }
                }
                notifyStatusChanged();
            }
        };
        Shizuku.bindUserService(args, conn);
        latch.await(10, TimeUnit.SECONDS);
        return holder[0];
    }

    JSONObject startShizukuWorker(
        Context context,
        AndroidPrivilegedWorkerClient workerClient,
        int preferredPort
    ) throws JSONException {
        if (context == null) {
            return new JSONObject().put("ok", false).put("error", "context_unavailable");
        }
        if (!isInstalled(context)) {
            return new JSONObject().put("ok", false).put("error", "shizuku_not_installed");
        }
        if (!isBinderAlive()) {
            return new JSONObject().put("ok", false).put("error", "shizuku_not_running");
        }
        if (!isPermissionGranted()) {
            return new JSONObject().put("ok", false).put("error", "shizuku_permission_denied");
        }
        try {
            IZTermShizukuWorker service = bindServiceBlocking(context);
            if (service == null) {
                return new JSONObject().put("ok", false).put("error", "shizuku_bind_timeout");
            }
            String raw = service.startWorker(preferredPort);
            JSONObject resp = new JSONObject(raw == null ? "{}" : raw);
            if (!resp.optBoolean("ok", false)) {
                return resp;
            }
            int port = resp.optInt("port", -1);
            String token = resp.optString("token", "");
            if (port <= 0 || token.isEmpty()) {
                return new JSONObject().put("ok", false).put("error", "shizuku_worker_invalid_endpoint");
            }
            JSONObject connectResp = workerClient.connect(port, token);
            if (!connectResp.optBoolean("ok", false)) {
                return connectResp;
            }
            // Opportunistically grant WRITE_SECURE_SETTINGS & enable Accessibility for Standard fallback.
            new Thread(() -> {
                try {
                    service.grantSecureSettingsAndEnableAccessibility(
                        context.getPackageName(),
                        AndroidAccessibilityAutoEnabler.SERVICE_COMPONENT
                    );
                } catch (Throwable ignored) {
                }
            }, "zterm-shizuku-grant-a11y").start();
            notifyStatusChanged();
            return connectResp;
        } catch (Throwable error) {
            return new JSONObject()
                .put("ok", false)
                .put("error", error.getClass().getSimpleName() + ":" + String.valueOf(error.getMessage()));
        }
    }

    JSONObject stopShizukuWorker(Context context, AndroidPrivilegedWorkerClient workerClient) throws JSONException {
        if (workerClient != null && workerClient.isConnected() && !"root".equals(workerClient.getActiveTier())) {
            workerClient.disconnect(true);
        }
        IZTermShizukuWorker svc;
        ServiceConnection conn;
        Shizuku.UserServiceArgs args;
        synchronized (bindLock) {
            svc = activeService;
            conn = activeConnection;
            args = activeArgs;
            activeService = null;
            activeConnection = null;
            activeArgs = null;
        }
        if (svc != null) {
            try {
                svc.destroy();
            } catch (Throwable ignored) {
            }
        }
        if (args != null && conn != null) {
            try {
                Shizuku.unbindUserService(args, conn, true);
            } catch (Throwable ignored) {
            }
        }
        notifyStatusChanged();
        return new JSONObject().put("ok", true);
    }

    boolean grantSecureSettingsAndEnableAccessibility(Context context) {
        if (context == null || !isBinderAlive() || !isPermissionGranted()) {
            return false;
        }
        try {
            IZTermShizukuWorker service = bindServiceBlocking(context);
            if (service == null) {
                return false;
            }
            String raw = service.grantSecureSettingsAndEnableAccessibility(
                context.getPackageName(),
                AndroidAccessibilityAutoEnabler.SERVICE_COMPONENT
            );
            JSONObject resp = new JSONObject(raw == null ? "{}" : raw);
            return resp.optBoolean("ok", false);
        } catch (Throwable error) {
            Log.w(TAG, "grantSecureSettingsAndEnableAccessibility failed: " + error.getMessage());
            return false;
        }
    }

    private void notifyStatusChanged() {
        if (statusChangedCallback != null) {
            statusChangedCallback.run();
        }
    }
}
