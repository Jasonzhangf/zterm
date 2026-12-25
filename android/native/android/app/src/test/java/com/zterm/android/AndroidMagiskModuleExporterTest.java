package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.HashMap;
import java.util.Map;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public final class AndroidMagiskModuleExporterTest {
    @Rule
    public TemporaryFolder tempFolder = new TemporaryFolder();

    @Test
    public void exportsValidMagiskAndKernelSuModuleZip() throws Exception {
        File outZip = new File(tempFolder.getRoot(), "zterm-android-daemon-magisk-v0.1.6.zip");
        AndroidMagiskModuleExporter.buildModuleZip(outZip, "0.1.6", 3777);
        assertTrue(outZip.exists());
        assertTrue(outZip.length() > 100L);

        Map<String, String> entries = new HashMap<>();
        try (ZipFile zip = new ZipFile(outZip)) {
            java.util.Enumeration<? extends ZipEntry> en = zip.entries();
            while (en.hasMoreElements()) {
                ZipEntry e = en.nextElement();
                try (InputStream in = zip.getInputStream(e)) {
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    byte[] buf = new byte[1024];
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        baos.write(buf, 0, n);
                    }
                    entries.put(e.getName(), baos.toString(StandardCharsets.UTF_8.name()));
                }
            }
        }

        assertTrue(entries.containsKey("module.prop"));
        assertTrue(entries.containsKey("META-INF/com/google/android/update-binary"));
        assertTrue(entries.containsKey("META-INF/com/google/android/updater-script"));
        assertTrue(entries.containsKey("service.sh"));
        assertTrue(entries.containsKey("uninstall.sh"));

        assertTrue(entries.get("module.prop").contains("id=zterm-android-daemon"));
        assertTrue(entries.get("module.prop").contains("version=v0.1.6"));
        assertTrue(entries.get("module.prop").contains("versionCode=3777"));
        assertEquals("#MAGISK\n", entries.get("META-INF/com/google/android/updater-script"));
        assertTrue(entries.get("service.sh").contains("--token-file"));
        assertTrue(entries.get("service.sh").contains("AndroidShellWorkerMain"));
        assertTrue(entries.get("uninstall.sh").contains("worker.pid"));
    }

    @Test
    public void rootLauncherCommandsAndWorkerTokenFileCleanupWorkSafely() throws Exception {
        File tokenFile = tempFolder.newFile(".worker-tok-test");
        Files.write(tokenFile.toPath(), "secret-token-xyz\n".getBytes(StandardCharsets.UTF_8));
        String readToken = AndroidShellWorkerMain.readAndDeleteTokenFile(tokenFile);
        assertEquals("secret-token-xyz", readToken);
        assertFalse("token file must be deleted immediately after read", tokenFile.exists());

        String[] suZero = AndroidRootLauncher.buildSuCommand(true, "id");
        assertEquals("su", suZero[0]);
        assertEquals("0", suZero[1]);
        String[] suMagisk = AndroidRootLauncher.buildSuCommand(false, "id");
        assertEquals("su", suMagisk[0]);
        assertEquals("-c", suMagisk[1]);

        String shellCmd = AndroidRootLauncher.buildWorkerShellCommand(41973, "/data/data/com.zterm.android/files/.tok");
        assertTrue(shellCmd.contains("--token-file"));
        assertFalse(shellCmd.contains("--token "));

        float[] topLeft = AndroidShellWorkerMain.computePatternNodeCoord(0, 1080, 2400);
        float[] bottomRight = AndroidShellWorkerMain.computePatternNodeCoord(8, 1080, 2400);
        assertTrue(bottomRight[0] > topLeft[0]);
        assertTrue(bottomRight[1] > topLeft[1]);

        assertEquals("1234", AndroidShellWorkerMain.escapeForInputText("1234"));
        assertEquals("a%sb\\$c\\;d", AndroidShellWorkerMain.escapeForInputText("a b$c;d"));
    }
}
