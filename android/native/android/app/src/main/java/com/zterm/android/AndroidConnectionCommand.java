package com.zterm.android;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Collections;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;

/**
 * Typed command envelope accepted by AndroidConnectionService.
 *
 * All wire serialization (toJson), deserialization (fromJson), and state-machine
 * event projection (toEvent) are driven from a single declarative COMMAND_CODEC_TABLE.
 */
public final class AndroidConnectionCommand {
    public enum Type {
        SET_ROUTE_POLICY,
        BIND_TARGET,
        RELEASE_TARGET,
        OPEN_CHANNEL,
        CHANNEL_MESSAGE,
        CHANNEL_BINARY,
        CLOSE_CHANNEL,
        TARGET_MESSAGE,
        PULSE_SESSION_NOTIFICATION,
        RECOVER_TARGET
    }

    @FunctionalInterface
    private interface JsonEncoder {
        void encode(AndroidConnectionCommand cmd, JSONObject json) throws JSONException;
    }

    @FunctionalInterface
    private interface JsonDecoder {
        AndroidConnectionCommand decode(JSONObject json) throws JSONException;
    }

    private static final class CommandCodecRow {
        final Type type;
        final String wireType;
        final JsonEncoder encoder;
        final JsonDecoder decoder;
        final Function<AndroidConnectionCommand, AndroidConnectionServiceEvent> toEvent;

        CommandCodecRow(
            Type type,
            String wireType,
            JsonEncoder encoder,
            JsonDecoder decoder,
            Function<AndroidConnectionCommand, AndroidConnectionServiceEvent> toEvent
        ) {
            this.type = type;
            this.wireType = wireType;
            this.encoder = encoder;
            this.decoder = decoder;
            this.toEvent = toEvent;
        }
    }

    private static final Function<AndroidConnectionCommand, AndroidConnectionServiceEvent> REJECT_CHANNEL_EVENT =
        cmd -> { throw new IllegalStateException("channel command is not a state-machine event"); };

    private static final List<CommandCodecRow> COMMAND_CODEC_TABLE = List.of(
        new CommandCodecRow(
            Type.SET_ROUTE_POLICY,
            "set-manual-route-policy",
            (c, j) -> { if (c.policy != null) j.put("policy", c.policy.toJson()); },
            j -> setRoutePolicy(AndroidConnectionServiceRoutePolicy.fromJson(j.optJSONObject("policy"))),
            c -> AndroidConnectionServiceEvent.setRoutePolicy(c.policy)
        ),
        new CommandCodecRow(
            Type.BIND_TARGET,
            "bind-target",
            (c, j) -> { if (c.target != null) j.put("target", c.target.toJson()); },
            j -> bindTarget(AndroidConnectionServiceTarget.fromJson(j.optJSONObject("target"))),
            c -> AndroidConnectionServiceEvent.bindTarget(c.target)
        ),
        new CommandCodecRow(
            Type.RELEASE_TARGET,
            "release-target",
            (c, j) -> { j.put("targetKey", c.targetKey); j.put("reason", c.reason); },
            j -> releaseTarget(requireTargetKey(j), j.optString("reason", "unspecified")),
            c -> AndroidConnectionServiceEvent.releaseTarget(c.reason)
        ),
        new CommandCodecRow(
            Type.OPEN_CHANNEL,
            "open-channel",
            (c, j) -> {
                j.put("targetKey", c.targetKey);
                j.put("channelId", c.channelId);
                j.put("sessionName", c.sessionName);
                if (c.channelOptions != null) j.put("options", c.channelOptions);
            },
            j -> openChannel(
                requireTargetKey(j),
                j.optString("channelId", ""),
                j.optString("sessionName", ""),
                j.optJSONObject("options")
            ),
            c -> { throw new IllegalStateException("open-channel is not a state-machine event"); }
        ),
        new CommandCodecRow(
            Type.CHANNEL_MESSAGE,
            "channel-message",
            (c, j) -> { j.put("targetKey", c.targetKey); j.put("channelId", c.channelId); j.put("message", c.channelMessage); },
            j -> channelMessage(requireTargetKey(j), j.optString("channelId", ""), j.optJSONObject("message")),
            REJECT_CHANNEL_EVENT
        ),
        new CommandCodecRow(
            Type.CHANNEL_BINARY,
            "channel-binary",
            (c, j) -> { j.put("targetKey", c.targetKey); j.put("channelId", c.channelId); j.put("dataBase64", c.channelDataBase64); },
            j -> channelBinary(requireTargetKey(j), j.optString("channelId", ""), j.optString("dataBase64", "")),
            REJECT_CHANNEL_EVENT
        ),
        new CommandCodecRow(
            Type.CLOSE_CHANNEL,
            "close-channel",
            (c, j) -> { j.put("targetKey", c.targetKey); j.put("channelId", c.channelId); j.put("reason", c.reason); },
            j -> closeChannel(requireTargetKey(j), j.optString("channelId", ""), j.optString("reason", "user-close")),
            REJECT_CHANNEL_EVENT
        ),
        new CommandCodecRow(
            Type.PULSE_SESSION_NOTIFICATION,
            "pulse-session-notification",
            (c, j) -> {
                j.put("targetKey", c.targetKey);
                j.put("channelId", c.channelId);
            },
            j -> {
                String channelId = j.optString("channelId", "").trim();
                if (channelId.isEmpty()) {
                    throw new IllegalArgumentException("pulse-session-notification channelId missing");
                }
                return pulseSessionNotification(requireTargetKey(j), channelId);
            },
            REJECT_CHANNEL_EVENT
        ),
        new CommandCodecRow(
            Type.TARGET_MESSAGE,
            "target-message",
            (c, j) -> {
                j.put("targetKey", c.targetKey);
                if (c.requestId != null && !c.requestId.isEmpty()) j.put("requestId", c.requestId);
                j.put("message", c.targetMessage);
            },
            j -> {
                JSONObject message = j.optJSONObject("message");
                if (message == null) throw new IllegalArgumentException("target-message message missing");
                return targetMessage(requireTargetKey(j), j.optString("requestId", ""), message);
            },
            REJECT_CHANNEL_EVENT
        ),
        new CommandCodecRow(
            Type.RECOVER_TARGET,
            "recover-target",
            (c, j) -> {
                j.put("targetKey", c.targetKey);
                j.put("reason", c.reason);
                j.put("forceReset", c.forceReset);
            },
            j -> recoverTarget(
                requireTargetKey(j),
                j.optString("reason", "ui-recover"),
                j.optBoolean("forceReset", false)
            ),
            REJECT_CHANNEL_EVENT
        )
    );

    private static final Map<Type, CommandCodecRow> CODEC_BY_TYPE;
    private static final Map<String, CommandCodecRow> CODEC_BY_WIRE_TYPE;

    static {
        EnumMap<Type, CommandCodecRow> byType = new EnumMap<>(Type.class);
        Map<String, CommandCodecRow> byWire = new HashMap<>();
        for (CommandCodecRow row : COMMAND_CODEC_TABLE) {
            byType.put(row.type, row);
            byWire.put(row.wireType, row);
        }
        if (byType.size() != Type.values().length) {
            throw new IllegalStateException("COMMAND_CODEC_TABLE missing command Type rows");
        }
        CODEC_BY_TYPE = Collections.unmodifiableMap(byType);
        CODEC_BY_WIRE_TYPE = Collections.unmodifiableMap(byWire);
    }

    public final Type type;
    public final AndroidConnectionServiceRoutePolicy policy;
    public final AndroidConnectionServiceTarget target;
    public final String reason;
    public final String targetKey;
    public final String sessionName;
    public final String channelId;
    public final JSONObject channelMessage;
    public final String channelDataBase64;
    public final JSONObject channelOptions;
    public final String requestId;
    public final JSONObject targetMessage;
    public final boolean forceReset;

    private AndroidConnectionCommand(Type type,
                                     AndroidConnectionServiceRoutePolicy policy,
                                     AndroidConnectionServiceTarget target,
                                     String reason,
                                     String targetKey,
                                     String sessionName,
                                     String channelId,
                                     JSONObject channelMessage,
                                     String channelDataBase64,
                                     JSONObject channelOptions,
                                     String requestId,
                                     JSONObject targetMessage) {
        this(type, policy, target, reason, targetKey, sessionName, channelId,
            channelMessage, channelDataBase64, channelOptions, requestId, targetMessage, false);
    }

    private AndroidConnectionCommand(Type type,
                                     AndroidConnectionServiceRoutePolicy policy,
                                     AndroidConnectionServiceTarget target,
                                     String reason,
                                     String targetKey,
                                     String sessionName,
                                     String channelId,
                                     JSONObject channelMessage,
                                     String channelDataBase64,
                                     JSONObject channelOptions,
                                     String requestId,
                                     JSONObject targetMessage,
                                     boolean forceReset) {
        this.type = type;
        this.policy = policy;
        this.target = target;
        this.reason = reason;
        this.targetKey = targetKey;
        this.sessionName = sessionName;
        this.channelId = channelId;
        this.channelMessage = channelMessage;
        this.channelDataBase64 = channelDataBase64;
        this.channelOptions = channelOptions;
        this.requestId = requestId;
        this.targetMessage = targetMessage;
        this.forceReset = forceReset;
    }

    public static AndroidConnectionCommand setRoutePolicy(AndroidConnectionServiceRoutePolicy policy) {
        return setRoutePolicy(policy, null);
    }

    public static AndroidConnectionCommand setRoutePolicy(AndroidConnectionServiceRoutePolicy policy, String targetKey) {
        return new AndroidConnectionCommand(Type.SET_ROUTE_POLICY, policy, null, null,
            targetKey, null, null, null, null, null, null, null);
    }

    public static AndroidConnectionCommand bindTarget(AndroidConnectionServiceTarget target) {
        return new AndroidConnectionCommand(Type.BIND_TARGET, null, target, null,
            null, null, null, null, null, null, null, null);
    }

    public static AndroidConnectionCommand releaseTarget(String targetKey, String reason) {
        return new AndroidConnectionCommand(Type.RELEASE_TARGET, null, null,
            reason == null || reason.trim().isEmpty() ? "unspecified" : reason.trim(),
            targetKey, null, null, null, null, null, null, null);
    }

    public static AndroidConnectionCommand openChannel(String targetKey, String channelId, String sessionName, JSONObject options) {
        return new AndroidConnectionCommand(Type.OPEN_CHANNEL, null, null, null,
            targetKey, sessionName, channelId, null, null, options, null, null);
    }

    public static AndroidConnectionCommand channelMessage(String targetKey, String channelId, JSONObject message) {
        return new AndroidConnectionCommand(Type.CHANNEL_MESSAGE, null, null, null,
            targetKey, null, channelId, message, null, null, null, null);
    }

    public static AndroidConnectionCommand channelBinary(String targetKey, String channelId, String dataBase64) {
        return new AndroidConnectionCommand(Type.CHANNEL_BINARY, null, null, null,
            targetKey, null, channelId, null, dataBase64, null, null, null);
    }

    public static AndroidConnectionCommand closeChannel(String targetKey, String channelId, String reason) {
        return new AndroidConnectionCommand(Type.CLOSE_CHANNEL, null, null, reason,
            targetKey, null, channelId, null, null, null, null, null);
    }

    public static AndroidConnectionCommand targetMessage(String targetKey, String requestId, JSONObject message) {
        if (targetKey == null || targetKey.trim().isEmpty()) {
            throw new IllegalArgumentException("target-message targetKey missing");
        }
        if (message == null) {
            throw new IllegalArgumentException("target-message message missing");
        }
        return new AndroidConnectionCommand(Type.TARGET_MESSAGE, null, null, null,
            targetKey.trim(), null, null, null, null, null,
            requestId == null ? null : requestId.trim(), message);
    }

    public static AndroidConnectionCommand pulseSessionNotification(String targetKey, String channelId) {
        return new AndroidConnectionCommand(Type.PULSE_SESSION_NOTIFICATION, null, null, null,
            targetKey, null, channelId, null, null, null, null, null);
    }

    public static AndroidConnectionCommand recoverTarget(String targetKey, String reason, boolean forceReset) {
        if (targetKey == null || targetKey.trim().isEmpty()) {
            throw new IllegalArgumentException("recover-target targetKey missing");
        }
        String safeReason = (reason == null || reason.trim().isEmpty()) ? "ui-recover" : reason.trim();
        return new AndroidConnectionCommand(Type.RECOVER_TARGET, null, null, safeReason,
            targetKey.trim(), null, null, null, null, null, null, null, forceReset);
    }

    public JSONObject toJson() throws JSONException {
        JSONObject json = new JSONObject();
        CommandCodecRow row = CODEC_BY_TYPE.get(type);
        if (row != null) {
            json.put("type", row.wireType);
            row.encoder.encode(this, json);
        }
        return json;
    }

    public static AndroidConnectionCommand fromJson(JSONObject json) throws JSONException {
        if (json == null) throw new IllegalArgumentException("command payload missing");
        String wireType = json.optString("type", "");
        CommandCodecRow row = CODEC_BY_WIRE_TYPE.get(wireType);
        if (row == null) throw new IllegalArgumentException("unknown command type: " + wireType);
        return row.decoder.decode(json);
    }

    private static String requireTargetKey(JSONObject json) {
        String targetKey = json.optString("targetKey", "").trim();
        if (targetKey.isEmpty()) {
            throw new IllegalArgumentException("channel command targetKey missing");
        }
        return targetKey;
    }

    public AndroidConnectionServiceEvent toEvent() {
        CommandCodecRow row = CODEC_BY_TYPE.get(type);
        if (row == null) throw new IllegalStateException("unhandled command: " + type);
        return row.toEvent.apply(this);
    }
}
