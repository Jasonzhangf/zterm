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
}
