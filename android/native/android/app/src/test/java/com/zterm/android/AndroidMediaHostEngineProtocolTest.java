package com.zterm.android;

import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

public class AndroidMediaHostEngineProtocolTest {

    @Test
    public void buildInputAckEnvelope_echoesControlAndTargetOnSuccess() throws Exception {
        JSONObject msg = AndroidMediaHostEngine.buildInputAckEnvelope(
            "stream-42",
            "android-display:0:display:0",
            1,
            "rw-input-123-7",
            true,
            null,
            9L,
            1_798_250_000_000L
        );

        assertEquals("remote-window-input-ack", msg.getString("type"));

        JSONObject control = msg.getJSONObject("control");
        assertEquals(1, control.getInt("version"));
        assertEquals("rw-input-123-7", control.getString("sequence"));
        assertTrue(control.getBoolean("accepted"));
        assertFalse(control.getBoolean("retryable"));
        assertFalse(control.getBoolean("duplicate"));
        assertEquals(1_798_250_000_000L, control.getLong("receivedAtMs"));
        assertFalse(control.has("error"));

        JSONObject payload = msg.getJSONObject("payload");
        assertEquals("stream-42", payload.getString("streamId"));
        assertEquals("android-display:0:display:0", payload.getString("targetId"));
        assertTrue(payload.getBoolean("ok"));
        assertEquals(9L, payload.getLong("fencingToken"));
        assertFalse(payload.has("error"));
    }

    @Test
    public void buildInputAckEnvelope_includesErrorOnFailure() throws Exception {
        JSONObject msg = AndroidMediaHostEngine.buildInputAckEnvelope(
            "stream-42",
            "android-display:0:display:0",
            0,
            "rw-input-123-8",
            false,
            "lease_expired",
            10L,
            1_798_250_000_123L
        );

        JSONObject control = msg.getJSONObject("control");
        assertEquals(1, control.getInt("version"));
        assertEquals("rw-input-123-8", control.getString("sequence"));
        assertFalse(control.getBoolean("accepted"));
        assertFalse(control.getBoolean("retryable"));
        assertEquals("lease_expired", control.getJSONObject("error").getString("code"));
        assertEquals("lease_expired", control.getJSONObject("error").getString("message"));

        JSONObject payload = msg.getJSONObject("payload");
        assertFalse(payload.getBoolean("ok"));
        assertEquals("lease_expired", payload.getString("error"));
    }

    @Test
    public void startsWithSpsNal_distinguishesSpsFromIdr() {
        assertTrue(AndroidMediaHostEngine.startsWithSpsNal(new byte[]{0, 0, 0, 1, 0x67, 0x42}));
        assertTrue(AndroidMediaHostEngine.startsWithSpsNal(new byte[]{0, 0, 1, 0x27, 0x42}));
        assertFalse(AndroidMediaHostEngine.startsWithSpsNal(new byte[]{0, 0, 0, 1, 0x65, (byte) 0x88}));
        assertFalse(AndroidMediaHostEngine.startsWithSpsNal(new byte[]{0, 0, 1, 0x41, (byte) 0x9a}));
        assertFalse(AndroidMediaHostEngine.startsWithSpsNal(new byte[]{0, 0, 0, 1}));
        assertFalse(AndroidMediaHostEngine.startsWithSpsNal(null));
    }

    @Test
    public void resolveEffectiveBitrateBudget_capsRelayAndDirectAppropriately() {
        assertEquals(4_000_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(10_000_000, true));
        assertEquals(3_000_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(0, true));
        assertEquals(800_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(100_000, true));
        assertEquals(14_000_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(20_000_000, false));
        assertEquals(8_000_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(-1, false));
        assertEquals(1_500_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(500_000, false));
        assertEquals(1_200_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(1_200_000, true));
    }

    @Test
    public void resolveInitialPrivilegedBitrateBudget_preventsLowInitialStarvation() {
        assertEquals(5_000_000, AndroidMediaHostEngine.resolveInitialPrivilegedBitrateBudget(1_532_667, false));
        assertEquals(8_000_000, AndroidMediaHostEngine.resolveInitialPrivilegedBitrateBudget(8_000_000, false));
        assertEquals(14_000_000, AndroidMediaHostEngine.resolveInitialPrivilegedBitrateBudget(20_000_000, false));
        assertEquals(2_000_000, AndroidMediaHostEngine.resolveInitialPrivilegedBitrateBudget(1_200_000, true));
        assertEquals(4_000_000, AndroidMediaHostEngine.resolveInitialPrivilegedBitrateBudget(6_000_000, true));
    }

    @Test
    public void wrapExactDirectSlice_exposesExactCapacityForLibwebrtcJni() {
        byte[] payload = new byte[2048];
        for (int i = 0; i < payload.length; i++) {
            payload[i] = (byte) (i & 0xFF);
        }
        java.nio.ByteBuffer parent = AndroidMediaHostEngine.acquireDirectBuffer(payload.length);
        assertTrue(parent.isDirect());
        assertTrue(parent.capacity() >= 64 * 1024);

        java.nio.ByteBuffer view = AndroidMediaHostEngine.wrapExactDirectSlice(parent, payload);
        assertTrue(view.isDirect());
        assertEquals(payload.length, view.capacity());
        assertEquals(payload.length, view.remaining());
        assertEquals(0, view.position());
        byte[] readBack = new byte[payload.length];
        view.get(readBack);
        org.junit.Assert.assertArrayEquals(payload, readBack);

        AndroidMediaHostEngine.releaseDirectBuffer(parent);
    }

    @Test
    public void resolveNamedAndroidKeyCode_andZau1Framing_andAudioRouteMode() throws Exception {
        assertEquals(Integer.valueOf(67), AndroidMediaHostEngine.resolveNamedAndroidKeyCode("Backspace"));
        assertEquals(Integer.valueOf(66), AndroidMediaHostEngine.resolveNamedAndroidKeyCode("Enter"));
        assertEquals(Integer.valueOf(19), AndroidMediaHostEngine.resolveNamedAndroidKeyCode("ArrowUp"));

        byte[] zau1 = AndroidMediaHostEngine.encodeZau1BinaryFrame(new byte[]{1, 2, 3, 4}, 24000);
        assertEquals(12, zau1.length);
        assertEquals('Z', zau1[0]);
        assertEquals('A', zau1[1]);
        assertEquals('U', zau1[2]);
        assertEquals('1', zau1[3]);
        int sr = (zau1[4] & 0xFF) | ((zau1[5] & 0xFF) << 8) | ((zau1[6] & 0xFF) << 16) | ((zau1[7] & 0xFF) << 24);
        assertEquals(24000, sr);

        assertEquals("remote-mute-host", AndroidMediaHostEngine.normalizeAudioRouteMode(new JSONObject()));
        assertEquals("both", AndroidMediaHostEngine.normalizeAudioRouteMode(new JSONObject().put("routeMode", "both")));
        assertEquals("host-only", AndroidMediaHostEngine.normalizeAudioRouteMode(new JSONObject().put("routeMode", "host-only")));
        assertEquals("both", AndroidMediaHostEngine.normalizeAudioRouteMode(new JSONObject().put("muteHost", false)));
    }

    @Test
    public void resolvePrivilegedCaptureSize_selectsDirect960pAndRelay720pAligned() {
        int[] directPortrait = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(1216, 2640);
        assertEquals(944, directPortrait[0]);
        assertEquals(2080, directPortrait[1]);
        assertEquals(0, directPortrait[0] % 16);
        assertEquals(0, directPortrait[1] % 16);

        int[] directLandscape = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(2640, 1216, false);
        assertEquals(2080, directLandscape[0]);
        assertEquals(944, directLandscape[1]);

        int[] directWide = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(1216, 1952, false);
        assertEquals(960, directWide[0]);
        assertEquals(1536, directWide[1]);

        int[] relayPortrait = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(1216, 2640, true);
        assertEquals(720, relayPortrait[0]);
        assertEquals(1552, relayPortrait[1]);
        assertEquals(0, relayPortrait[0] % 16);
        assertEquals(0, relayPortrait[1] % 16);

        int[] relayLandscape = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(2640, 1216, true);
        assertEquals(1552, relayLandscape[0]);
        assertEquals(720, relayLandscape[1]);
    }

    @Test
    public void parseDataChannelInputEnvelope_handlesWrappedBareReliableFastAndInvalid() throws Exception {
        String wrapped = "{\"type\":\"remote-window-input\",\"control\":{\"sequence\":\"seq-7\"},"
            + "\"payload\":{\"event\":{\"kind\":\"pointer\",\"phase\":\"down\",\"normalizedX\":0.5,\"normalizedY\":0.5}}}";
        AndroidMediaHostEngine.ParsedDcInput rel = AndroidMediaHostEngine.parseDataChannelInputEnvelope(
            wrapped, true, "stream-9", "android-display:0:display:0"
        );
        assertTrue(rel != null);
        assertEquals("seq-7", rel.control.getString("sequence"));
        assertEquals("reliable", rel.control.getString("lane"));
        assertEquals("stream-9", rel.payload.getString("streamId"));
        assertEquals("android-display:0:display:0", rel.payload.getString("targetId"));

        String bare = "{\"streamId\":\"stream-2\",\"event\":{\"kind\":\"pointer\",\"phase\":\"move\"}}";
        AndroidMediaHostEngine.ParsedDcInput fast = AndroidMediaHostEngine.parseDataChannelInputEnvelope(
            bare, false, "fallback-s", "fallback-t"
        );
        assertTrue(fast != null);
        assertEquals("continuous", fast.control.getString("lane"));
        assertEquals("stream-2", fast.payload.getString("streamId"));
        assertEquals("fallback-t", fast.payload.getString("targetId"));

        assertTrue(AndroidMediaHostEngine.parseDataChannelInputEnvelope("not json", true) == null);
        assertTrue(AndroidMediaHostEngine.parseDataChannelInputEnvelope("{\"payload\":{\"streamId\":\"s\"}}", true) == null);
        assertTrue(AndroidMediaHostEngine.parseDataChannelInputEnvelope("", false) == null);
    }

    @Test
    public void directBufferPool_reusesReleasedBuffersAndSkipsOversized() {
        java.nio.ByteBuffer first = AndroidMediaHostEngine.acquireDirectBuffer(32 * 1024);
        assertTrue(first.isDirect());
        assertTrue(first.capacity() >= 64 * 1024);
        first.put((byte) 42);
        AndroidMediaHostEngine.releaseDirectBuffer(first);

        java.nio.ByteBuffer reused = AndroidMediaHostEngine.acquireDirectBuffer(32 * 1024);
        assertTrue(reused == first);
        assertEquals(0, reused.position());

        java.nio.ByteBuffer huge = java.nio.ByteBuffer.allocateDirect(3 * 1024 * 1024);
        AndroidMediaHostEngine.releaseDirectBuffer(huge);
        java.nio.ByteBuffer next = AndroidMediaHostEngine.acquireDirectBuffer(64 * 1024);
        assertTrue(next != huge);
        AndroidMediaHostEngine.releaseDirectBuffer(next);
    }

    @Test
    public void describeAvcEncoderTier_followsBaselineMainCbrZeroVbrLadder() {
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(1).contains("Baseline"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(1).contains("L4.2"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(1).contains("CBR"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(2).contains("Baseline"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(2).contains("L4.1"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(2).contains("CBR"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(3).contains("Main"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(3).contains("CBR"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(4).contains("Baseline"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(4).contains("CBR"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(5).contains("bare"));
        for (int tier = 1; tier <= 5; tier++) {
            assertFalse(AndroidShellWorkerMain.describeAvcEncoderTier(tier).contains("VBR"));
        }
    }
}
