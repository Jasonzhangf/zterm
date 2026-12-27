package com.zterm.android;

import org.json.JSONObject;
import org.junit.Test;

import static org.junit.Assert.assertArrayEquals;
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
        assertEquals(2_500_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(0, true));
        assertEquals(500_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(100_000, true));
        assertEquals(12_000_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(12_000_000, false));
        assertEquals(20_000_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(25_000_000, false));
        assertEquals(12_000_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(-1, false));
        assertEquals(1_200_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(1_200_000, true));
    }

    @Test
    public void resolveInitialPrivilegedBitrateBudget_preventsLowInitialStarvation() {
        assertEquals(8_000_000, AndroidMediaHostEngine.resolveInitialPrivilegedBitrateBudget(1_532_667, false));
        assertEquals(12_000_000, AndroidMediaHostEngine.resolveInitialPrivilegedBitrateBudget(12_000_000, false));
        assertEquals(20_000_000, AndroidMediaHostEngine.resolveInitialPrivilegedBitrateBudget(25_000_000, false));
        assertEquals(1_500_000, AndroidMediaHostEngine.resolveInitialPrivilegedBitrateBudget(800_000, true));
        assertEquals(4_000_000, AndroidMediaHostEngine.resolveInitialPrivilegedBitrateBudget(6_000_000, true));
    }

    @Test
    public void resolveNamedAndroidKeyCode_andAudioRouteMode() throws Exception {
        assertEquals(Integer.valueOf(67), AndroidMediaHostEngine.resolveNamedAndroidKeyCode("Backspace"));
        assertEquals(Integer.valueOf(66), AndroidMediaHostEngine.resolveNamedAndroidKeyCode("Enter"));
        assertEquals(Integer.valueOf(19), AndroidMediaHostEngine.resolveNamedAndroidKeyCode("ArrowUp"));

        assertEquals("remote-mute-host", AndroidMediaHostEngine.normalizeAudioRouteMode(new JSONObject()));
        assertEquals("both", AndroidMediaHostEngine.normalizeAudioRouteMode(new JSONObject().put("routeMode", "both")));
        assertEquals("host-only", AndroidMediaHostEngine.normalizeAudioRouteMode(new JSONObject().put("routeMode", "host-only")));
        assertEquals("both", AndroidMediaHostEngine.normalizeAudioRouteMode(new JSONObject().put("muteHost", false)));
    }

    @Test
    public void resolvePrivilegedCaptureSize_selectsDirect1080pAndRelay720pAligned() {
        int[] directPortrait = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(1216, 2640);
        assertEquals(1072, directPortrait[0]);
        assertEquals(2336, directPortrait[1]);
        assertEquals(0, directPortrait[0] % 16);
        assertEquals(0, directPortrait[1] % 16);

        int[] directLandscape = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(2640, 1216, false);
        assertEquals(2336, directLandscape[0]);
        assertEquals(1072, directLandscape[1]);

        int[] relayPortrait = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(1216, 2640, true);
        assertEquals(720, relayPortrait[0]);
        assertEquals(1552, relayPortrait[1]);
        assertEquals(0, relayPortrait[0] % 16);
        assertEquals(0, relayPortrait[1] % 16);

        int[] relayLandscape = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(2640, 1216, true);
        assertEquals(1552, relayLandscape[0]);
        assertEquals(720, relayLandscape[1]);

        int[] smoothPortrait = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(1216, 2640, false, "smooth", 0, 0);
        assertEquals(720, smoothPortrait[0]);
        assertEquals(1552, smoothPortrait[1]);

        int[] clientDownscaled = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(1216, 2640, false, "quality", 480, 1040);
        assertEquals(464, clientDownscaled[0]);
        assertEquals(1040, clientDownscaled[1]);
        assertEquals(0, clientDownscaled[0] % 16);
        assertEquals(0, clientDownscaled[1] % 16);

        int[] floored = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(1216, 2640, false, "quality", 200, 300);
        assertEquals(288, floored[0]);
        assertEquals(640, floored[1]);
    }

    @Test
    public void resolvePrivilegedCaptureFps_respectsClientFpsAndRelayCap() {
        assertEquals(60, AndroidMediaHostEngine.resolvePrivilegedCaptureFps(0, false, "quality"));
        assertEquals(30, AndroidMediaHostEngine.resolvePrivilegedCaptureFps(0, false, "smooth"));
        assertEquals(30, AndroidMediaHostEngine.resolvePrivilegedCaptureFps(0, true, "quality"));
        assertEquals(30, AndroidMediaHostEngine.resolvePrivilegedCaptureFps(30, false, "quality"));
        assertEquals(60, AndroidMediaHostEngine.resolvePrivilegedCaptureFps(60, false, "quality"));
        assertEquals(30, AndroidMediaHostEngine.resolvePrivilegedCaptureFps(60, true, "quality"));
        assertEquals(15, AndroidMediaHostEngine.resolvePrivilegedCaptureFps(5, false, "quality"));
    }

    @Test
    public void isLanDirectCandidatePair_andWorkerCodePathStale_behaveStrictly() {
        assertTrue(AndroidMediaHostEngine.isLanDirectCandidatePair("host", "host", 4.5));
        assertTrue(AndroidMediaHostEngine.isLanDirectCandidatePair("host", "host", -1.0));
        assertFalse(AndroidMediaHostEngine.isLanDirectCandidatePair("host", "host", 45.0));
        assertFalse(AndroidMediaHostEngine.isLanDirectCandidatePair("srflx", "host", 5.0));
        assertFalse(AndroidMediaHostEngine.isLanDirectCandidatePair("relay", "host", 5.0));

        assertTrue(AndroidPrivilegedWorkerClient.isWorkerCodePathStale("/data/app/old/base.apk", "/data/app/new/base.apk"));
        assertTrue(AndroidPrivilegedWorkerClient.isWorkerCodePathStale("", "/data/app/new/base.apk"));
        assertFalse(AndroidPrivilegedWorkerClient.isWorkerCodePathStale("/data/app/same/base.apk", "/data/app/same/base.apk"));
        assertFalse(AndroidPrivilegedWorkerClient.isWorkerCodePathStale("/data/app/old/base.apk", ""));
    }

    @Test
    public void shouldPreferPrivilegedVideoPath_prefersWorkerEvenWithMediaProjection() {
        assertTrue(AndroidMediaHostEngine.shouldPreferPrivilegedVideoPath(true, false));
        assertTrue(AndroidMediaHostEngine.shouldPreferPrivilegedVideoPath(true, true));
        assertFalse(AndroidMediaHostEngine.shouldPreferPrivilegedVideoPath(false, true));
        assertFalse(AndroidMediaHostEngine.shouldPreferPrivilegedVideoPath(false, false));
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
    public void sliceExactPayload_exposesExactCapacityAndSharesBackingMemory() {
        java.nio.ByteBuffer parent = java.nio.ByteBuffer.allocateDirect(64 * 1024);
        byte[] payload = new byte[4096];
        for (int i = 0; i < payload.length; i++) {
            payload[i] = (byte) (i * 31);
        }
        parent.put(payload);
        parent.flip();

        java.nio.ByteBuffer view = AndroidMediaHostEngine.sliceExactPayload(parent, payload.length);
        assertTrue(view.isDirect());
        assertEquals(payload.length, view.capacity());
        assertEquals(payload.length, view.remaining());
        byte[] copied = new byte[view.remaining()];
        view.get(copied);
        assertArrayEquals(payload, copied);
        view.put(0, (byte) 99);
        assertEquals(99, parent.get(0));
    }

    @Test
    public void describeAvcEncoderTier_followsQualcommHighMainBaselineLadderWithoutCbrFd() {
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(1).contains("High"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(1).contains("L4.2"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(1).contains("VBR"));
        assertFalse(AndroidShellWorkerMain.describeAvcEncoderTier(1).contains("CBR_FD"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(2).contains("High"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(2).contains("L4.1"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(2).contains("CBR"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(3).contains("Main"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(3).contains("L4.1"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(3).contains("CBR"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(4).contains("Baseline"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(4).contains("L4.1"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(4).contains("CBR"));
        assertTrue(AndroidShellWorkerMain.describeAvcEncoderTier(5).contains("bare"));
        assertEquals(120, AndroidShellWorkerMain.resolveAvcOperatingRate(60, 1));
        assertEquals(120, AndroidShellWorkerMain.resolveAvcOperatingRate(60, 2));
        assertEquals(60, AndroidShellWorkerMain.resolveAvcOperatingRate(60, 3));
        assertEquals(240, AndroidShellWorkerMain.resolveAvcOperatingRate(150, 1));
        assertEquals(
            android.media.MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR,
            AndroidShellWorkerMain.resolvePreferredCbrBitrateMode(31)
        );
        assertEquals(
            android.media.MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR,
            AndroidShellWorkerMain.resolvePreferredCbrBitrateMode(30)
        );
    }

    @Test
    public void ptsAnchor_tracksMonotonicHardwareCadenceAndReanchorsSafely() {
        AndroidMediaHostEngine.PtsAnchor anchor = new AndroidMediaHostEngine.PtsAnchor();
        long t0 = anchor.resolveCaptureTimeNs(1_000_000L, 1L, 50_000_000_000L);
        assertEquals(50_000_000_000L, t0);

        // Normal 16.667ms hardware frame step
        long t1 = anchor.resolveCaptureTimeNs(1_016_667L, 1L, 50_099_000_000L);
        assertEquals(50_016_667_000L, t1);

        // Backwards PTS jump re-anchors to current wall/mono time
        long t2 = anchor.resolveCaptureTimeNs(500_000L, 1L, 51_000_000_000L);
        assertEquals(51_000_000_000L, t2);

        // >10s forward jump re-anchors safely
        long t3 = anchor.resolveCaptureTimeNs(12_000_000L, 1L, 62_000_000_000L);
        assertEquals(62_000_000_000L, t3);

        // Generation bump re-anchors
        long t4 = anchor.resolveCaptureTimeNs(12_016_667L, 2L, 70_000_000_000L);
        assertEquals(70_000_000_000L, t4);

        // Negative PTS falls back to nowNs
        assertEquals(71_000_000_000L, anchor.resolveCaptureTimeNs(-1L, 2L, 71_000_000_000L));
    }

    @Test
    public void cachedIdrFrame_matchesOnlySameDimensionsAndGeneration() {
        byte[] idr = new byte[]{0, 0, 0, 1, 0x67, 0x42, 0, 0, 0, 1, 0x65, (byte) 0x88};
        AndroidMediaHostEngine.CachedIdrFrame cached =
            new AndroidMediaHostEngine.CachedIdrFrame(idr, 864, 1872, 7L);
        assertTrue(cached.matches(864, 1872, 7L));
        assertFalse(cached.matches(720, 1552, 7L));
        assertFalse(cached.matches(864, 1920, 7L));
        assertFalse(cached.matches(864, 1872, 8L));
        assertFalse(new AndroidMediaHostEngine.CachedIdrFrame(new byte[0], 864, 1872, 7L).matches(864, 1872, 7L));
    }

    @Test
    public void shouldWakeForInputEvent_skipsPointerMoveButKeepsInteractiveTriggers() {
        assertFalse(AndroidMediaHostEngine.shouldWakeForInputEvent("pointer", "move", ""));
        assertFalse(AndroidMediaHostEngine.shouldWakeForInputEvent("scroll", "update", ""));
        assertFalse(AndroidMediaHostEngine.shouldWakeForInputEvent("scroll", "end", ""));
        assertTrue(AndroidMediaHostEngine.shouldWakeForInputEvent("click", "", ""));
        assertTrue(AndroidMediaHostEngine.shouldWakeForInputEvent("pointer", "down", ""));
        assertTrue(AndroidMediaHostEngine.shouldWakeForInputEvent("gesture", "", ""));
        assertTrue(AndroidMediaHostEngine.shouldWakeForInputEvent("scroll", "start", ""));
        assertTrue(AndroidMediaHostEngine.shouldWakeForInputEvent("android-action", "", "wake"));
    }

    @Test
    public void cachedIdrFrame_enforcesFreshnessTtl() {
        byte[] idr = new byte[]{0, 0, 0, 1, 0x67, 0x42, 0, 0, 0, 1, 0x65, (byte) 0x88};
        AndroidMediaHostEngine.CachedIdrFrame cached =
            new AndroidMediaHostEngine.CachedIdrFrame(idr, 720, 1552, 7L, 10_000L);
        assertTrue(cached.isFresh(10_000L, AndroidMediaHostEngine.CACHED_IDR_MAX_AGE_MS));
        assertTrue(cached.isFresh(11_500L, AndroidMediaHostEngine.CACHED_IDR_MAX_AGE_MS));
        assertFalse(cached.isFresh(11_501L, AndroidMediaHostEngine.CACHED_IDR_MAX_AGE_MS));
        assertFalse(cached.isFresh(9_999L, AndroidMediaHostEngine.CACHED_IDR_MAX_AGE_MS));
    }

    @Test
    public void backpressureAndReaderBacklog_dropDeltaFramesUntilKeyframe() {
        assertTrue(AndroidShellWorkerMain.shouldSetLowLatencyKey(30, 1));
        assertTrue(AndroidShellWorkerMain.shouldSetLowLatencyKey(34, 3));
        assertFalse(AndroidShellWorkerMain.shouldSetLowLatencyKey(29, 1));
        assertFalse(AndroidShellWorkerMain.shouldSetLowLatencyKey(34, 4));

        assertTrue(AndroidShellWorkerMain.shouldDropBackpressuredDeltaFrame(true, false, false));
        assertFalse(AndroidShellWorkerMain.shouldDropBackpressuredDeltaFrame(false, false, false));
        assertFalse(AndroidShellWorkerMain.shouldDropBackpressuredDeltaFrame(true, true, false));
        assertFalse(AndroidShellWorkerMain.shouldDropBackpressuredDeltaFrame(true, false, true));

        assertTrue(AndroidMediaHostEngine.shouldSkipQueuedDeltaFrame(true, 0, false));
        assertTrue(AndroidMediaHostEngine.shouldSkipQueuedDeltaFrame(false, AndroidMediaHostEngine.READER_BACKLOG_DROP_BYTES, false));
        assertFalse(AndroidMediaHostEngine.shouldSkipQueuedDeltaFrame(false, AndroidMediaHostEngine.READER_BACKLOG_DROP_BYTES - 1, false));
        assertFalse(AndroidMediaHostEngine.shouldSkipQueuedDeltaFrame(true, AndroidMediaHostEngine.READER_BACKLOG_DROP_BYTES * 2, true));
    }

    @Test
    public void buildHevcFormat_declaresExpectedMethodAndMainProfileKeys() throws Exception {
        java.nio.file.Path source = java.nio.file.Paths.get("src/main/java/com/zterm/android/AndroidShellWorkerMain.java");
        String content = new String(java.nio.file.Files.readAllBytes(source), java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(content.contains("static MediaFormat buildHevcFormat("));
        assertTrue(content.contains("\"video/hevc\""));
        assertTrue(content.contains("HEVCProfileMain"));
        assertTrue(content.contains("500_000L"));
        assertTrue(content.contains("\"low-latency\""));
        assertTrue(content.contains("DEFAULT_I_FRAME_INTERVAL_SEC"));

        java.nio.file.Path hostSource = java.nio.file.Paths.get("src/main/java/com/zterm/android/AndroidMediaHostEngine.java");
        String hostContent = new String(java.nio.file.Files.readAllBytes(hostSource), java.nio.charset.StandardCharsets.UTF_8);
        int encodeIdx = hostContent.indexOf("public VideoCodecStatus encode(VideoFrame frame, EncodeInfo info)");
        assertTrue(encodeIdx > 0);
        int nextOverrideIdx = hostContent.indexOf("@Override", encodeIdx);
        String encodeBody = nextOverrideIdx > encodeIdx
            ? hostContent.substring(encodeIdx, nextOverrideIdx)
            : hostContent.substring(encodeIdx);
        assertFalse(encodeBody.contains("tryReplayCachedIdr"));

        java.nio.file.Path diagSource = java.nio.file.Paths.get("src/main/java/com/zterm/android/AndroidHostDiagnostics.java");
        String diagContent = new String(java.nio.file.Files.readAllBytes(diagSource), java.nio.charset.StandardCharsets.UTF_8);
        assertTrue(diagContent.contains("ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"));
        assertTrue(diagContent.contains("buildBatteryOptimizationIntent"));
    }
}
