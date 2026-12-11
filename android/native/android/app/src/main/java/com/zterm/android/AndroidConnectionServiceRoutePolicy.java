package com.zterm.android;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Typed route policy. Manual chooses one of {@link Path}; auto leaves path
 * selection to the service-side resolver.
 */
public final class AndroidConnectionServiceRoutePolicy {
    public enum Path {
        LAN("lan"),
        TAILSCALE("tailscale"),
        IPV4("ipv4"),
        IPV6("ipv6"),
        RTC_DIRECT("rtc-direct"),
        RTC_RELAY("rtc-relay");

        private static final Map<String, Path> BY_WIRE_TABLE;

        static {
            Map<String, Path> table = new HashMap<>();
            for (Path candidate : values()) {
                table.put(candidate.wire, candidate);
            }
            BY_WIRE_TABLE = Collections.unmodifiableMap(table);
        }

        private final String wire;

        Path(String wire) {
            this.wire = wire;
        }

        public String wireName() {
            return wire;
        }

        public static Path fromWireName(String name) {
            Path resolved = name == null ? null : BY_WIRE_TABLE.get(name);
            if (resolved == null) {
                throw new IllegalArgumentException("unknown route path: " + name);
            }
            return resolved;
        }
    }

    public enum Mode {
        AUTO("auto"),
        MANUAL("manual");

        private final String wire;

        Mode(String wire) {
            this.wire = wire;
        }

        public String wireName() {
            return wire;
        }
    }

    public final Mode mode;
    public final Path path;

    private AndroidConnectionServiceRoutePolicy(Mode mode, Path path) {
        this.mode = mode;
        this.path = path;
    }

    public static AndroidConnectionServiceRoutePolicy auto() {
        return new AndroidConnectionServiceRoutePolicy(Mode.AUTO, null);
    }

    public static AndroidConnectionServiceRoutePolicy manual(Path path) {
        if (path == null) {
            throw new IllegalArgumentException("manual policy requires a path");
        }
        return new AndroidConnectionServiceRoutePolicy(Mode.MANUAL, path);
    }

    public JSONObject toJson() throws JSONException {
        JSONObject json = new JSONObject();
        json.put("mode", mode.wireName());
        if (path != null) json.put("path", path.wireName());
        return json;
    }

    public static AndroidConnectionServiceRoutePolicy fromJson(JSONObject json) throws JSONException {
        if (json == null) {
            throw new IllegalArgumentException("route policy missing");
        }
        String mode = json.optString("mode", "");
        if (Mode.AUTO.wireName().equals(mode)) return auto();
        if (Mode.MANUAL.wireName().equals(mode)) {
            return manual(Path.fromWireName(json.optString("path", "")));
        }
        throw new IllegalArgumentException("invalid route policy mode: " + mode);
    }
}
