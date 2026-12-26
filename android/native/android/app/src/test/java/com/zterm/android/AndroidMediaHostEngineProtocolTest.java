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
        assertEquals(2_800_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(10_000_000, true));
        assertEquals(2_000_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(0, true));
        assertEquals(350_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(100_000, true));
        assertEquals(5_000_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(10_000_000, false));
        assertEquals(3_500_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(-1, false));
        assertEquals(1_200_000, AndroidMediaHostEngine.resolveEffectiveBitrateBudget(1_200_000, true));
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
    public void resolvePrivilegedCaptureSize_capsShortSideTo720Aligned() {
        int[] portrait = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(1216, 2640);
        assertEquals(720, portrait[0]);
        assertEquals(1552, portrait[1]);
        assertEquals(0, portrait[0] % 16);
        assertEquals(0, portrait[1] % 16);

        int[] landscape = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(2640, 1216);
        assertEquals(1552, landscape[0]);
        assertEquals(720, landscape[1]);

        int[] wide = AndroidMediaHostEngine.resolvePrivilegedCaptureSize(1216, 1952);
        assertEquals(720, wide[0]);
        assertEquals(1152, wide[1]);
    }
}
