package com.zterm.android;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.view.MotionEvent;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.atomic.AtomicInteger;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

public final class AndroidPrivilegedWorkerProtocolTest {

    @Test
    public void parsesArgsResolvesTierAndValidatesTokens() {
        AndroidShellWorkerMain.WorkerArgs parsed =
            AndroidShellWorkerMain.parseArgs(new String[]{"--port", "42001", "--token", "secret-abc"});
        assertNotNull(parsed);
        assertEquals(42001, parsed.port);
        assertEquals("secret-abc", parsed.token);

        assertNull(AndroidShellWorkerMain.parseArgs(new String[]{"--port", "not-a-num", "--token", "abc"}));
        assertNull(AndroidShellWorkerMain.parseArgs(new String[]{"--port", "42001"}));
        assertNull(AndroidShellWorkerMain.parseArgs(new String[]{"--port", "99999", "--token", "abc"}));

        assertEquals("root", AndroidShellWorkerMain.tierForUid(0));
        assertEquals("shizuku-adb", AndroidShellWorkerMain.tierForUid(2000));

        assertTrue(AndroidShellWorkerMain.tokensEqualConstantTime("tok-1", "tok-1"));
        assertFalse(AndroidShellWorkerMain.tokensEqualConstantTime("tok-1", "tok-2"));
        assertFalse(AndroidShellWorkerMain.tokensEqualConstantTime("", ""));
    }

    @Test
    public void parsesPngIhdrDimensionsAndStatusbarActionCommands() {
        byte[] pngHeader = new byte[]{
            (byte) 0x89, 'P', 'N', 'G', 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, 'I', 'H', 'D', 'R',
            0x00, 0x00, 0x04, 0x38, // width = 1080
            0x00, 0x00, 0x09, 0x60  // height = 2400
        };
        assertArrayEquals(new int[]{1080, 2400}, AndroidShellWorkerMain.parsePngDimensions(pngHeader));
        assertArrayEquals(new int[]{0, 0}, AndroidShellWorkerMain.parsePngDimensions(new byte[]{1, 2, 3}));

        assertArrayEquals(
            new String[]{"cmd", "statusbar", "expand-notifications"},
            AndroidShellWorkerMain.buildStatusbarCommand("notifications")
        );
        assertArrayEquals(
            new String[]{"cmd", "statusbar", "expand-settings"},
            AndroidShellWorkerMain.buildStatusbarCommand("quick-settings")
        );
        assertNull(AndroidShellWorkerMain.buildStatusbarCommand("back"));

        String cmd = AndroidPrivilegedWorkerClient.buildActivationCommand(41973, "abc123");
        assertTrue(cmd.contains("app_process /system/bin com.zterm.android.AndroidShellWorkerMain"));
        assertTrue(cmd.contains("--port 41973"));
        assertTrue(cmd.contains("--token abc123"));

        // Wake keycode mapping
        assertEquals(Integer.valueOf(224), AndroidShellWorkerMain.resolveKeyCode("wake"));

        // H.264 binary frame header round-trip
        byte flags = (byte) (AndroidShellWorkerMain.H264_FLAG_KEYFRAME | AndroidShellWorkerMain.H264_FLAG_CONFIG);
        byte[] hdrBytes = AndroidShellWorkerMain.encodeH264FrameHeader(flags, 65432, 987654321L);
        assertEquals(AndroidShellWorkerMain.H264_HEADER_BYTES, hdrBytes.length);
        AndroidShellWorkerMain.H264FrameHeader parsedHdr = AndroidShellWorkerMain.parseH264FrameHeader(hdrBytes);
        assertNotNull(parsedHdr);
        assertEquals(flags, parsedHdr.flags);
        assertEquals(65432, parsedHdr.payloadLength);
        assertEquals(987654321L, parsedHdr.ptsUs);
        assertNull(AndroidShellWorkerMain.parseH264FrameHeader(new byte[]{0x00, 0x01}));
    }

    @Test
    public void loopbackWorkerClientAuthenticatesAndUpdatesPrivacyAndTierState() throws Exception {
        String token = "worker-tok-xyz789";
        AtomicInteger statusNotifications = new AtomicInteger(0);
        AndroidShellWorkerMain worker = new AndroidShellWorkerMain(new AndroidShellWorkerMain.WorkerArgs(0, token));

        int port = worker.startAsync(req -> {
            String cmd = req.optString("cmd", "");
            if ("ping".equals(cmd)) {
                return new JSONObject()
                    .put("ok", true)
                    .put("uid", 2000)
                    .put("pid", 12345)
                    .put("tier", "shizuku-adb")
                    .put("privacyActive", false);
            }
            if ("set_display_power".equals(cmd)) {
                return new JSONObject()
                    .put("ok", true)
                    .put("privacyActive", req.optBoolean("screenOff", false));
            }
            if ("shutdown".equals(cmd)) {
                return new JSONObject().put("ok", true).put("shuttingDown", true);
            }
            return new JSONObject().put("ok", false).put("error", "unexpected");
        });

        try {
            AndroidPrivilegedWorkerClient client = new AndroidPrivilegedWorkerClient(statusNotifications::incrementAndGet);
            assertFalse(client.isConnected());
            assertEquals("standard", client.getActiveTier());
            assertFalse(client.isPrivacyScreenOffSupported());

            // Wrong token fails closed.
            JSONObject badResp = client.connect(port, "wrong-token");
            assertFalse(badResp.optBoolean("ok", true));
            assertEquals("unauthorized", badResp.optString("error", ""));
            assertFalse(client.isConnected());

            // Correct token connects and promotes tier.
            JSONObject okResp = client.connect(port, token);
            assertTrue(okResp.optBoolean("ok", false));
            assertTrue(client.isConnected());
            assertEquals("shizuku-adb", client.getActiveTier());
            assertTrue(client.isPrivacyScreenOffSupported());
            assertFalse(client.isPrivacyScreenOffActive());

            // Toggle screen-off privacy ON and OFF.
            JSONObject offResp = client.setDisplayPower(true);
            assertTrue(offResp.optBoolean("ok", false));
            assertTrue(client.isPrivacyScreenOffActive());

            JSONObject onResp = client.setDisplayPower(false);
            assertTrue(onResp.optBoolean("ok", false));
            assertFalse(client.isPrivacyScreenOffActive());

            // Disconnect sends shutdown cleanly and resets tier to standard.
            client.disconnect(true);
            assertFalse(client.isConnected());
            assertEquals("standard", client.getActiveTier());
            assertFalse(client.isPrivacyScreenOffSupported());
            assertTrue(statusNotifications.get() >= 4);
        } finally {
            worker.stop();
        }
    }

    @Test
    public void buildsInitialFocusMediaBindingWithEpochZeroAndFallbackTrackId() throws JSONException {
        JSONArray explicit = AndroidMediaHostEngine.buildInitialFocusMediaBindings("zterm-screen-video");
        assertEquals(1, explicit.length());
        JSONObject b1 = explicit.getJSONObject(0);
        assertEquals("focus", b1.getString("role"));
        assertEquals(0, b1.getInt("epoch"));
        assertEquals("zterm-android-display", b1.getString("mediaStreamId"));
        assertEquals("zterm-screen-video", b1.getString("trackId"));

        JSONArray fallbackNull = AndroidMediaHostEngine.buildInitialFocusMediaBindings(null);
        assertEquals(1, fallbackNull.length());
        assertEquals("zterm-screen-video", fallbackNull.getJSONObject(0).getString("trackId"));
        assertEquals(0, fallbackNull.getJSONObject(0).getInt("epoch"));

        JSONArray fallbackBlank = AndroidMediaHostEngine.buildInitialFocusMediaBindings("   ");
        assertEquals(1, fallbackBlank.length());
        assertEquals("zterm-screen-video", fallbackBlank.getJSONObject(0).getString("trackId"));
        assertEquals(0, fallbackBlank.getJSONObject(0).getInt("epoch"));
    }

    @Test
    public void resolvesMultiTouchMotionActionsForSingleAndMultiFingerGestures() {
        assertEquals(MotionEvent.ACTION_DOWN, AndroidShellWorkerMain.resolveTouchMotionAction("down", 0, 1));
        assertEquals(
            MotionEvent.ACTION_POINTER_DOWN | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT),
            AndroidShellWorkerMain.resolveTouchMotionAction("down", 1, 2)
        );
        assertEquals(MotionEvent.ACTION_MOVE, AndroidShellWorkerMain.resolveTouchMotionAction("move", 0, 1));
        assertEquals(MotionEvent.ACTION_MOVE, AndroidShellWorkerMain.resolveTouchMotionAction("move", 1, 2));
        assertEquals(
            MotionEvent.ACTION_POINTER_UP | (1 << MotionEvent.ACTION_POINTER_INDEX_SHIFT),
            AndroidShellWorkerMain.resolveTouchMotionAction("up", 1, 2)
        );
        assertEquals(MotionEvent.ACTION_UP, AndroidShellWorkerMain.resolveTouchMotionAction("up", 0, 1));
        assertEquals(MotionEvent.ACTION_CANCEL, AndroidShellWorkerMain.resolveTouchMotionAction("cancel", 0, 1));
    }

    @Test
    public void allocatesCompactTouchSlotsAndReportsFull() {
        Set<Integer> used = new HashSet<>();
        assertEquals(0, AndroidShellWorkerMain.findFreeTouchSlot(used));
        for (int i = 0; i < 16; i++) {
            int slot = AndroidShellWorkerMain.findFreeTouchSlot(used);
            assertEquals(i, slot);
            used.add(slot);
        }
        assertEquals(-1, AndroidShellWorkerMain.findFreeTouchSlot(used));
        used.remove(5);
        assertEquals(5, AndroidShellWorkerMain.findFreeTouchSlot(used));
    }

    @Test
    public void ignoresUnregisteredLateMovesToAvoidPhantomDown() {
        assertTrue(AndroidShellWorkerMain.shouldIgnoreUnregisteredMove(false));
        assertFalse(AndroidShellWorkerMain.shouldIgnoreUnregisteredMove(true));
    }

    @Test
    public void computesAdaptiveDisplaySizeForDifferentPhoneAspectRatios() {
        // Nearly matching aspect (within 4%) keeps physical size unchanged.
        assertArrayEquals(
            new int[]{1216, 2640},
            AndroidShellWorkerMain.computeAdaptiveDisplaySize(1216, 2640, 1132, 2444)
        );
        // Mate X8 folded with top toolbar (~1132x2100 -> aspect 0.539)
        int[] mateFolded = AndroidShellWorkerMain.computeAdaptiveDisplaySize(1216, 2640, 1132, 2100);
        assertEquals(1216, mateFolded[0]);
        assertEquals(2256, mateFolded[1]);
        assertEquals(0, mateFolded[0] % 16);
        assertEquals(0, mateFolded[1] % 16);

        // Pura X View wide (~1320x2120 -> aspect 0.623)
        int[] puraWide = AndroidShellWorkerMain.computeAdaptiveDisplaySize(1216, 2640, 1320, 2120);
        assertEquals(1216, puraWide[0]);
        assertEquals(1952, puraWide[1]);

        // Mate X8 unfolded near-square (~2200x2400 -> aspect 0.917)
        int[] unfolded = AndroidShellWorkerMain.computeAdaptiveDisplaySize(1216, 2640, 2200, 2400);
        assertEquals(1216, unfolded[0]);
        assertEquals(1312, unfolded[1]);

        // Landscape wide clamp
        int[] landscape = AndroidShellWorkerMain.computeAdaptiveDisplaySize(1216, 2640, 2400, 1080);
        assertEquals(1216, landscape[1]);
        assertTrue(landscape[0] >= 720 && landscape[0] <= 2640);
        assertEquals(0, landscape[0] % 16);
    }

    @Test
    public void computesAdaptiveDensityAndParsesPhysicalWmOutputs() {
        assertEquals(476, AndroidShellWorkerMain.computeAdaptiveDensity(1216, 2640, 560, 1216, 2240));
        assertEquals(560, AndroidShellWorkerMain.computeAdaptiveDensity(1216, 2640, 560, 1216, 2640));
        assertEquals(240, AndroidShellWorkerMain.computeAdaptiveDensity(1216, 2640, 560, 400, 600));
        assertEquals(
            416,
            AndroidShellWorkerMain.computeAdaptiveDensity(1216, 2640, 560, 1216, 1952)
        );
        assertArrayEquals(
            new int[]{1216, 2640},
            AndroidShellWorkerMain.parsePhysicalDisplaySize("Physical size: 1216x2640\nOverride size: 1216x2240\n")
        );
        assertEquals(
            560,
            AndroidShellWorkerMain.parsePhysicalDisplayDensity("Physical density: 560\nOverride density: 476\n")
        );
    }

    @Test
    public void parsesImeStateVolumeAsciiAndDownsamplesAudio() throws Exception {
        JSONObject hidden = AndroidShellWorkerMain.parseImeStateOutput("  mImeWindowVis=0\n  mInputShown=false\n");
        assertFalse(hidden.getBoolean("imeShown"));
        assertEquals(0, hidden.getInt("imeWindowVis"));

        JSONObject shown = AndroidShellWorkerMain.parseImeStateOutput("  mImeWindowVis=0x3\n  mInputShown=true\n");
        assertTrue(shown.getBoolean("imeShown"));
        assertEquals(3, shown.getInt("imeWindowVis"));

        assertEquals(80, AndroidShellWorkerMain.parseMediaSessionVolume("[V] volume is 80 in range [0..160]"));
        assertEquals(-1, AndroidShellWorkerMain.parseMediaSessionVolume("no volume here"));

        assertTrue(AndroidShellWorkerMain.isSimplePrintableAscii("hello world 123"));
        assertFalse(AndroidShellWorkerMain.isSimplePrintableAscii("你好测试"));
        assertFalse(AndroidShellWorkerMain.isSimplePrintableAscii("a$b"));

        // 2 stereo 48k frames = 8 bytes -> 1 mono 24k sample (2 bytes)
        byte[] stereo = new byte[]{100, 0, 100, 0, 100, 0, 100, 0};
        byte[] mono = AndroidShellWorkerMain.downsampleStereo48kToMono24k(stereo, stereo.length);
        assertEquals(2, mono.length);
        assertEquals(100, (mono[0] & 0xFF) | (mono[1] << 8));
    }

    @Test
    public void writeH264FrameHeader_matchesEncodeAndAvoidsExtraCopy() {
        byte flags = (byte) (AndroidShellWorkerMain.H264_FLAG_KEYFRAME | AndroidShellWorkerMain.H264_FLAG_CONFIG);
        byte[] expected = AndroidShellWorkerMain.encodeH264FrameHeader(flags, 123456, 987654321012L);
        byte[] scratch = new byte[AndroidShellWorkerMain.H264_HEADER_BYTES + 64];
        AndroidShellWorkerMain.writeH264FrameHeader(scratch, 0, flags, 123456, 987654321012L);
        for (int i = 0; i < AndroidShellWorkerMain.H264_HEADER_BYTES; i++) {
            assertEquals(expected[i], scratch[i]);
        }
    }

    @Test
    public void noReplyInputAndPersistentH264ControlWorkOverLoopbackWorker() throws Exception {
        String token = "worker-tok-noreply";
        AtomicInteger injectCalls = new AtomicInteger(0);
        AtomicInteger controlCalls = new AtomicInteger(0);
        java.util.concurrent.CountDownLatch noReplyLatch = new java.util.concurrent.CountDownLatch(1);
        AndroidShellWorkerMain worker = new AndroidShellWorkerMain(new AndroidShellWorkerMain.WorkerArgs(0, token));

        int port = worker.startAsync(req -> {
            String cmd = req.optString("cmd", "");
            if ("ping".equals(cmd)) {
                return new JSONObject().put("ok", true).put("uid", 2000).put("tier", "shizuku-adb");
            }
            if ("inject_input".equals(cmd)) {
                injectCalls.incrementAndGet();
                if (req.optBoolean("noReply", false)) {
                    noReplyLatch.countDown();
                }
                return new JSONObject().put("ok", true);
            }
            if ("h264_stream_control".equals(cmd)) {
                controlCalls.incrementAndGet();
                return new JSONObject().put("ok", true);
            }
            if ("shutdown".equals(cmd)) {
                return new JSONObject().put("ok", true).put("shuttingDown", true);
            }
            return new JSONObject().put("ok", false).put("error", "unexpected");
        });

        try {
            AndroidPrivilegedWorkerClient client = new AndroidPrivilegedWorkerClient(null);
            assertTrue(client.connect(port, token).optBoolean("ok", false));

            // Fire-and-forget move followed by synchronous tap on same persistent input socket.
            assertTrue(client.injectInputFireAndForget(new JSONObject().put("kind", "touch").put("phase", "move").put("x", 10).put("y", 20)));
            assertTrue(noReplyLatch.await(2, java.util.concurrent.TimeUnit.SECONDS));
            JSONObject tapResp = client.injectInput(new JSONObject().put("kind", "tap").put("x", 10).put("y", 20));
            assertTrue(tapResp.optBoolean("ok", false));
            assertEquals(2, injectCalls.get());

            // Multiple control requests reuse persistent control socket.
            assertTrue(client.sendH264StreamControl(true, 2_000_000, false).optBoolean("ok", false));
            assertTrue(client.sendH264StreamControl(false, 2_500_000, false).optBoolean("ok", false));
            assertEquals(2, controlCalls.get());

            client.disconnect(true);
        } finally {
            worker.stop();
        }
    }

    @Test
    public void audioStreamConnection_carriesChannelsAndDefaultsToMono() {
        AndroidPrivilegedWorkerClient.AudioStreamConnection stereo =
            new AndroidPrivilegedWorkerClient.AudioStreamConnection(null, null, 48_000, 2, "remote_submix");
        assertEquals(48_000, stereo.sampleRate);
        assertEquals(2, stereo.channels);
        assertEquals("remote_submix", stereo.source);

        AndroidPrivilegedWorkerClient.AudioStreamConnection monoCompat =
            new AndroidPrivilegedWorkerClient.AudioStreamConnection(null, null, 16_000, "remote_submix");
        assertEquals(16_000, monoCompat.sampleRate);
        assertEquals(1, monoCompat.channels);
    }
}
