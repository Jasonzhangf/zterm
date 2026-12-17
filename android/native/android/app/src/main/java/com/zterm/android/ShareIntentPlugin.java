package com.zterm.android;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import androidx.activity.result.ActivityResult;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@CapacitorPlugin(name = "ShareIntent")
public class ShareIntentPlugin extends Plugin {
    private static final String TAG = "ShareIntentPlugin";
    private static final String INBOX_DIR_NAME = "zterm-shared-inbox";
    private JSObject pendingShare = null;

    @Override
    public void load() {
        Activity activity = getActivity();
        if (activity != null) {
            processIncomingIntent(activity.getIntent(), false);
        }
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        processIncomingIntent(intent, true);
    }

    private void processIncomingIntent(Intent intent, boolean emitEvent) {
        if (intent == null) return;
        String action = intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            return;
        }

        List<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri single = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (single != null) uris.add(single);
        } else {
            ArrayList<Uri> multi = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (multi != null) uris.addAll(multi);
        }

        String sharedText = intent.getStringExtra(Intent.EXTRA_TEXT);
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);

        JSArray items = new JSArray();
        for (Uri uri : uris) {
            JSObject copied = copyUriToInbox(uri);
            if (copied != null) {
                items.put(copied);
            }
        }

        if (items.length() == 0 && (sharedText == null || sharedText.isEmpty())) {
            return;
        }

        JSObject payload = new JSObject();
        payload.put("items", items);
        if (sharedText != null && !sharedText.isEmpty()) {
            payload.put("text", sharedText);
        }
        if (subject != null && !subject.isEmpty()) {
            payload.put("subject", subject);
        }
        payload.put("receivedAt", System.currentTimeMillis());

        this.pendingShare = payload;
        if (emitEvent) {
            notifyListeners("shareReceived", payload);
        }
    }

    private File getInboxRoot() {
        File root = new File(getContext().getCacheDir(), INBOX_DIR_NAME);
        if (!root.exists()) {
            root.mkdirs();
        }
        return root;
    }

    private String sanitizeFileName(String rawName) {
        if (rawName == null || rawName.trim().isEmpty()) {
            return "shared-file";
        }
        String base = new File(rawName.trim()).getName();
        return base.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_");
    }

    private String resolveDisplayName(Uri uri) {
        ContentResolver resolver = getContext().getContentResolver();
        try (Cursor cursor = resolver.query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
            if (cursor != null && cursor.moveToFirst()) {
                int idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (idx >= 0) {
                    String name = cursor.getString(idx);
                    if (name != null && !name.trim().isEmpty()) {
                        return sanitizeFileName(name);
                    }
                }
            }
        } catch (Exception e) {
            Log.w(TAG, "Failed to query display name for uri=" + uri, e);
        }
        String lastSegment = uri.getLastPathSegment();
        return sanitizeFileName(lastSegment);
    }

    private JSObject copyUriToInbox(Uri uri) {
        if (uri == null) return null;
        ContentResolver resolver = getContext().getContentResolver();
        String fileName = resolveDisplayName(uri);
        String mimeType = resolver.getType(uri);
        if (mimeType == null || mimeType.isEmpty()) {
            mimeType = "application/octet-stream";
        }

        File itemDir = new File(getInboxRoot(), UUID.randomUUID().toString());
        if (!itemDir.exists()) {
            itemDir.mkdirs();
        }
        File destFile = new File(itemDir, fileName);

        long totalBytes = 0L;
        byte[] buffer = new byte[64 * 1024];
        try (InputStream in = resolver.openInputStream(uri);
             FileOutputStream out = new FileOutputStream(destFile)) {
            if (in == null) {
                return null;
            }
            int n;
            while ((n = in.read(buffer)) != -1) {
                out.write(buffer, 0, n);
                totalBytes += n;
            }
            out.flush();
        } catch (Exception e) {
            Log.e(TAG, "Failed to copy shared uri=" + uri, e);
            return null;
        }

        JSObject item = new JSObject();
        item.put("fileName", fileName);
        item.put("mimeType", mimeType);
        item.put("bytes", totalBytes);
        item.put("cachePath", destFile.getAbsolutePath());
        return item;
    }

    @PluginMethod
    public void getPendingShare(PluginCall call) {
        JSObject result = new JSObject();
        if (this.pendingShare != null) {
            result.put("share", this.pendingShare);
            this.pendingShare = null;
        } else {
            result.put("share", JSObject.NULL);
        }
        call.resolve(result);
    }

    @PluginMethod
    public void pickAnyFiles(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.setType("*/*");
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(call, intent, "onPickAnyFilesResult");
        } catch (Exception e) {
            call.reject("无法打开文件选择器: " + e.getMessage());
        }
    }

    @ActivityCallback
    private void onPickAnyFilesResult(PluginCall call, ActivityResult result) {
        if (result == null || result.getResultCode() != Activity.RESULT_OK) {
            JSObject empty = new JSObject();
            empty.put("canceled", true);
            empty.put("items", new JSArray());
            call.resolve(empty);
            return;
        }
        Intent data = result.getData();
        JSArray items = new JSArray();
        if (data != null) {
            if (data.getClipData() != null) {
                int count = data.getClipData().getItemCount();
                for (int i = 0; i < count; i++) {
                    Uri uri = data.getClipData().getItemAt(i).getUri();
                    JSObject copied = copyUriToInbox(uri);
                    if (copied != null) items.put(copied);
                }
            } else if (data.getData() != null) {
                JSObject copied = copyUriToInbox(data.getData());
                if (copied != null) items.put(copied);
            }
        }
        JSObject res = new JSObject();
        res.put("canceled", false);
        res.put("items", items);
        call.resolve(res);
    }

    @PluginMethod
    public void readSharedFileChunk(PluginCall call) {
        String cachePath = call.getString("cachePath");
        Integer offsetObj = call.getInt("offset", 0);
        Integer lengthObj = call.getInt("length", 65536);
        int offset = offsetObj != null ? Math.max(0, offsetObj) : 0;
        int length = lengthObj != null ? Math.max(1, Math.min(lengthObj, 512 * 1024)) : 65536;

        if (cachePath == null || cachePath.isEmpty()) {
            call.reject("missing cachePath");
            return;
        }
        try {
            File target = new File(cachePath).getCanonicalFile();
            File root = getInboxRoot().getCanonicalFile();
            if (!target.getPath().startsWith(root.getPath() + File.separator) || !target.isFile()) {
                call.reject("invalid cachePath");
                return;
            }
            long fileLen = target.length();
            if (offset >= fileLen) {
                JSObject res = new JSObject();
                res.put("dataBase64", "");
                res.put("bytesRead", 0);
                res.put("eof", true);
                call.resolve(res);
                return;
            }
            int toRead = (int) Math.min(length, fileLen - offset);
            byte[] buf = new byte[toRead];
            try (FileInputStream fis = new FileInputStream(target)) {
                long skipped = fis.skip(offset);
                while (skipped < offset) {
                    long s = fis.skip(offset - skipped);
                    if (s <= 0) break;
                    skipped += s;
                }
                int read = 0;
                while (read < toRead) {
                    int n = fis.read(buf, read, toRead - read);
                    if (n < 0) break;
                    read += n;
                }
                String b64 = Base64.encodeToString(buf, 0, read, Base64.NO_WRAP);
                JSObject res = new JSObject();
                res.put("dataBase64", b64);
                res.put("bytesRead", read);
                res.put("eof", offset + read >= fileLen);
                call.resolve(res);
            }
        } catch (Exception e) {
            call.reject("readSharedFileChunk failed: " + e.getMessage());
        }
    }

    @PluginMethod
    public void clearSharedFile(PluginCall call) {
        String cachePath = call.getString("cachePath");
        if (cachePath == null || cachePath.isEmpty()) {
            call.resolve();
            return;
        }
        try {
            File target = new File(cachePath).getCanonicalFile();
            File root = getInboxRoot().getCanonicalFile();
            if (target.getPath().startsWith(root.getPath() + File.separator)) {
                File parent = target.getParentFile();
                target.delete();
                if (parent != null && !parent.equals(root)) {
                    parent.delete();
                }
            }
        } catch (Exception ignored) {
        }
        call.resolve();
    }
}
