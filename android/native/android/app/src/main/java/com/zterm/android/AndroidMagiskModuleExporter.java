package com.zterm.android;

import android.content.Context;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Generates a flashable Magisk / KernelSU module zip for boot-time Root daemon
 * and {@link AndroidShellWorkerMain} persistence.
 */
final class AndroidMagiskModuleExporter {
    static final String MODULE_ID = "zterm-android-daemon";

    private AndroidMagiskModuleExporter() {}

    static JSONObject exportToAppFiles(Context context, String versionName, int versionCode)
        throws IOException, JSONException {
        String safeVersion = (versionName == null || versionName.trim().isEmpty()) ? "0.1.6" : versionName.trim();
        File exportDir = new File(AndroidDaemonHostService.getDaemonHomeDir(context), "exports");
        if (!exportDir.exists() && !exportDir.mkdirs()) {
            throw new IOException("Unable to create export directory: " + exportDir.getAbsolutePath());
        }
        String fileName = MODULE_ID + "-magisk-v" + safeVersion + ".zip";
        File outFile = new File(exportDir, fileName);
        buildModuleZip(outFile, safeVersion, Math.max(1, versionCode));
        JSONObject result = new JSONObject();
        result.put("ok", true);
        result.put("fileName", fileName);
        result.put("path", outFile.getAbsolutePath());
        result.put("sizeBytes", outFile.length());
        result.put("versionName", safeVersion);
        return result;
    }

    static void buildModuleZip(File outputZip, String versionName, int versionCode) throws IOException {
        File parent = outputZip.getParentFile();
        if (parent != null && !parent.exists() && !parent.mkdirs()) {
            throw new IOException("Unable to create zip parent directory");
        }
        File tmpZip = new File(parent, outputZip.getName() + ".tmp");
        boolean committed = false;
        try {
            try (ZipOutputStream zos = new ZipOutputStream(new BufferedOutputStream(new FileOutputStream(tmpZip)))) {
                putTextEntry(zos, "module.prop", buildModuleProp(versionName, versionCode));
                putTextEntry(zos, "META-INF/com/google/android/update-binary", buildUpdateBinary());
                putTextEntry(zos, "META-INF/com/google/android/updater-script", "#MAGISK\n");
                putTextEntry(zos, "service.sh", buildServiceScript());
                putTextEntry(zos, "uninstall.sh", buildUninstallScript());
            }
            if (!tmpZip.renameTo(outputZip)) {
                if (outputZip.exists() && !outputZip.delete()) {
                    throw new IOException("Unable to overwrite existing module zip");
                }
                if (!tmpZip.renameTo(outputZip)) {
                    throw new IOException("Unable to commit module zip");
                }
            }
            committed = true;
        } finally {
            if (!committed && tmpZip.exists()) {
                //noinspection ResultOfMethodCallIgnored
                tmpZip.delete();
            }
        }
    }

    private static void putTextEntry(ZipOutputStream zos, String name, String content) throws IOException {
        ZipEntry entry = new ZipEntry(name);
        zos.putNextEntry(entry);
        zos.write(content.getBytes(StandardCharsets.UTF_8));
        zos.closeEntry();
    }

    static String buildModuleProp(String versionName, int versionCode) {
        return "id=" + MODULE_ID + "\n"
            + "name=ZTerm Android Host Daemon\n"
            + "version=v" + versionName + "\n"
            + "versionCode=" + versionCode + "\n"
            + "author=zterm\n"
            + "description=Boot-time Root worker and daemon keep-alive for ZTerm Android Host (Magisk & KernelSU).\n";
    }

    private static String buildUpdateBinary() {
        return "#!/sbin/sh\n"
            + "umask 022\n"
            + "ui_print() { echo \"$1\"; }\n"
            + "require_new_magisk() { ui_print \"Please install Magisk 20.4+ or KernelSU.\"; exit 1; }\n"
            + "OUTFD=$2\n"
            + "ZIPFILE=$3\n"
            + "MODPATH=/data/adb/modules_update/" + MODULE_ID + "\n"
            + "rm -rf \"$MODPATH\"\n"
            + "mkdir -p \"$MODPATH\"\n"
            + "unzip -o \"$ZIPFILE\" module.prop service.sh uninstall.sh -d \"$MODPATH\" >&2\n"
            + "chmod 0755 \"$MODPATH/service.sh\" \"$MODPATH/uninstall.sh\"\n"
            + "chmod 0644 \"$MODPATH/module.prop\"\n"
            + "exit 0\n";
    }

    static String buildServiceScript() {
        return "#!/system/bin/sh\n"
            + "MODDIR=${0%/*}\n"
            + "PKG=com.zterm.android\n"
            + "RUN_DIR=/data/adb/" + MODULE_ID + "\n"
            + "mkdir -p \"$RUN_DIR\"\n"
            + "chmod 0700 \"$RUN_DIR\"\n"
            + "\n"
            + "# Wait for system boot completion (still records BFU vs AFU cleanly).\n"
            + "while [ \"$(getprop sys.boot_completed)\" != \"1\" ]; do\n"
            + "  sleep 2\n"
            + "done\n"
            + "\n"
            + "APK_PATH=$(pm path \"$PKG\" 2>/dev/null | head -n 1 | cut -d: -f2)\n"
            + "if [ -z \"$APK_PATH\" ]; then\n"
            + "  exit 0\n"
            + "fi\n"
            + "\n"
            + "TOK_FILE=\"$RUN_DIR/worker.token\"\n"
            + "head -c 16 /dev/urandom | od -An -tx1 | tr -d ' \\n' > \"$TOK_FILE\"\n"
            + "chmod 0600 \"$TOK_FILE\"\n"
            + "\n"
            + "CLASSPATH=\"$APK_PATH\" app_process /system/bin com.zterm.android.AndroidShellWorkerMain \\\n"
            + "  --port 41973 --token-file \"$TOK_FILE\" >/dev/null 2>&1 &\n"
            + "echo $! > \"$RUN_DIR/worker.pid\"\n";
    }

    static String buildUninstallScript() {
        return "#!/system/bin/sh\n"
            + "RUN_DIR=/data/adb/" + MODULE_ID + "\n"
            + "if [ -f \"$RUN_DIR/worker.pid\" ]; then\n"
            + "  PID=$(cat \"$RUN_DIR/worker.pid\" 2>/dev/null)\n"
            + "  if [ -n \"$PID\" ]; then\n"
            + "    kill \"$PID\" 2>/dev/null || true\n"
            + "  fi\n"
            + "fi\n"
            + "rm -rf \"$RUN_DIR\"\n";
    }
}
