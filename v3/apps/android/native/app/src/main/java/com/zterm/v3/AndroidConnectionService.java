package com.zterm.v3;

import android.app.Service;
import android.content.Intent;
import android.os.Binder;
import android.os.IBinder;

import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Single-owner Android transport flow-control and generation-fencing service.
 *
 * All watermark and chunk budgets are generated from
 * {@code v3/config/contracts/file-transfer-throughput.json} into {@link BuildConfig}.
 * OPEN send congestion applies hysteresis backpressure and never triggers reconnect.
 */
public final class AndroidConnectionService extends Service {
    public static final class FlowSnapshot {
        public final long generation;
        public final long nativeBufferedBytes;
        public final long serviceQueuedBytes;
        public final long totalQueuedBytes;
        public final boolean backpressured;
        public final boolean triggersReconnect;

        FlowSnapshot(
                long generation,
                long nativeBufferedBytes,
                long serviceQueuedBytes,
                long totalQueuedBytes,
                boolean backpressured
        ) {
            this.generation = generation;
            this.nativeBufferedBytes = nativeBufferedBytes;
            this.serviceQueuedBytes = serviceQueuedBytes;
            this.totalQueuedBytes = totalQueuedBytes;
            this.backpressured = backpressured;
            this.triggersReconnect = false;
        }
    }

    public final class LocalBinder extends Binder {
        public AndroidConnectionService getService() {
            return AndroidConnectionService.this;
        }
    }

    private final IBinder binder = new LocalBinder();
    private final AtomicLong activeGeneration = new AtomicLong(0L);
    private final AtomicBoolean backpressured = new AtomicBoolean(false);

    @Override
    public IBinder onBind(Intent intent) {
        return binder;
    }

    public int getSendHighWatermarkBytes() {
        return BuildConfig.SEND_HIGH_WATERMARK_BYTES;
    }

    public int getSendLowWatermarkBytes() {
        return BuildConfig.SEND_LOW_WATERMARK_BYTES;
    }

    public int getWireChunkBytes() {
        return BuildConfig.WIRE_CHUNK_BYTES;
    }

    public int getUploadWindowChunks() {
        return BuildConfig.UPLOAD_WINDOW_CHUNKS;
    }

    public long currentGeneration() {
        return activeGeneration.get();
    }

    public long nextGeneration() {
        backpressured.set(false);
        return activeGeneration.incrementAndGet();
    }

    public boolean acceptsGeneration(long candidateGeneration) {
        return candidateGeneration == activeGeneration.get();
    }

    public synchronized FlowSnapshot updateFlowState(
            long candidateGeneration,
            long nativeBufferedBytes,
            long serviceQueuedBytes
    ) {
        if (!acceptsGeneration(candidateGeneration)) {
            return new FlowSnapshot(activeGeneration.get(), 0L, 0L, 0L, backpressured.get());
        }
        long clampedNative = Math.max(0L, nativeBufferedBytes);
        long clampedService = Math.max(0L, serviceQueuedBytes);
        long total = clampedNative + clampedService;
        boolean paused = total >= getSendHighWatermarkBytes()
                || (backpressured.get() && total > getSendLowWatermarkBytes());
        backpressured.set(paused);
        return new FlowSnapshot(candidateGeneration, clampedNative, clampedService, total, paused);
    }
}
