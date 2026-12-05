package com.zterm.android;

import android.Manifest;
import android.content.pm.PackageManager;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Process;
import android.util.Base64;
import android.util.Log;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.util.concurrent.atomic.AtomicBoolean;

@CapacitorPlugin(
    name = "VirtualMicAudio",
    permissions = {
        @Permission(strings = { Manifest.permission.RECORD_AUDIO }, alias = "microphone")
    }
)
public class VirtualMicAudioPlugin extends Plugin {
    private static final String TAG = "ZTermVirtualMicAudio";
    private static final int DEFAULT_SAMPLE_RATE = 16000;
    private static final int FRAME_MS = 20;

    private final AtomicBoolean capturing = new AtomicBoolean(false);
    private Thread captureThread;
    private AudioRecord audioRecord;

    @PluginMethod
    public void checkPermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", hasRecordAudioPermission());
        call.resolve(ret);
    }

    @PluginMethod
    public void ensurePermission(PluginCall call) {
        if (hasRecordAudioPermission()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", getPermissionState("microphone") == PermissionState.GRANTED || hasRecordAudioPermission());
        call.resolve(ret);
    }

    @PluginMethod
    public void startCapture(PluginCall call) {
        if (!hasRecordAudioPermission()) {
            call.reject("RECORD_AUDIO permission not granted");
            return;
        }
        if (capturing.get()) {
            JSObject ret = new JSObject();
            ret.put("started", true);
            call.resolve(ret);
            return;
        }

        int requestedRate = call.getInt("sampleRate", DEFAULT_SAMPLE_RATE);
        final int sampleRate = (requestedRate >= 8000 && requestedRate <= 48000) ? requestedRate : DEFAULT_SAMPLE_RATE;
        final int frameBytes = (sampleRate * FRAME_MS / 1000) * 2; // mono 16-bit PCM
        final int minBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        );
        if (minBuf <= 0) {
            call.reject("Unsupported AudioRecord configuration");
            return;
        }

        final int bufferSize = Math.max(minBuf, frameBytes * 2);
        AudioRecord record = createAudioRecord(sampleRate, bufferSize);
        if (record == null || record.getState() != AudioRecord.STATE_INITIALIZED) {
            if (record != null) {
                record.release();
            }
            call.reject("Failed to initialize AudioRecord");
            return;
        }

        audioRecord = record;
        capturing.set(true);
        try {
            VirtualMicForegroundService.start(getContext());
        } catch (Throwable t) {
            Log.w(TAG, "VirtualMicForegroundService start failed", t);
        }
        try {
            record.startRecording();
        } catch (Throwable t) {
            capturing.set(false);
            record.release();
            audioRecord = null;
            call.reject("Failed to start AudioRecord: " + t.getMessage());
            return;
        }

        captureThread = new Thread(() -> runCaptureLoop(record, frameBytes), "zterm-virtual-mic-capture");
        captureThread.start();

        JSObject ret = new JSObject();
        ret.put("started", true);
        ret.put("sampleRate", sampleRate);
        call.resolve(ret);
    }

    @PluginMethod
    public void stopCapture(PluginCall call) {
        stopInternal();
        JSObject ret = new JSObject();
        ret.put("stopped", true);
        call.resolve(ret);
    }

    @Override
    protected void handleOnDestroy() {
        stopInternal();
        super.handleOnDestroy();
    }

    private boolean hasRecordAudioPermission() {
        return ContextCompat.checkSelfPermission(getContext(), Manifest.permission.RECORD_AUDIO)
            == PackageManager.PERMISSION_GRANTED;
    }

    private AudioRecord createAudioRecord(int sampleRate, int bufferSize) {
        try {
            AudioRecord voiceComm = new AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufferSize
            );
            if (voiceComm.getState() == AudioRecord.STATE_INITIALIZED) {
                return voiceComm;
            }
            voiceComm.release();
        } catch (SecurityException se) {
            Log.w(TAG, "AudioRecord VOICE_COMMUNICATION denied", se);
            return null;
        } catch (Throwable ignored) {
            // Fall through to MIC source
        }
        try {
            return new AudioRecord(
                MediaRecorder.AudioSource.MIC,
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufferSize
            );
        } catch (SecurityException se) {
            Log.w(TAG, "AudioRecord MIC denied", se);
            return null;
        }
    }

    private void runCaptureLoop(AudioRecord record, int frameBytes) {
        try {
            Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO);
        } catch (Throwable ignored) {
        }
        byte[] buffer = new byte[frameBytes];
        int seq = 0;
        while (capturing.get()) {
            int offset = 0;
            while (offset < frameBytes && capturing.get()) {
                int read = record.read(buffer, offset, frameBytes - offset);
                if (read <= 0) {
                    break;
                }
                offset += read;
            }
            if (!capturing.get() || offset <= 0) {
                continue;
            }
            seq += 1;
            String encoded = Base64.encodeToString(buffer, 0, offset, Base64.NO_WRAP);
            JSObject event = new JSObject();
            event.put("seq", seq);
            event.put("dataBase64", encoded);
            notifyListeners("audioFrame", event);
        }
    }

    private void stopInternal() {
        capturing.set(false);
        try {
            VirtualMicForegroundService.stop(getContext());
        } catch (Throwable ignored) {
        }
        AudioRecord record = audioRecord;
        audioRecord = null;
        if (record != null) {
            try {
                if (record.getRecordingState() == AudioRecord.RECORDSTATE_RECORDING) {
                    record.stop();
                }
            } catch (Throwable ignored) {
            }
            try {
                record.release();
            } catch (Throwable ignored) {
            }
        }
        Thread thread = captureThread;
        captureThread = null;
        if (thread != null && thread != Thread.currentThread()) {
            try {
                thread.join(250);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
    }
}
