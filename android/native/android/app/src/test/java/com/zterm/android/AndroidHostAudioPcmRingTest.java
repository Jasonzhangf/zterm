package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import org.junit.Test;

public class AndroidHostAudioPcmRingTest {
    @Test
    public void dropOldestOverflowRetainsNewest60Ms() {
        AndroidHostAudioPcmRing ring = new AndroidHostAudioPcmRing();
        int totalFrames = AndroidHostAudioPcmRing.CAPACITY_FRAMES + 480; // 70 ms
        byte[] pcm = new byte[totalFrames * AndroidHostAudioPcmRing.BYTES_PER_FRAME];
        ByteBuffer bb = ByteBuffer.wrap(pcm).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < totalFrames; i++) {
            short sample = (short) i;
            bb.putShort(sample);
            bb.putShort(sample);
        }

        ring.pushPcm16(pcm, pcm.length, 48_000, 2);
        assertEquals(AndroidHostAudioPcmRing.CAPACITY_BYTES, ring.availableBytes());
        assertEquals(480 * AndroidHostAudioPcmRing.BYTES_PER_FRAME, ring.droppedBytes());

        ByteBuffer out = ByteBuffer.allocate(AndroidHostAudioPcmRing.CAPACITY_BYTES).order(ByteOrder.LITTLE_ENDIAN);
        int read = ring.drain10ms(out, out.capacity());
        assertEquals(AndroidHostAudioPcmRing.CAPACITY_BYTES, read);
        assertEquals((short) 480, out.getShort(0));
        assertEquals((short) 480, out.getShort(2));
        int lastOffset = (AndroidHostAudioPcmRing.CAPACITY_FRAMES - 1) * AndroidHostAudioPcmRing.BYTES_PER_FRAME;
        assertEquals((short) (totalFrames - 1), out.getShort(lastOffset));
    }

    @Test
    public void converts24kMonoTo48kStereoAndZeroPadsUnderrun() {
        AndroidHostAudioPcmRing ring = new AndroidHostAudioPcmRing();
        byte[] mono = new byte[240 * 2]; // 10 ms at 24 kHz mono
        ByteBuffer bb = ByteBuffer.wrap(mono).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < 240; i++) {
            bb.putShort((short) 1234);
        }

        ring.pushPcm16(mono, mono.length, 24_000, 1);
        assertEquals(480 * 4, ring.availableBytes());

        ByteBuffer out = ByteBuffer.allocate(960 * 4).order(ByteOrder.LITTLE_ENDIAN); // 20 ms requested -> half zero-pad
        int read = ring.drain10ms(out, out.capacity());
        assertEquals(480 * 4, read);
        assertEquals((short) 1234, out.getShort(0));
        assertEquals((short) 1234, out.getShort(2));
        assertEquals((short) 0, out.getShort(480 * 4));
    }

    @Test
    public void engineContainsNoLegacyZau1OrRemoteAudioDataFallback() throws Exception {
        Path source = Paths.get("src/main/java/com/zterm/android/AndroidMediaHostEngine.java");
        assertTrue("Expected source at " + source.toAbsolutePath(), Files.exists(source));
        String content = new String(Files.readAllBytes(source), StandardCharsets.UTF_8);
        assertFalse("ZAU1_MAGIC must be removed", content.contains("ZAU1_MAGIC"));
        assertFalse("encodeZau1BinaryFrame must be removed", content.contains("encodeZau1BinaryFrame"));
        assertFalse("remote-audio-data fallback must be removed", content.contains("remote-audio-data"));
        assertFalse("broadcastAudioChunk must be removed", content.contains("broadcastAudioChunk"));
    }

    @Test
    public void passesThrough48kStereo10msFramesWithoutResampling() {
        AndroidHostAudioPcmRing ring = new AndroidHostAudioPcmRing();
        byte[] frame10ms = new byte[1920]; // 480 frames * 2 channels * 2 bytes
        ByteBuffer bb = ByteBuffer.wrap(frame10ms).order(ByteOrder.LITTLE_ENDIAN);
        for (int i = 0; i < 480; i++) {
            bb.putShort((short) (1000 + i));
            bb.putShort((short) (-1000 - i));
        }

        ring.pushPcm16(frame10ms, frame10ms.length, 48_000, 2);
        assertEquals(1920, ring.availableBytes());
        assertEquals(0, ring.droppedBytes());

        ByteBuffer out = ByteBuffer.allocate(1920).order(ByteOrder.LITTLE_ENDIAN);
        assertEquals(1920, ring.drain10ms(out, 1920));
        assertEquals((short) 1000, out.getShort(0));
        assertEquals((short) -1000, out.getShort(2));
        assertEquals((short) 1479, out.getShort(1916));
        assertEquals((short) -1479, out.getShort(1918));
    }
}
