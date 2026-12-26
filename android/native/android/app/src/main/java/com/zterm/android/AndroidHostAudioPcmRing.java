package com.zterm.android;

import java.nio.ByteBuffer;
import java.util.Arrays;

/**
 * Bounded drop-oldest 48 kHz stereo PCM16 ring buffer bridging Android host
 * audio capture (`AudioPlaybackCapture` or privileged worker) into WebRTC's
 * `JavaAudioDeviceModule` `AudioBufferCallback` (10 ms native Opus frames).
 *
 * When a producer write overflows the 60 ms capacity, the read cursor advances
 * to drop the oldest frames so newest audio always survives.
 */
final class AndroidHostAudioPcmRing {
    static final int TARGET_SAMPLE_RATE = 48_000;
    static final int TARGET_CHANNELS = 2;
    static final int BYTES_PER_SAMPLE = 2;
    static final int BYTES_PER_FRAME = TARGET_CHANNELS * BYTES_PER_SAMPLE;
    static final int CAPACITY_MS = 60;
    static final int CAPACITY_FRAMES = (TARGET_SAMPLE_RATE * CAPACITY_MS) / 1000;
    static final int CAPACITY_BYTES = CAPACITY_FRAMES * BYTES_PER_FRAME;

    private final byte[] ring = new byte[CAPACITY_BYTES];
    private int readPos = 0;
    private int writePos = 0;
    private int availableBytes = 0;
    private int droppedBytes = 0;

    synchronized void clear() {
        readPos = 0;
        writePos = 0;
        availableBytes = 0;
    }

    synchronized int availableBytes() {
        return availableBytes;
    }

    synchronized int droppedBytes() {
        return droppedBytes;
    }

    /**
     * Pushes interleaved PCM16LE samples into the ring, converting sample rate
     * and mono->stereo if the source does not already match 48 kHz stereo.
     */
    synchronized void pushPcm16(byte[] pcm, int length, int srcSampleRate, int srcChannels) {
        if (pcm == null || length <= 0 || srcSampleRate <= 0 || srcChannels <= 0) {
            return;
        }
        int boundedLen = Math.min(length, pcm.length);
        int srcBytesPerFrame = srcChannels * BYTES_PER_SAMPLE;
        int srcFrames = boundedLen / srcBytesPerFrame;
        if (srcFrames <= 0) {
            return;
        }

        if (srcSampleRate == TARGET_SAMPLE_RATE && srcChannels == TARGET_CHANNELS) {
            writeBytesDropOldest(pcm, 0, srcFrames * BYTES_PER_FRAME);
            return;
        }

        int dstFrames = Math.max(1, (int) Math.round(((double) srcFrames * TARGET_SAMPLE_RATE) / srcSampleRate));
        byte[] converted = new byte[dstFrames * BYTES_PER_FRAME];
        double ratio = srcFrames == 1 ? 0.0 : ((double) (srcFrames - 1)) / Math.max(1, dstFrames - 1);
        for (int i = 0; i < dstFrames; i++) {
            double srcPos = srcFrames == 1 ? 0.0 : i * ratio;
            int idx0 = Math.min(srcFrames - 1, (int) srcPos);
            int idx1 = Math.min(srcFrames - 1, idx0 + 1);
            double frac = srcPos - idx0;

            short left = interpolateSample(pcm, idx0, idx1, frac, srcChannels, 0);
            short right = srcChannels >= 2
                ? interpolateSample(pcm, idx0, idx1, frac, srcChannels, 1)
                : left;
            int outOffset = i * BYTES_PER_FRAME;
            converted[outOffset] = (byte) (left & 0xFF);
            converted[outOffset + 1] = (byte) ((left >>> 8) & 0xFF);
            converted[outOffset + 2] = (byte) (right & 0xFF);
            converted[outOffset + 3] = (byte) ((right >>> 8) & 0xFF);
        }
        writeBytesDropOldest(converted, 0, converted.length);
    }

    /**
     * Drains up to `dstBytes` into `out` and zero-pads any remainder on underrun.
     * Returns the number of real PCM bytes copied.
     */
    synchronized int drain10ms(ByteBuffer out, int dstBytes) {
        if (out == null || dstBytes <= 0) {
            return 0;
        }
        int targetLen = Math.min(dstBytes, out.capacity());
        int toRead = Math.min(targetLen, availableBytes);
        byte[] tmp = new byte[targetLen];
        if (toRead > 0) {
            int firstChunk = Math.min(toRead, CAPACITY_BYTES - readPos);
            System.arraycopy(ring, readPos, tmp, 0, firstChunk);
            if (toRead > firstChunk) {
                System.arraycopy(ring, 0, tmp, firstChunk, toRead - firstChunk);
            }
            readPos = (readPos + toRead) % CAPACITY_BYTES;
            availableBytes -= toRead;
        }
        if (toRead < targetLen) {
            Arrays.fill(tmp, toRead, targetLen, (byte) 0);
        }
        out.clear();
        out.put(tmp, 0, targetLen);
        out.flip();
        return toRead;
    }

    private void writeBytesDropOldest(byte[] src, int offset, int length) {
        int srcOffset = offset;
        int remaining = length;
        if (remaining >= CAPACITY_BYTES) {
            int drop = availableBytes + (remaining - CAPACITY_BYTES);
            droppedBytes += drop;
            srcOffset += remaining - CAPACITY_BYTES;
            remaining = CAPACITY_BYTES;
            readPos = 0;
            writePos = 0;
            availableBytes = 0;
        } else if (availableBytes + remaining > CAPACITY_BYTES) {
            int overflow = (availableBytes + remaining) - CAPACITY_BYTES;
            // Keep 4-byte frame alignment when dropping oldest bytes.
            overflow = (overflow + (BYTES_PER_FRAME - 1)) & ~(BYTES_PER_FRAME - 1);
            overflow = Math.min(overflow, availableBytes);
            readPos = (readPos + overflow) % CAPACITY_BYTES;
            availableBytes -= overflow;
            droppedBytes += overflow;
        }
        int firstChunk = Math.min(remaining, CAPACITY_BYTES - writePos);
        System.arraycopy(src, srcOffset, ring, writePos, firstChunk);
        if (remaining > firstChunk) {
            System.arraycopy(src, srcOffset + firstChunk, ring, 0, remaining - firstChunk);
        }
        writePos = (writePos + remaining) % CAPACITY_BYTES;
        availableBytes += remaining;
    }

    private static short interpolateSample(byte[] pcm, int idx0, int idx1, double frac, int channels, int ch) {
        short s0 = readI16Le(pcm, (idx0 * channels + ch) * BYTES_PER_SAMPLE);
        short s1 = readI16Le(pcm, (idx1 * channels + ch) * BYTES_PER_SAMPLE);
        int val = (int) Math.round(s0 + (s1 - s0) * frac);
        if (val > Short.MAX_VALUE) {
            return Short.MAX_VALUE;
        }
        if (val < Short.MIN_VALUE) {
            return Short.MIN_VALUE;
        }
        return (short) val;
    }

    private static short readI16Le(byte[] pcm, int offset) {
        int lo = pcm[offset] & 0xFF;
        int hi = pcm[offset + 1] << 8;
        return (short) (hi | lo);
    }
}
