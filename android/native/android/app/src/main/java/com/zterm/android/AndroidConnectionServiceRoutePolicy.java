// @policy-table
package com.zterm.android;

import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.Optional;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Typed route policy. Manual chooses one of {@link Path}; auto leaves path
 * selection to the service-side resolver. Wire parsing is table-driven by
 * enum wire names rather than handwritten branch chains.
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
            return Optional.ofNullable(name)
                .map(BY_WIRE_TABLE::get)
                .orElseThrow(() -> new IllegalArgumentException("unknown route path: " + name));
        }
    }

    public enum Mode {
        AUTO("auto") {
            @Override
            AndroidConnectionServiceRoutePolicy create(JSONObject json) {
                return auto();
            }
        },
        MANUAL("manual") {
            @Override
            AndroidConnectionServiceRoutePolicy create(JSONObject json) {
                return manual(Path.fromWireName(json.optString("path", "")));
            }
        };

        private static final Map<String, Mode> BY_WIRE_TABLE;

        static {
            Map<String, Mode> table = new HashMap<>();
            for (Mode candidate : values()) {
                table.put(candidate.wire, candidate);
            }
            BY_WIRE_TABLE = Collections.unmodifiableMap(table);
        }

        private final String wire;

        Mode(String wire) {
            this.wire = wire;
        }

        public String wireName() {
            return wire;
        }

        abstract AndroidConnectionServiceRoutePolicy create(JSONObject json);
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
        Path requiredPath = Optional.ofNullable(path)
            .orElseThrow(() -> new IllegalArgumentException("manual policy requires a path"));
        return new AndroidConnectionServiceRoutePolicy(Mode.MANUAL, requiredPath);
    }

    public JSONObject toJson() throws JSONException {
        JSONObject json = new JSONObject();
        json.put("mode", mode.wireName());
        Optional.ofNullable(path).map(Path::wireName).ifPresent(name -> {
            try {
                json.put("path", name);
            } catch (JSONException error) {
                throw new IllegalStateException(error);
            }
        });
        return json;
    }

    public static AndroidConnectionServiceRoutePolicy fromJson(JSONObject json) throws JSONException {
        JSONObject requiredJson = Optional.ofNullable(json)
            .orElseThrow(() -> new IllegalArgumentException("route policy missing"));
        String modeName = requiredJson.optString("mode", "");
        return Optional.ofNullable(Mode.BY_WIRE_TABLE.get(modeName))
            .orElseThrow(() -> new IllegalArgumentException("invalid route policy mode: " + modeName))
            .create(requiredJson);
    }
}
