package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import org.json.JSONObject;
import org.junit.Test;

public final class AndroidInputLeaseManagerTest {

    @Test
    public void singleWriterClaimContentionTakeoverAndStaleTokenRejection() {
        AtomicLong clock = new AtomicLong(1_000L);
        AtomicInteger notifications = new AtomicInteger(0);
        AndroidInputLeaseManager manager = new AndroidInputLeaseManager(clock::get, notifications::incrementAndGet);

        AndroidInputLeaseManager.LeaseResult first = manager.claim("client-a", "control", 10_000L, false);
        assertTrue(first.ok);
        assertEquals("client-a", first.holderClientId);
        assertEquals(1L, first.fencingToken);
        assertEquals(1, notifications.get());

        // Second client without takeover must fail closed.
        AndroidInputLeaseManager.LeaseResult denied = manager.claim("client-b", "control", 10_000L, false);
        assertFalse(denied.ok);
        assertEquals("lease_held_by_other", denied.error);

        // Takeover grants new fencing token and invalidates client-a.
        AndroidInputLeaseManager.LeaseResult takeover = manager.claim("client-b", "control", 10_000L, true);
        assertTrue(takeover.ok);
        assertEquals("client-b", takeover.holderClientId);
        assertEquals(2L, takeover.fencingToken);
        assertEquals("client-b", manager.getActiveHolder());

        AndroidInputLeaseManager.LeaseResult staleWrite =
            manager.verifyWriteAccess("client-a", first.leaseId, first.fencingToken, false);
        assertFalse(staleWrite.ok);
        assertEquals("fencing_token_stale", staleWrite.error);

        AndroidInputLeaseManager.LeaseResult validWrite =
            manager.verifyWriteAccess("client-b", takeover.leaseId, takeover.fencingToken, false);
        assertTrue(validWrite.ok);
    }

    @Test
    public void monotonicTtlExpiryAndAutoClaimWorkDeterministically() {
        AtomicLong clock = new AtomicLong(5_000L);
        AndroidInputLeaseManager manager = new AndroidInputLeaseManager(clock::get, null);

        AndroidInputLeaseManager.LeaseResult claimed = manager.claim("agent-1", "control", 2_000L, false);
        assertTrue(claimed.ok);
        assertEquals(7_000L, claimed.expiresAtMonoMs);

        clock.set(6_500L);
        AndroidInputLeaseManager.LeaseResult renewed = manager.renew("agent-1", claimed.leaseId, claimed.fencingToken, 5_000L);
        assertTrue(renewed.ok);
        assertEquals(11_500L, renewed.expiresAtMonoMs);

        clock.set(11_500L);
        assertNull(manager.getActiveHolder());
        AndroidInputLeaseManager.LeaseResult expired =
            manager.verifyWriteAccess("agent-1", claimed.leaseId, claimed.fencingToken, false);
        assertFalse(expired.ok);
        assertEquals("lease_expired", expired.error);

        // Auto-claim when free grants a fresh token for interactive input.
        AndroidInputLeaseManager.LeaseResult auto = manager.verifyWriteAccess("client-z", "", 0L, true);
        assertTrue(auto.ok);
        assertEquals("client-z", auto.holderClientId);
        assertTrue(auto.fencingToken > claimed.fencingToken);
    }

    @Test
    public void localPauseBlocksRemoteWritesAndControlClaims() throws Exception {
        AtomicLong clock = new AtomicLong(100L);
        AndroidInputLeaseManager manager = new AndroidInputLeaseManager(clock::get, null);

        AndroidInputLeaseManager.LeaseResult lease = manager.claim("client-a", "control", 30_000L, false);
        assertTrue(lease.ok);

        manager.setLocalPaused(true);
        assertTrue(manager.isLocalPaused());
        AndroidInputLeaseManager.LeaseResult blockedWrite =
            manager.verifyWriteAccess("client-a", lease.leaseId, lease.fencingToken, false);
        assertFalse(blockedWrite.ok);
        assertEquals("local_paused", blockedWrite.error);

        AndroidInputLeaseManager.LeaseResult blockedClaim = manager.claim("client-b", "control", 10_000L, true);
        assertFalse(blockedClaim.ok);
        assertEquals("local_paused", blockedClaim.error);

        // Read-only claim remains allowed while paused.
        AndroidInputLeaseManager.LeaseResult readOnly = manager.claim("observer", "read_only", 10_000L, true);
        assertTrue(readOnly.ok);
        assertEquals("read_only", readOnly.mode);

        JSONObject status = manager.buildStatusJson();
        assertTrue(status.getBoolean("localPaused"));
        assertNotNull(status.getJSONObject("lease"));

        manager.setLocalPaused(false);
        assertFalse(manager.isLocalPaused());
        // After read-only lease is held, write access is denied honestly.
        AndroidInputLeaseManager.LeaseResult roWrite =
            manager.verifyWriteAccess("observer", readOnly.leaseId, readOnly.fencingToken, false);
        assertFalse(roWrite.ok);
        assertEquals("lease_read_only", roWrite.error);
    }

    @Test
    public void abortAndDisconnectReleaseLeaseAndBumpFencingToken() {
        AtomicLong clock = new AtomicLong(1_000L);
        AndroidInputLeaseManager manager = new AndroidInputLeaseManager(clock::get, null);

        AndroidInputLeaseManager.LeaseResult lease = manager.claim("conn-7", "control", 30_000L, false);
        assertTrue(lease.ok);

        manager.releaseIfOwnedBy("conn-99");
        assertEquals("conn-7", manager.getActiveHolder());

        manager.releaseIfOwnedBy("conn-7");
        assertNull(manager.getActiveHolder());
        assertTrue(manager.getCurrentFencingToken() > lease.fencingToken);

        AndroidInputLeaseManager.LeaseResult second = manager.claim("conn-8", "control", 30_000L, false);
        long abortedEpoch = manager.abort("emergency_disconnect");
        assertNull(manager.getActiveHolder());
        assertTrue(abortedEpoch > second.fencingToken);
    }
}
