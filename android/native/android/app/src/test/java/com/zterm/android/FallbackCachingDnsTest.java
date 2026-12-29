package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import okhttp3.Dns;
import org.junit.Test;

public final class FallbackCachingDnsTest {

    @Test
    public void cachesSuccessfulLookupAndFallsBackOnUnknownHostException() throws Exception {
        FallbackCachingDns.CacheStore store = FallbackCachingDns.inMemoryStore();
        AtomicLong now = new AtomicLong(1_000_000L);
        AtomicBoolean failDns = new AtomicBoolean(false);
        InetAddress addr1 = InetAddress.getByName("159.75.134.56");
        InetAddress addr2 = InetAddress.getByName("2409:8a00::1");
        Dns delegate = hostname -> {
            if (failDns.get()) {
                throw new UnknownHostException("offline: " + hostname);
            }
            return Arrays.asList(addr1, addr2);
        };
        FallbackCachingDns dns = new FallbackCachingDns(delegate, store, now::get);

        List<InetAddress> first = dns.lookup("Relay.CodeWhisper.cc");
        assertEquals(Arrays.asList(addr1, addr2), first);
        assertTrue(store.get("relay.codewhisper.cc") != null);

        // Simulate DNS failure within 7-day TTL.
        failDns.set(true);
        now.addAndGet(FallbackCachingDns.ENTRY_TTL_MS - 1_000L);
        List<InetAddress> fallback = dns.lookup("relay.codewhisper.cc");
        assertEquals(Arrays.asList(addr1, addr2), fallback);
    }

    @Test
    public void expiresEntriesAfterTtlAndRethrowsUnknownHostException() throws Exception {
        FallbackCachingDns.CacheStore store = FallbackCachingDns.inMemoryStore();
        AtomicLong now = new AtomicLong(500_000L);
        AtomicBoolean failDns = new AtomicBoolean(false);
        InetAddress addr = InetAddress.getByName("100.66.1.82");
        Dns delegate = hostname -> {
            if (failDns.get()) {
                throw new UnknownHostException("dns down: " + hostname);
            }
            return Collections.singletonList(addr);
        };
        FallbackCachingDns dns = new FallbackCachingDns(delegate, store, now::get);

        assertEquals(Collections.singletonList(addr), dns.lookup("mac-studio.tailnet.ts.net"));

        failDns.set(true);
        now.addAndGet(FallbackCachingDns.ENTRY_TTL_MS + 1L);
        try {
            dns.lookup("mac-studio.tailnet.ts.net");
            fail("Expected UnknownHostException after TTL expiration");
        } catch (UnknownHostException expected) {
            assertTrue(expected.getMessage().contains("dns down"));
        }
    }

    @Test
    public void boundsCacheSizeByEvictingOldestEntries() throws Exception {
        FallbackCachingDns.CacheStore store = FallbackCachingDns.inMemoryStore();
        AtomicLong now = new AtomicLong(10_000L);
        Dns delegate = hostname -> Collections.singletonList(InetAddress.getByName("192.168.1.10"));
        FallbackCachingDns dns = new FallbackCachingDns(delegate, store, now::get, 3, FallbackCachingDns.ENTRY_TTL_MS);

        dns.lookup("h1.example.com");
        now.addAndGet(100L);
        dns.lookup("h2.example.com");
        now.addAndGet(100L);
        dns.lookup("h3.example.com");
        now.addAndGet(100L);
        dns.lookup("h4.example.com");

        assertEquals(3, store.getAll().size());
        assertFalse(store.getAll().containsKey("h1.example.com"));
        assertTrue(store.getAll().containsKey("h2.example.com"));
        assertTrue(store.getAll().containsKey("h3.example.com"));
        assertTrue(store.getAll().containsKey("h4.example.com"));
    }

    @Test
    public void rethrowsWhenCacheMisses() {
        FallbackCachingDns.CacheStore store = FallbackCachingDns.inMemoryStore();
        Dns delegate = hostname -> {
            throw new UnknownHostException("nxdomain: " + hostname);
        };
        FallbackCachingDns dns = new FallbackCachingDns(delegate, store, () -> 1_000L);
        try {
            dns.lookup("unknown.example.com");
            fail("Expected UnknownHostException on cache miss");
        } catch (UnknownHostException expected) {
            assertTrue(expected.getMessage().contains("nxdomain"));
        }
    }

    @Test
    public void fallsBackToCachedIpWithinTimeoutWhenPrimaryDnsBlocks() throws Exception {
        FallbackCachingDns.CacheStore store = FallbackCachingDns.inMemoryStore();
        AtomicLong now = new AtomicLong(2_000_000L);
        AtomicBoolean blockDns = new AtomicBoolean(false);
        CountDownLatch releaseBlocked = new CountDownLatch(1);
        InetAddress cachedAddr = InetAddress.getByName("159.75.134.56");
        InetAddress refreshedAddr = InetAddress.getByName("159.75.134.99");
        Dns delegate = hostname -> {
            if (blockDns.get()) {
                try {
                    releaseBlocked.await(5, TimeUnit.SECONDS);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
                return Collections.singletonList(refreshedAddr);
            }
            return Collections.singletonList(cachedAddr);
        };
        FallbackCachingDns dns = new FallbackCachingDns(
            delegate,
            store,
            now::get,
            FallbackCachingDns.MAX_ENTRIES,
            FallbackCachingDns.ENTRY_TTL_MS,
            80L);

        assertEquals(Collections.singletonList(cachedAddr), dns.lookup("relay.codewhisper.cc"));

        blockDns.set(true);
        long startNs = System.nanoTime();
        List<InetAddress> fallback = dns.lookup("relay.codewhisper.cc");
        long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startNs);

        assertEquals(Collections.singletonList(cachedAddr), fallback);
        assertTrue("expected fast cached fallback, took " + elapsedMs + "ms", elapsedMs < 1_000L);

        releaseBlocked.countDown();
        // Wait briefly for the background lookup to finish and persist the refreshed address.
        long waitDeadline = System.currentTimeMillis() + 1_000L;
        while (System.currentTimeMillis() < waitDeadline
            && !String.valueOf(store.get("relay.codewhisper.cc")).contains("159.75.134.99")) {
            Thread.sleep(10L);
        }
        assertTrue(String.valueOf(store.get("relay.codewhisper.cc")).contains("159.75.134.99"));
    }
}
