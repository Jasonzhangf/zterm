package com.zterm.android;

import android.content.Context;
import android.content.SharedPreferences;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.Collections;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import okhttp3.Dns;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Persistent DNS fallback cache for OkHttp.
 *
 * Wraps {@link Dns#SYSTEM} (or an injected delegate). Every successful lookup
 * persists the resolved IP literals with {@code updatedAtMs} into
 * {@code SharedPreferences} ({@value #PREFS_NAME}) with a 7-day TTL and bounded
 * entry count. On {@link UnknownHostException}, returns cached numeric
 * {@link InetAddress} entries so OkHttp preserves original hostname TLS SNI,
 * Host header, and certificate validation.
 */
final class FallbackCachingDns implements Dns {
    static final String PREFS_NAME = "zterm_dns_fallback_cache";
    static final long ENTRY_TTL_MS = 7L * 24L * 60L * 60L * 1000L;
    static final int MAX_ENTRIES = 64;
    static final long PRIMARY_LOOKUP_TIMEOUT_WHEN_CACHED_MS = 1_500L;
    private static final int DNS_EXECUTOR_MAX_THREADS = 8;
    private static final AtomicInteger DNS_THREAD_SEQ = new AtomicInteger(1);
    private static final ExecutorService DNS_LOOKUP_EXECUTOR = createDnsLookupExecutor();

    private static ExecutorService createDnsLookupExecutor() {
        ThreadPoolExecutor executor = new ThreadPoolExecutor(
            0,
            DNS_EXECUTOR_MAX_THREADS,
            30L,
            TimeUnit.SECONDS,
            new SynchronousQueue<>(),
            runnable -> {
                Thread thread = new Thread(runnable, "zterm-dns-lookup-" + DNS_THREAD_SEQ.getAndIncrement());
                thread.setDaemon(true);
                return thread;
            },
            new ThreadPoolExecutor.AbortPolicy());
        executor.allowCoreThreadTimeOut(true);
        return executor;
    }

    private static final Pattern IPV4_LITERAL = Pattern.compile(
        "^(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}$");
    private static final Pattern IPV6_LITERAL = Pattern.compile(
        "^[0-9a-fA-F:]+(?:%[a-zA-Z0-9._-]+)?$");

    @FunctionalInterface
    interface Clock {
        long nowMs();
    }

    interface CacheStore {
        String get(String key);
        void put(String key, String value);
        void remove(String key);
        Map<String, String> getAll();
    }

    private static final class CacheEntry {
        final List<String> ips;
        final long updatedAtMs;

        CacheEntry(List<String> ips, long updatedAtMs) {
            this.ips = ips;
            this.updatedAtMs = updatedAtMs;
        }
    }

    private static final class SharedPreferencesStore implements CacheStore {
        private final SharedPreferences prefs;

        SharedPreferencesStore(SharedPreferences prefs) {
            this.prefs = prefs;
        }

        @Override
        public String get(String key) {
            return prefs.getString(key, null);
        }

        @Override
        public void put(String key, String value) {
            prefs.edit().putString(key, value).apply();
        }

        @Override
        public void remove(String key) {
            prefs.edit().remove(key).apply();
        }

        @Override
        public Map<String, String> getAll() {
            return prefs.getAll().entrySet().stream()
                .filter(entry -> entry.getValue() instanceof String)
                .collect(Collectors.toMap(Map.Entry::getKey, entry -> (String) entry.getValue()));
        }
    }

    private static final class InMemoryStore implements CacheStore {
        private final Map<String, String> map = new ConcurrentHashMap<>();

        @Override
        public String get(String key) {
            return map.get(key);
        }

        @Override
        public void put(String key, String value) {
            map.put(key, value);
        }

        @Override
        public void remove(String key) {
            map.remove(key);
        }

        @Override
        public Map<String, String> getAll() {
            return Map.copyOf(map);
        }
    }

    private final Dns delegate;
    private final CacheStore store;
    private final Clock clock;
    private final int maxEntries;
    private final long ttlMs;
    private final long primaryLookupTimeoutWhenCachedMs;

    FallbackCachingDns(Dns delegate, CacheStore store, Clock clock) {
        this(delegate, store, clock, MAX_ENTRIES, ENTRY_TTL_MS, PRIMARY_LOOKUP_TIMEOUT_WHEN_CACHED_MS);
    }

    FallbackCachingDns(Dns delegate, CacheStore store, Clock clock, int maxEntries, long ttlMs) {
        this(delegate, store, clock, maxEntries, ttlMs, PRIMARY_LOOKUP_TIMEOUT_WHEN_CACHED_MS);
    }

    FallbackCachingDns(
        Dns delegate,
        CacheStore store,
        Clock clock,
        int maxEntries,
        long ttlMs,
        long primaryLookupTimeoutWhenCachedMs
    ) {
        this.delegate = Objects.requireNonNull(delegate, "delegate");
        this.store = Objects.requireNonNull(store, "store");
        this.clock = Objects.requireNonNull(clock, "clock");
        this.maxEntries = Math.max(1, maxEntries);
        this.ttlMs = Math.max(1L, ttlMs);
        this.primaryLookupTimeoutWhenCachedMs = Math.max(1L, primaryLookupTimeoutWhenCachedMs);
    }

    static FallbackCachingDns create(Context context) {
        CacheStore store = Optional.ofNullable(context)
            .map(ctx -> ctx.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE))
            .<CacheStore>map(SharedPreferencesStore::new)
            .orElseGet(InMemoryStore::new);
        return new FallbackCachingDns(Dns.SYSTEM, store, System::currentTimeMillis);
    }

    static CacheStore inMemoryStore() {
        return new InMemoryStore();
    }

    @Override
    public List<InetAddress> lookup(String hostname) throws UnknownHostException {
        String key = normalizeKey(hostname);
        if (isNumericIpLiteral(key)) {
            return delegate.lookup(hostname);
        }
        List<InetAddress> cached = readCachedAddresses(key);
        if (cached.isEmpty()) {
            List<InetAddress> resolved = delegate.lookup(hostname);
            persistResolved(key, resolved);
            return resolved;
        }
        Future<List<InetAddress>> pending;
        try {
            pending = DNS_LOOKUP_EXECUTOR.submit(() -> {
                List<InetAddress> resolved = delegate.lookup(hostname);
                if (resolved != null && !resolved.isEmpty()) {
                    persistResolved(key, resolved);
                }
                return resolved;
            });
        } catch (RuntimeException executorBusy) {
            return cached;
        }
        try {
            List<InetAddress> resolved = pending.get(primaryLookupTimeoutWhenCachedMs, TimeUnit.MILLISECONDS);
            return (resolved == null || resolved.isEmpty()) ? cached : resolved;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return cached;
        } catch (TimeoutException | ExecutionException failure) {
            return cached;
        }
    }

    private void persistResolved(String key, List<InetAddress> resolved) {
        List<String> ips = Optional.ofNullable(resolved)
            .orElseGet(Collections::emptyList)
            .stream()
            .filter(Objects::nonNull)
            .map(InetAddress::getHostAddress)
            .filter(FallbackCachingDns::isNumericIpLiteral)
            .distinct()
            .collect(Collectors.toList());
        boolean skip = key.isEmpty() || isNumericIpLiteral(key) || ips.isEmpty();
        Optional.of(skip)
            .filter(s -> !s)
            .ifPresent(ignored -> writeAndPrune(key, ips, clock.nowMs()));
    }

    private void writeAndPrune(String key, List<String> ips, long nowMs) {
        serialize(ips, nowMs).ifPresent(encoded -> store.put(key, encoded));
        Map<String, String> all = store.getAll();
        List<String> expiredKeys = all.entrySet().stream()
            .filter(entry -> deserialize(entry.getValue())
                .map(parsed -> isExpired(parsed.updatedAtMs, nowMs))
                .orElse(true))
            .map(Map.Entry::getKey)
            .collect(Collectors.toList());
        expiredKeys.forEach(store::remove);

        List<Map.Entry<String, Long>> liveSorted = all.entrySet().stream()
            .filter(entry -> !expiredKeys.contains(entry.getKey()))
            .map(entry -> deserialize(entry.getValue())
                .map(parsed -> Map.entry(entry.getKey(), parsed.updatedAtMs))
                .orElse(null))
            .filter(Objects::nonNull)
            .sorted(Comparator.comparingLong(Map.Entry::getValue))
            .collect(Collectors.toList());
        int overflow = Math.max(0, liveSorted.size() - maxEntries);
        liveSorted.stream()
            .limit(overflow)
            .map(Map.Entry::getKey)
            .forEach(store::remove);
    }

    private List<InetAddress> readCachedAddresses(String key) {
        long nowMs = clock.nowMs();
        return Optional.of(key)
            .filter(k -> !k.isEmpty())
            .map(store::get)
            .flatMap(FallbackCachingDns::deserialize)
            .filter(entry -> !isExpired(entry.updatedAtMs, nowMs))
            .map(entry -> entry.ips.stream()
                .filter(FallbackCachingDns::isNumericIpLiteral)
                .map(FallbackCachingDns::parseNumericAddress)
                .filter(Optional::isPresent)
                .map(Optional::get)
                .collect(Collectors.toList()))
            .orElseGet(Collections::emptyList);
    }

    private boolean isExpired(long updatedAtMs, long nowMs) {
        return updatedAtMs <= 0L || (nowMs - updatedAtMs) > ttlMs;
    }

    private static String normalizeKey(String hostname) {
        return Optional.ofNullable(hostname)
            .map(value -> value.trim().toLowerCase(Locale.ROOT))
            .orElse("");
    }

    private static boolean isNumericIpLiteral(String ip) {
        String candidate = Optional.ofNullable(ip).map(String::trim).orElse("");
        return IPV4_LITERAL.matcher(candidate).matches()
            || (candidate.contains(":") && IPV6_LITERAL.matcher(candidate).matches());
    }

    private static Optional<InetAddress> parseNumericAddress(String ip) {
        try {
            return Optional.of(InetAddress.getByName(ip));
        } catch (UnknownHostException ignored) {
            return Optional.empty();
        }
    }

    private static Optional<String> serialize(List<String> ips, long updatedAtMs) {
        try {
            JSONArray array = new JSONArray();
            ips.forEach(array::put);
            JSONObject obj = new JSONObject();
            obj.put("ips", array);
            obj.put("updatedAtMs", updatedAtMs);
            return Optional.of(obj.toString());
        } catch (JSONException ignored) {
            return Optional.empty();
        }
    }

    private static Optional<CacheEntry> deserialize(String raw) {
        return Optional.ofNullable(raw)
            .filter(value -> !value.isEmpty())
            .flatMap(value -> {
                try {
                    JSONObject obj = new JSONObject(value);
                    JSONArray array = obj.optJSONArray("ips");
                    long updatedAtMs = obj.optLong("updatedAtMs", 0L);
                    List<String> ips = Optional.ofNullable(array)
                        .map(arr -> IntStream.range(0, arr.length())
                            .mapToObj(idx -> arr.optString(idx, ""))
                            .filter(FallbackCachingDns::isNumericIpLiteral)
                            .collect(Collectors.toList()))
                        .orElseGet(Collections::emptyList);
                    return ips.isEmpty()
                        ? Optional.empty()
                        : Optional.of(new CacheEntry(ips, updatedAtMs));
                } catch (JSONException ignored) {
                    return Optional.empty();
                }
            });
    }
}
