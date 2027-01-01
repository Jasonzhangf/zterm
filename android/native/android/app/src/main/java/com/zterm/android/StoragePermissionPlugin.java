package com.zterm.android;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.provider.MediaStore;
import android.webkit.MimeTypeMap;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.system.Os;
import android.util.Base64;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "StoragePermission")
public class StoragePermissionPlugin extends Plugin {
    private static final int STORAGE_PERMISSION_REQUEST_CODE = 1001;
    private static final String PRIVATE_DOWNLOAD_ROOT = "/data/data/com.zterm.android/files/zterm-verification";
    private static final int DOWNLOAD_BUFFER_BYTES = 64 * 1024;
    private static final int DOWNLOAD_CONNECT_TIMEOUT_MS = 15_000;
    private static final int DOWNLOAD_READ_TIMEOUT_MS = 30_000;
    private static final int DOWNLOAD_MAX_RESUME_RETRIES = 3;
    private static final long DOWNLOAD_PROGRESS_THROTTLE_MS = 150L;

    private final ExecutorService downloadExecutor = Executors.newFixedThreadPool(3);

    @Override
    protected void handleOnDestroy() {
        downloadExecutor.shutdownNow();
        super.handleOnDestroy();
    }

    private boolean hasStoragePermission() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager();
        }
        return ContextCompat.checkSelfPermission(getActivity(), Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED
            && ContextCompat.checkSelfPermission(getActivity(), Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    private JSObject buildPermissionResult() {
        JSObject result = new JSObject();
        result.put("granted", hasStoragePermission());
        result.put("mode", Build.VERSION.SDK_INT >= Build.VERSION_CODES.R ? "manage-external-storage" : "legacy-read-write");
        return result;
    }

    private File resolveExternalStoragePath(String inputPath) throws IOException {
        String path = inputPath == null ? "" : inputPath.trim();
        if (isPrivateDownloadPath(path)) {
            return resolvePrivateDownloadPath(path);
        }
        File root = Environment.getExternalStorageDirectory().getCanonicalFile();
        File target;
        if (path.length() == 0 || "/".equals(path)) {
            target = root;
        } else {
            File inputFile = new File(path);
            target = inputFile.isAbsolute() ? inputFile : new File(root, path);
        }
        File canonicalTarget = target.getCanonicalFile();
        String rootPath = root.getPath();
        String targetPath = canonicalTarget.getPath();
        if (!targetPath.equals(rootPath) && !targetPath.startsWith(rootPath + File.separator)) {
            throw new IOException("Path is outside external storage: " + inputPath);
        }
        return canonicalTarget;
    }

    private boolean ensureStoragePermission(PluginCall call) {
        if (hasStoragePermission()) {
            return true;
        }
        call.reject("Storage permission is not granted");
        return false;
    }

    private boolean isPrivateDownloadPath(String inputPath) {
        return inputPath != null && inputPath.startsWith(PRIVATE_DOWNLOAD_ROOT);
    }

    private File resolvePrivateDownloadPath(String inputPath) throws IOException {
        String path = inputPath.trim();
        File root = new File(PRIVATE_DOWNLOAD_ROOT);
        File target;
        if (PRIVATE_DOWNLOAD_ROOT.equals(path)) {
            target = root;
        } else {
            target = new File(root, path.substring(PRIVATE_DOWNLOAD_ROOT.length() + 1));
        }
        File canonicalTarget = target.getCanonicalFile();
        String rootPath = root.getCanonicalFile().getPath();
        String targetPath = canonicalTarget.getPath();
        if (!targetPath.equals(rootPath) && !targetPath.startsWith(rootPath + File.separator)) {
            throw new IOException("Path is outside private download root: " + inputPath);
        }
        return canonicalTarget;
    }

    private boolean ensureStoragePermission(PluginCall call, String path) {
        if (isPrivateDownloadPath(path)) {
            return true;
        }
        return ensureStoragePermission(call);
    }

    private boolean ensureStoragePermissionForAnyPath(PluginCall call, String... paths) {
        for (String path : paths) {
            if (isPrivateDownloadPath(path)) {
                return true;
            }
        }
        return ensureStoragePermission(call);
    }

    private long readLongOption(PluginCall call, String name, long defaultValue) throws IOException {
        Object value = call.getData().opt(name);
        if (value == null) {
            return defaultValue;
        }
        if (value instanceof Number) {
            return ((Number) value).longValue();
        }
        if (value instanceof String) {
            try {
                return Long.parseLong((String) value);
            } catch (NumberFormatException error) {
                throw new IOException(name + " must be a number");
            }
        }
        throw new IOException(name + " must be a number");
    }

    private int readIntOption(PluginCall call, String name, int defaultValue) throws IOException {
        long value = readLongOption(call, name, defaultValue);
        if (value < Integer.MIN_VALUE || value > Integer.MAX_VALUE) {
            throw new IOException(name + " is outside integer range");
        }
        return (int) value;
    }

    private File createSiblingTempFile(File target) throws IOException {
        File parent = target.getParentFile();
        if (parent == null || (!parent.exists() && !parent.mkdirs())) {
            throw new IOException("Unable to create parent directory: " + target.getPath());
        }
        String prefix = target.getName();
        if (prefix.length() < 3) {
            prefix = "zterm-" + prefix;
        }
        return File.createTempFile(prefix, ".tmp", parent);
    }

    private void publishTempFileAtomically(File temp, File target) throws Exception {
        StorageFilePublishLogic.publishAtomically(temp, target);
    }

    private long copyFileToOutput(File source, FileOutputStream output) throws IOException {
        long copiedBytes = 0L;
        try (FileInputStream input = new FileInputStream(source)) {
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = input.read(buffer)) != -1) {
                output.write(buffer, 0, read);
                copiedBytes += read;
            }
        }
        output.getFD().sync();
        return copiedBytes;
    }

    private boolean sameFileIdentity(File file, long size, long modified) {
        return file.exists() && file.isFile() && file.length() == size && file.lastModified() == modified;
    }

    private JSObject buildFileEntry(File file) {
        JSObject data = new JSObject();
        data.put("name", file.getName());
        data.put("type", file.isDirectory() ? "directory" : "file");
        data.put("size", file.isFile() ? file.length() : 0);
        data.put("modified", file.lastModified());
        data.put("uri", Uri.fromFile(file).toString());
        return data;
    }

    @PluginMethod
    public void check(PluginCall call) {
        call.resolve(buildPermissionResult());
    }

    @PluginMethod
    public void request(PluginCall call) {
        if (hasStoragePermission()) {
            call.resolve(buildPermissionResult());
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                intent.setData(Uri.parse("package:" + getContext().getPackageName()));
                getActivity().startActivity(intent);
            } catch (Exception error) {
                Intent intent = new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION);
                getActivity().startActivity(intent);
            }
            call.resolve(buildPermissionResult());
            return;
        }

        ActivityCompat.requestPermissions(
            getActivity(),
            new String[]{Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE},
            STORAGE_PERMISSION_REQUEST_CODE
        );
        call.resolve(buildPermissionResult());
    }

    @PluginMethod
    public void readdir(PluginCall call) {
        String path = call.getString("path", "");
        if (!ensureStoragePermission(call, path)) {
            return;
        }
        try {
            File dir = resolveExternalStoragePath(path);
            if (!dir.exists()) {
                call.reject("Directory does not exist: " + dir.getPath());
                return;
            }
            if (!dir.isDirectory()) {
                call.reject("Path is not a directory: " + dir.getPath());
                return;
            }
            File[] files = dir.listFiles();
            if (files == null) {
                call.reject("Unable to list directory: " + dir.getPath());
                return;
            }
            Arrays.sort(files, Comparator
                .comparing((File file) -> !file.isDirectory())
                .thenComparing(file -> file.getName().toLowerCase()));
            JSArray filesArray = new JSArray();
            for (File file : files) {
                filesArray.put(buildFileEntry(file));
            }
            JSObject result = new JSObject();
            result.put("files", filesArray);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void stat(PluginCall call) {
        String path = call.getString("path", "");
        if (!ensureStoragePermission(call, path)) {
            return;
        }
        try {
            File target = resolveExternalStoragePath(path);
            if (!target.exists()) {
                call.reject("Path does not exist: " + target.getPath());
                return;
            }
            call.resolve(buildFileEntry(target));
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void readFile(PluginCall call) {
        String path = call.getString("path", "");
        if (!ensureStoragePermission(call, path)) {
            return;
        }
        try {
            File target = resolveExternalStoragePath(path);
            if (!target.exists() || !target.isFile()) {
                call.reject("Path is not a file: " + target.getPath());
                return;
            }
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            try (FileInputStream input = new FileInputStream(target)) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = input.read(buffer)) != -1) {
                    output.write(buffer, 0, read);
                }
            }
            JSObject result = new JSObject();
            result.put("data", Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP));
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void readFileChunk(PluginCall call) {
        String path = call.getString("path", "");
        if (!ensureStoragePermission(call, path)) {
            return;
        }
        try {
            File target = resolveExternalStoragePath(path);
            StorageFileReadLogic.Chunk chunk = StorageFileReadLogic.readChunk(
                target,
                readLongOption(call, "offset", 0L),
                readIntOption(call, "length", StorageFileReadLogic.MAX_CHUNK_BYTES)
            );
            JSObject result = new JSObject();
            result.put("data", Base64.encodeToString(chunk.bytes, Base64.NO_WRAP));
            result.put("bytesRead", chunk.bytesRead);
            result.put("eof", chunk.eof);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void writeFile(PluginCall call) {
        String path = call.getString("path", "");
        if (!ensureStoragePermission(call, path)) {
            return;
        }
        try {
            File target = resolveExternalStoragePath(path);
            File parent = target.getParentFile();
            if (parent == null || (!parent.exists() && !parent.mkdirs())) {
                call.reject("Unable to create parent directory: " + target.getPath());
                return;
            }
            String data = call.getString("data", "");
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            File temp = createSiblingTempFile(target);
            boolean published = false;
            try (FileOutputStream output = new FileOutputStream(temp, false)) {
                output.write(bytes);
                output.getFD().sync();
                publishTempFileAtomically(temp, target);
                published = true;
            } finally {
                if (!published && temp.exists()) {
                    temp.delete();
                }
            }
            call.resolve();
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void writeFileChunks(PluginCall call) {
        String path = call.getString("path", "");
        if (!ensureStoragePermission(call, path)) {
            return;
        }
        try {
            File target = resolveExternalStoragePath(path);
            JSArray encodedChunks = call.getArray("chunks");
            if (encodedChunks == null) {
                call.reject("write batch requires chunks");
                return;
            }
            List<byte[]> chunks = new ArrayList<>();
            for (int index = 0; index < encodedChunks.length(); index += 1) {
                chunks.add(Base64.decode(encodedChunks.getString(index), Base64.DEFAULT));
            }
            Boolean append = call.getBoolean("append");
            if (append == null) {
                call.reject("write batch requires append truth");
                return;
            }
            long bytesWritten = StorageFileWriteLogic.writeChunks(target, chunks, append);
            JSObject result = new JSObject();
            result.put("bytesWritten", bytesWritten);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void publishFile(PluginCall call) {
        String sourcePath = call.getString("sourcePath", "");
        String targetPath = call.getString("targetPath", "");
        if (!ensureStoragePermissionForAnyPath(call, sourcePath, targetPath)) {
            return;
        }
        try {
            File source = resolveExternalStoragePath(sourcePath);
            File target = resolveExternalStoragePath(targetPath);
            long expectedBytes = readLongOption(call, "expectedBytes", -1L);
            if (!source.exists() || !source.isFile()) {
                call.reject("Source path is not a file: " + source.getPath());
                return;
            }
            long bytesPublished = StorageFilePublishLogic.publish(source, target, expectedBytes);
            JSObject result = new JSObject();
            result.put("bytesPublished", bytesPublished);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void copyFile(PluginCall call) {
        if (!ensureStoragePermission(call)) {
            return;
        }
        try {
            File source = resolveExternalStoragePath(call.getString("sourcePath", ""));
            File target = resolveExternalStoragePath(call.getString("targetPath", ""));
            if (!source.exists() || !source.isFile()) {
                call.reject("Source path is not a file: " + source.getPath());
                return;
            }
            File parent = target.getParentFile();
            if (parent == null || (!parent.exists() && !parent.mkdirs())) {
                call.reject("Unable to create parent directory: " + target.getPath());
                return;
            }
            File temp = createSiblingTempFile(target);
            long copiedBytes = 0L;
            boolean published = false;
            try (FileOutputStream output = new FileOutputStream(temp, false)) {
                copiedBytes = copyFileToOutput(source, output);
                publishTempFileAtomically(temp, target);
                published = true;
            } finally {
                if (!published && temp.exists()) {
                    temp.delete();
                }
            }
            JSObject result = new JSObject();
            result.put("bytesWritten", copiedBytes);
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void createStableFileSnapshot(PluginCall call) {
        if (!ensureStoragePermission(call)) {
            return;
        }
        try {
            File source = resolveExternalStoragePath(call.getString("sourcePath", ""));
            File snapshot = resolveExternalStoragePath(call.getString("snapshotPath", ""));
            if (!source.exists() || !source.isFile()) {
                call.reject("Source path is not a file: " + source.getPath());
                return;
            }
            long sourceSize = source.length();
            long sourceModified = source.lastModified();
            File temp = createSiblingTempFile(snapshot);
            long copiedBytes = 0L;
            boolean published = false;
            try (FileOutputStream output = new FileOutputStream(temp, false)) {
                copiedBytes = copyFileToOutput(source, output);
                if (copiedBytes != sourceSize || !sameFileIdentity(source, sourceSize, sourceModified)) {
                    throw new IOException("Source file changed while creating snapshot");
                }
                publishTempFileAtomically(temp, snapshot);
                published = true;
            } finally {
                if (!published && temp.exists()) {
                    temp.delete();
                }
            }
            JSObject result = new JSObject();
            result.put("path", snapshot.getPath());
            result.put("size", copiedBytes);
            result.put("modified", snapshot.lastModified());
            call.resolve(result);
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void deleteFile(PluginCall call) {
        String path = call.getString("path", "");
        if (!ensureStoragePermission(call, path)) {
            return;
        }
        try {
            File target = resolveExternalStoragePath(path);
            if (!target.exists()) {
                call.resolve();
                return;
            }
            if (!target.isFile()) {
                call.reject("Path is not a file: " + target.getPath());
                return;
            }
            if (!target.delete()) {
                call.reject("Unable to delete file: " + target.getPath());
                return;
            }
            call.resolve();
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String rawPath = call.getString("path", "");
        String path = rawPath == null ? "" : rawPath.trim();
        if (path.isEmpty()) {
            call.reject("path is required");
            return;
        }
        String rawExplicitMime = call.getString("mimeType", "");
        String explicitMime = rawExplicitMime == null ? "" : rawExplicitMime.trim();
        String rawMode = call.getString("mode", "open");
        String mode = rawMode == null ? "open" : rawMode.trim().toLowerCase(Locale.ROOT);
        try {
            Uri uri;
            String mimeType;
            if (path.startsWith("content://")) {
                uri = Uri.parse(path);
                if (!explicitMime.isEmpty() && !"application/octet-stream".equals(explicitMime)) {
                    mimeType = explicitMime;
                } else {
                    String resolved = getContext().getContentResolver().getType(uri);
                    mimeType = resolved == null || resolved.trim().isEmpty()
                        ? "application/octet-stream"
                        : resolved.trim();
                }
            } else {
                if (!ensureStoragePermission(call, path)) {
                    return;
                }
                File target = resolveExternalStoragePath(path);
                if (!target.exists() || !target.isFile()) {
                    call.reject("Path is not a file: " + target.getPath());
                    return;
                }
                mimeType = explicitMime.isEmpty() || "application/octet-stream".equals(explicitMime)
                    ? guessMimeType(target)
                    : explicitMime;
                uri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    target
                );
            }
            if ("share".equals(mode)) {
                Intent shareIntent = new Intent(Intent.ACTION_SEND);
                shareIntent.setType(mimeType);
                shareIntent.putExtra(Intent.EXTRA_STREAM, uri);
                shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                shareIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(Intent.createChooser(shareIntent, "Share file"));
            } else {
                Intent viewIntent = new Intent(Intent.ACTION_VIEW);
                viewIntent.setDataAndType(uri, mimeType);
                viewIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                viewIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                if ("application/vnd.android.package-archive".equals(mimeType)) {
                    getContext().startActivity(viewIntent);
                } else {
                    getContext().startActivity(Intent.createChooser(viewIntent, "Open file"));
                }
            }
            call.resolve();
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    private String guessMimeType(File target) {
        String name = target.getName();
        int dotIndex = name.lastIndexOf('.');
        if (dotIndex >= 0 && dotIndex + 1 < name.length()) {
            String extension = name.substring(dotIndex + 1).toLowerCase(Locale.ROOT);
            if ("apk".equals(extension)) {
                return "application/vnd.android.package-archive";
            }
            String detected = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
            if (detected != null && !detected.trim().isEmpty()) {
                return detected;
            }
        }
        return "text/plain";
    }

    @PluginMethod
    public void mkdir(PluginCall call) {
        String path = call.getString("path", "");
        if (!ensureStoragePermission(call, path)) {
            return;
        }
        boolean recursive = Boolean.TRUE.equals(call.getBoolean("recursive", false));
        try {
            File target = resolveExternalStoragePath(path);
            if (target.exists()) {
                if (target.isDirectory()) {
                    call.resolve();
                    return;
                }
                call.reject("Path exists and is not a directory: " + target.getPath());
                return;
            }
            boolean created = recursive ? target.mkdirs() : target.mkdir();
            if (!created) {
                call.reject("Unable to create directory: " + target.getPath());
                return;
            }
            call.resolve();
        } catch (Exception error) {
            call.reject(error.getMessage());
        }
    }

    /**
     * Save a base64-encoded file to the public Downloads directory (visible to the
     * user in the system file manager / Downloads app).
     * Android 10+ uses MediaStore.Downloads (no permission required); legacy uses
     * the public Downloads directory (WRITE_EXTERNAL_STORAGE).
     */
    @PluginMethod
    public void saveToDownloads(PluginCall call) {
        String dataBase64 = call.getString("dataBase64");
        String fileName = call.getString("fileName");
        String mimeType = call.getString("mimeType", "application/octet-stream");
        if (dataBase64 == null || fileName == null || fileName.isEmpty()) {
            call.reject("dataBase64 and fileName are required");
            return;
        }
        if (fileName.indexOf('/') >= 0 || fileName.indexOf('\\') >= 0) {
            call.reject("fileName must not contain path separators");
            return;
        }
        try {
            byte[] data = Base64.decode(dataBase64, Base64.DEFAULT);
            String path = saveToPublicDownloads(data, fileName, mimeType);
            JSObject result = new JSObject();
            result.put("path", path);
            call.resolve(result);
        } catch (Exception error) {
            call.reject("save failed: " + error.getMessage());
        }
    }

    private String saveToPublicDownloads(byte[] data, String fileName, String mimeType) throws IOException {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
            values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            Uri collection = MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            Uri item = getContext().getContentResolver().insert(collection, values);
            if (item == null) {
                throw new IOException("MediaStore insert returned null");
            }
            try (OutputStream output = getContext().getContentResolver().openOutputStream(item)) {
                if (output == null) {
                    throw new IOException("MediaStore openOutputStream returned null");
                }
                output.write(data);
            }
            return item.toString();
        }
        File dir = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Unable to create Downloads directory: " + dir.getPath());
        }
        File target = new File(dir, fileName);
        try (FileOutputStream output = new FileOutputStream(target)) {
            output.write(data);
        }
        return target.getAbsolutePath();
    }

    private static final class NonRetryableDownloadException extends IOException {
        NonRetryableDownloadException(String message) {
            super(message);
        }
    }

    private static final class DownloadResult {
        final String path;
        final String uri;
        final long bytes;
        final String fileName;

        DownloadResult(String path, String uri, long bytes, String fileName) {
            this.path = path;
            this.uri = uri;
            this.bytes = bytes;
            this.fileName = fileName;
        }
    }

    private static String sanitizeDownloadFileName(String raw) throws IOException {
        if (raw == null) {
            throw new IOException("fileName is required");
        }
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || ".".equals(trimmed) || "..".equals(trimmed)) {
            throw new IOException("fileName is invalid");
        }
        if (trimmed.indexOf('/') >= 0 || trimmed.indexOf('\\') >= 0 || trimmed.indexOf('\0') >= 0) {
            throw new IOException("fileName must not contain path separators");
        }
        return trimmed;
    }

    private static URL validateHttpDownloadUrl(String raw) throws IOException {
        if (raw == null || raw.trim().isEmpty()) {
            throw new IOException("url is required");
        }
        URL parsed = new URL(raw.trim());
        String protocol = parsed.getProtocol();
        if (!"http".equalsIgnoreCase(protocol) && !"https".equalsIgnoreCase(protocol)) {
            throw new IOException("url must use http:// or https://");
        }
        if (parsed.getHost() == null || parsed.getHost().trim().isEmpty()) {
            throw new IOException("url host is required");
        }
        return parsed;
    }

    private static long parseContentRangeTotal(String contentRange) {
        if (contentRange == null) {
            return -1L;
        }
        int slash = contentRange.lastIndexOf('/');
        if (slash < 0 || slash + 1 >= contentRange.length()) {
            return -1L;
        }
        String totalPart = contentRange.substring(slash + 1).trim();
        if ("*".equals(totalPart) || totalPart.isEmpty()) {
            return -1L;
        }
        try {
            long parsed = Long.parseLong(totalPart);
            return parsed >= 0L ? parsed : -1L;
        } catch (NumberFormatException ignored) {
            return -1L;
        }
    }

    private static long resolveExpectedTotalBytes(long callerTotal, int status, HttpURLConnection conn) {
        if (callerTotal >= 0L) {
            return callerTotal;
        }
        if (status == HttpURLConnection.HTTP_PARTIAL) {
            long fromRange = parseContentRangeTotal(conn.getHeaderField("Content-Range"));
            if (fromRange >= 0L) {
                return fromRange;
            }
        }
        if (status == HttpURLConnection.HTTP_OK) {
            long contentLength = conn.getContentLengthLong();
            if (contentLength >= 0L) {
                return contentLength;
            }
        }
        return -1L;
    }

    private void emitFileDownloadProgress(String requestId, String fileName, long receivedBytes, long totalBytes) {
        JSObject payload = new JSObject();
        if (requestId != null && !requestId.isEmpty()) {
            payload.put("requestId", requestId);
        }
        payload.put("fileName", fileName);
        payload.put("receivedBytes", receivedBytes);
        payload.put("totalBytes", totalBytes);
        notifyListeners("fileDownloadProgress", payload);
    }

    private HttpURLConnection openDownloadConnection(URL url, String token, long offset) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setRequestMethod("GET");
        conn.setConnectTimeout(DOWNLOAD_CONNECT_TIMEOUT_MS);
        conn.setReadTimeout(DOWNLOAD_READ_TIMEOUT_MS);
        conn.setUseCaches(false);
        if (token != null && !token.isEmpty()) {
            conn.setRequestProperty("Authorization", "Bearer " + token);
        }
        if (offset > 0L) {
            conn.setRequestProperty("Range", "bytes=" + offset + "-");
        }
        return conn;
    }

    private void sleepBeforeRetry(int retryIndex) throws IOException {
        try {
            Thread.sleep(Math.min(300L * retryIndex, 1500L));
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new NonRetryableDownloadException("download interrupted");
        }
    }

    private DownloadResult streamUrlToFile(
        URL url,
        String token,
        String fileName,
        String requestId,
        long expectedBytes,
        File targetFile
    ) throws Exception {
        File parent = targetFile.getParentFile();
        if (parent == null || (!parent.exists() && !parent.mkdirs())) {
            throw new IOException("Unable to create parent directory: " + targetFile.getPath());
        }
        File temp = createSiblingTempFile(targetFile);
        boolean published = false;
        long offset = 0L;
        long knownTotal = expectedBytes;
        long lastProgressAt = System.currentTimeMillis();
        byte[] buffer = new byte[DOWNLOAD_BUFFER_BYTES];
        int retries = 0;

        emitFileDownloadProgress(requestId, fileName, 0L, knownTotal);

        try {
            while (true) {
                HttpURLConnection conn = null;
                boolean append = false;
                try {
                    conn = openDownloadConnection(url, token, offset);
                    int status = conn.getResponseCode();
                    if (status == 416 && offset > 0L && expectedBytes >= 0L && offset == expectedBytes) {
                        break;
                    }
                    if (status == HttpURLConnection.HTTP_OK) {
                        if (offset > 0L) {
                            offset = 0L;
                        }
                        append = false;
                    } else if (status == HttpURLConnection.HTTP_PARTIAL && offset > 0L) {
                        append = true;
                    } else if (status == 429 || status == 502 || status == 503 || status == 504) {
                        throw new IOException("Transient HTTP " + status);
                    } else {
                        throw new NonRetryableDownloadException("HTTP " + status);
                    }

                    long resolvedTotal = resolveExpectedTotalBytes(knownTotal, status, conn);
                    if (resolvedTotal >= 0L) {
                        knownTotal = resolvedTotal;
                    }

                    try (InputStream input = conn.getInputStream();
                         FileOutputStream output = new FileOutputStream(temp, append)) {
                        int read;
                        while ((read = input.read(buffer)) != -1) {
                            if (read > 0) {
                                try {
                                    output.write(buffer, 0, read);
                                } catch (IOException writeError) {
                                    throw new NonRetryableDownloadException("write failed: " + writeError.getMessage());
                                }
                                offset += read;
                                if (expectedBytes >= 0L && offset > expectedBytes) {
                                    throw new NonRetryableDownloadException(
                                        "download exceeded expected size: received " + offset + ", expected " + expectedBytes
                                    );
                                }
                                long now = System.currentTimeMillis();
                                if (now - lastProgressAt >= DOWNLOAD_PROGRESS_THROTTLE_MS) {
                                    emitFileDownloadProgress(requestId, fileName, offset, knownTotal);
                                    lastProgressAt = now;
                                }
                            }
                        }
                        try {
                            output.getFD().sync();
                        } catch (IOException syncError) {
                            throw new NonRetryableDownloadException("sync failed: " + syncError.getMessage());
                        }
                    }

                    if (knownTotal >= 0L && offset < knownTotal) {
                        throw new EOFException("stream ended early at " + offset + " of " + knownTotal);
                    }
                    break;
                } catch (NonRetryableDownloadException fatal) {
                    throw fatal;
                } catch (IOException transientError) {
                    if (retries >= DOWNLOAD_MAX_RESUME_RETRIES) {
                        throw transientError;
                    }
                    retries += 1;
                    sleepBeforeRetry(retries);
                } finally {
                    if (conn != null) {
                        conn.disconnect();
                    }
                }
            }

            if (expectedBytes >= 0L && offset != expectedBytes) {
                throw new IOException("download size mismatch: received " + offset + ", expected " + expectedBytes);
            }
            if (!temp.exists() && offset == 0L) {
                try (FileOutputStream emptyOut = new FileOutputStream(temp, false)) {
                    emptyOut.getFD().sync();
                }
            }
            publishTempFileAtomically(temp, targetFile);
            published = true;
            emitFileDownloadProgress(requestId, fileName, offset, knownTotal >= 0L ? knownTotal : offset);
            return new DownloadResult(
                targetFile.getAbsolutePath(),
                Uri.fromFile(targetFile).toString(),
                offset,
                fileName
            );
        } finally {
            if (!published && temp.exists()) {
                temp.delete();
            }
        }
    }

    private Uri resolveMediaStoreCollection(String destination, String mimeType, ContentValues values) {
        String lowerMime = mimeType == null ? "" : mimeType.toLowerCase(Locale.ROOT);
        if ("media".equals(destination)) {
            if (lowerMime.startsWith("image/")) {
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/zterm");
                return MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            }
            if (lowerMime.startsWith("video/")) {
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/zterm");
                return MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            }
            if (lowerMime.startsWith("audio/")) {
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_MUSIC + "/zterm");
                return MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
            }
        }
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
        return MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
    }

    private File resolveLegacyPublicDir(String destination, String mimeType) {
        String lowerMime = mimeType == null ? "" : mimeType.toLowerCase(Locale.ROOT);
        if ("media".equals(destination)) {
            if (lowerMime.startsWith("image/")) {
                return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "zterm");
            }
            if (lowerMime.startsWith("video/")) {
                return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MOVIES), "zterm");
            }
            if (lowerMime.startsWith("audio/")) {
                return new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_MUSIC), "zterm");
            }
        }
        return Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
    }

    private DownloadResult streamUrlToMediaStore(
        URL url,
        String token,
        String fileName,
        String requestId,
        String destination,
        String mimeType,
        long expectedBytes
    ) throws Exception {
        ContentResolver resolver = getContext().getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, fileName);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mimeType);
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri collection = resolveMediaStoreCollection(destination, mimeType, values);
        Uri item = resolver.insert(collection, values);
        if (item == null) {
            throw new IOException("MediaStore insert returned null");
        }

        boolean completed = false;
        long offset = 0L;
        long knownTotal = expectedBytes;
        long lastProgressAt = System.currentTimeMillis();
        byte[] buffer = new byte[DOWNLOAD_BUFFER_BYTES];
        int retries = 0;

        emitFileDownloadProgress(requestId, fileName, 0L, knownTotal);

        try {
            while (true) {
                HttpURLConnection conn = null;
                boolean append = false;
                try {
                    conn = openDownloadConnection(url, token, offset);
                    int status = conn.getResponseCode();
                    if (status == 416 && offset > 0L && expectedBytes >= 0L && offset == expectedBytes) {
                        break;
                    }
                    if (status == HttpURLConnection.HTTP_OK) {
                        if (offset > 0L) {
                            offset = 0L;
                        }
                        append = false;
                    } else if (status == HttpURLConnection.HTTP_PARTIAL && offset > 0L) {
                        append = true;
                    } else if (status == 429 || status == 502 || status == 503 || status == 504) {
                        throw new IOException("Transient HTTP " + status);
                    } else {
                        throw new NonRetryableDownloadException("HTTP " + status);
                    }

                    long resolvedTotal = resolveExpectedTotalBytes(knownTotal, status, conn);
                    if (resolvedTotal >= 0L) {
                        knownTotal = resolvedTotal;
                    }

                    OutputStream output;
                    try {
                        output = resolver.openOutputStream(item, append ? "wa" : "w");
                    } catch (Exception openError) {
                        if (append) {
                            offset = 0L;
                            throw new IOException("MediaStore append unsupported, restarting: " + openError.getMessage());
                        }
                        throw new NonRetryableDownloadException("MediaStore openOutputStream failed: " + openError.getMessage());
                    }
                    if (output == null) {
                        throw new NonRetryableDownloadException("MediaStore openOutputStream returned null");
                    }

                    try (InputStream input = conn.getInputStream();
                         OutputStream out = output) {
                        int read;
                        while ((read = input.read(buffer)) != -1) {
                            if (read > 0) {
                                try {
                                    out.write(buffer, 0, read);
                                } catch (IOException writeError) {
                                    throw new NonRetryableDownloadException("write failed: " + writeError.getMessage());
                                }
                                offset += read;
                                if (expectedBytes >= 0L && offset > expectedBytes) {
                                    throw new NonRetryableDownloadException(
                                        "download exceeded expected size: received " + offset + ", expected " + expectedBytes
                                    );
                                }
                                long now = System.currentTimeMillis();
                                if (now - lastProgressAt >= DOWNLOAD_PROGRESS_THROTTLE_MS) {
                                    emitFileDownloadProgress(requestId, fileName, offset, knownTotal);
                                    lastProgressAt = now;
                                }
                            }
                        }
                        out.flush();
                    }

                    if (knownTotal >= 0L && offset < knownTotal) {
                        throw new EOFException("stream ended early at " + offset + " of " + knownTotal);
                    }
                    break;
                } catch (NonRetryableDownloadException fatal) {
                    throw fatal;
                } catch (IOException transientError) {
                    if (retries >= DOWNLOAD_MAX_RESUME_RETRIES) {
                        throw transientError;
                    }
                    retries += 1;
                    sleepBeforeRetry(retries);
                } finally {
                    if (conn != null) {
                        conn.disconnect();
                    }
                }
            }

            if (expectedBytes >= 0L && offset != expectedBytes) {
                throw new IOException("download size mismatch: received " + offset + ", expected " + expectedBytes);
            }

            ContentValues finish = new ContentValues();
            finish.put(MediaStore.MediaColumns.IS_PENDING, 0);
            resolver.update(item, finish, null, null);
            completed = true;

            emitFileDownloadProgress(requestId, fileName, offset, knownTotal >= 0L ? knownTotal : offset);
            return new DownloadResult(item.toString(), item.toString(), offset, fileName);
        } finally {
            if (!completed) {
                try {
                    resolver.delete(item, null, null);
                } catch (Exception ignored) {
                    // Best-effort cleanup of failed pending MediaStore entry.
                }
            }
        }
    }

    /**
     * Stream an HTTP/HTTPS URL directly into local storage (MediaStore, public Downloads,
     * app cache, or an explicit validated targetPath) using a reusable 64 KiB byte[] buffer
     * on a background executor thread without JS RAM buffering or Base64 encoding.
     */
    @PluginMethod
    public void downloadUrlToFile(PluginCall call) {
        final URL parsedUrl;
        final String fileName;
        final String destination;
        final long expectedBytes;
        try {
            parsedUrl = validateHttpDownloadUrl(call.getString("url"));
            fileName = sanitizeDownloadFileName(call.getString("fileName"));
            String rawDestination = call.getString("destination");
            destination = rawDestination == null ? "" : rawDestination.trim().toLowerCase(Locale.ROOT);
            if (!"downloads".equals(destination) && !"cache".equals(destination) && !"media".equals(destination)) {
                call.reject("destination must be downloads, cache, or media");
                return;
            }
            expectedBytes = readLongOption(call, "totalBytes", -1L);
            if (expectedBytes < -1L) {
                call.reject("totalBytes must be non-negative");
                return;
            }
        } catch (Exception error) {
            call.reject(error.getMessage());
            return;
        }

        String rawToken = call.getString("token");
        final String token = rawToken == null ? "" : rawToken.trim();
        String rawMime = call.getString("mimeType");
        final String mimeType = rawMime == null || rawMime.trim().isEmpty()
            ? "application/octet-stream"
            : rawMime.trim();
        String rawRequestId = call.getString("requestId");
        final String requestId = rawRequestId == null ? "" : rawRequestId.trim();
        String rawTargetPath = call.getString("targetPath");
        final String targetPath = rawTargetPath == null ? "" : rawTargetPath.trim();

        final File explicitTarget;
        if (!targetPath.isEmpty()) {
            if (!ensureStoragePermission(call, targetPath)) {
                return;
            }
            try {
                explicitTarget = resolveExternalStoragePath(targetPath);
            } catch (Exception error) {
                call.reject(error.getMessage());
                return;
            }
        } else {
            explicitTarget = null;
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q && !"cache".equals(destination)) {
                if (!ensureStoragePermission(call)) {
                    return;
                }
            }
        }

        downloadExecutor.execute(() -> {
            try {
                DownloadResult outcome;
                if (explicitTarget != null) {
                    outcome = streamUrlToFile(parsedUrl, token, fileName, requestId, expectedBytes, explicitTarget);
                } else if ("cache".equals(destination)) {
                    File cacheDir = new File(getContext().getCacheDir(), "downloads");
                    File cacheTarget = new File(cacheDir, fileName);
                    outcome = streamUrlToFile(parsedUrl, token, fileName, requestId, expectedBytes, cacheTarget);
                } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    outcome = streamUrlToMediaStore(parsedUrl, token, fileName, requestId, destination, mimeType, expectedBytes);
                } else {
                    File publicDir = resolveLegacyPublicDir(destination, mimeType);
                    File legacyTarget = new File(publicDir, fileName);
                    outcome = streamUrlToFile(parsedUrl, token, fileName, requestId, expectedBytes, legacyTarget);
                }

                JSObject result = new JSObject();
                result.put("path", outcome.path);
                result.put("uri", outcome.uri);
                result.put("bytes", outcome.bytes);
                result.put("fileName", outcome.fileName);
                call.resolve(result);
            } catch (Exception error) {
                String message = error.getMessage();
                call.reject(message == null || message.isEmpty() ? "download failed" : message);
            }
        });
    }
}
