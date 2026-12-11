package com.zterm.android;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.Collections;
import java.util.EnumMap;
import java.util.Map;

public final class AndroidConnectionServiceEventEnvelope {
    public enum Kind {
        STATE_CHANGED("state-changed"),
        COMMAND_REJECTED("command-rejected"),
        PHYSICAL_ERROR("physical-error"),
        CHANNEL_OPENED("channel-opened"),
        CHANNEL_CLOSED("channel-closed"),
        SERVER_FRAME("server-frame"),
        CHANNEL_MESSAGE("channel-message");

        private final String wireName;
        Kind(String wireName) { this.wireName = wireName; }
        public String wireName() { return wireName; }
    }

    @FunctionalInterface
    private interface BuilderValidator {
        void validate(Builder b);
    }

    @FunctionalInterface
    private interface EnvelopeJsonEncoder {
        void encode(AndroidConnectionServiceEventEnvelope e, JSONObject json) throws JSONException;
    }

    private static final class EventSchemaRow {
        final BuilderValidator validator;
        final EnvelopeJsonEncoder encoder;

        EventSchemaRow(BuilderValidator validator, EnvelopeJsonEncoder encoder) {
            this.validator = validator;
            this.encoder = encoder;
        }
    }

    private static void requireChannelIdentity(Builder b) {
        if (b.targetKey == null || b.targetKey.trim().isEmpty()) {
            throw new IllegalArgumentException(b.kind.wireName() + " targetKey required");
        }
        if (b.channelId == null || b.channelId.trim().isEmpty()) {
            throw new IllegalArgumentException(b.kind.wireName() + " channelId required");
        }
        if (b.generation == null || b.generation.trim().isEmpty()) {
            throw new IllegalArgumentException(b.kind.wireName() + " generation required");
        }
    }

    private static final Map<Kind, EventSchemaRow> EVENT_ENVELOPE_SCHEMA_TABLE;

    static {
        EnumMap<Kind, EventSchemaRow> table = new EnumMap<>(Kind.class);
        table.put(Kind.STATE_CHANGED, new EventSchemaRow(
            b -> {
                if (b.snapshot == null) throw new IllegalArgumentException("state-changed snapshot required");
            },
            (e, json) -> json.put("snapshot", e.snapshot == null ? JSONObject.NULL : e.snapshot.toJson())
        ));
        table.put(Kind.COMMAND_REJECTED, new EventSchemaRow(
            b -> {
                if (b.rejectedCommand == null) throw new IllegalArgumentException("command-rejected command required");
            },
            (e, json) -> {
                json.put("command", e.rejectedCommand == null ? JSONObject.NULL : e.rejectedCommand.toJson());
                json.put("errorCode", e.errorCode == null ? "" : e.errorCode);
                json.put("errorMessage", e.errorMessage == null ? "" : e.errorMessage);
            }
        ));
        table.put(Kind.PHYSICAL_ERROR, new EventSchemaRow(
            b -> {},
            (e, json) -> {
                json.put("errorCode", e.errorCode == null ? "" : e.errorCode);
                json.put("errorMessage", e.errorMessage == null ? "" : e.errorMessage);
            }
        ));
        table.put(Kind.CHANNEL_OPENED, new EventSchemaRow(
            b -> {
                requireChannelIdentity(b);
                if (b.sessionName == null || b.sessionName.trim().isEmpty()) {
                    throw new IllegalArgumentException(b.kind.wireName() + " sessionName required");
                }
            },
            (e, json) -> {
                json.put("generation", e.generation == null ? "" : e.generation);
                json.put("channelId", e.channelId == null ? "" : e.channelId);
                json.put("sessionName", e.sessionName == null ? "" : sessionNameOrEmpty(e.sessionName));
                json.put("snapshot", e.snapshot == null ? JSONObject.NULL : e.snapshot.toJson());
            }
        ));
        table.put(Kind.CHANNEL_CLOSED, new EventSchemaRow(
            AndroidConnectionServiceEventEnvelope::requireChannelIdentity,
            (e, json) -> {
                json.put("generation", e.generation == null ? "" : e.generation);
                json.put("channelId", e.channelId == null ? "" : e.channelId);
                json.put("reason", e.reason == null ? "" : e.reason);
                if (e.code != null && !e.code.trim().isEmpty()) {
                    json.put("code", e.code);
                }
            }
        ));
        table.put(Kind.SERVER_FRAME, new EventSchemaRow(
            b -> {
                if (b.serverFrame == null) throw new IllegalArgumentException("server-frame payload required");
            },
            (e, json) -> json.put("frame", e.serverFrame == null ? JSONObject.NULL : e.serverFrame.toJson())
        ));
        table.put(Kind.CHANNEL_MESSAGE, new EventSchemaRow(
            b -> {
                if (b.channelMessage == null) throw new IllegalArgumentException("channel-message payload required");
            },
            (e, json) -> json.put("message", e.channelMessage == null ? JSONObject.NULL : e.channelMessage.toJson())
        ));
        if (table.size() != Kind.values().length) {
            throw new IllegalStateException("EVENT_ENVELOPE_SCHEMA_TABLE missing event Kind rows");
        }
        EVENT_ENVELOPE_SCHEMA_TABLE = Collections.unmodifiableMap(table);
    }

    private static String sessionNameOrEmpty(String sessionName) {
        return sessionName == null ? "" : sessionName;
    }

    public final Kind kind;
    public final AndroidConnectionServiceSnapshot snapshot;
    public final AndroidConnectionCommand rejectedCommand;
    public final String errorCode;
    public final String errorMessage;
    public final String targetKey;
    public final String generation;
    public final String channelId;
    public final String sessionName;
    public final String reason;
    public final String code;
    public final AndroidConnectionServiceServerFrameEvent serverFrame;
    public final AndroidConnectionServiceChannelMessageEvent channelMessage;

    private AndroidConnectionServiceEventEnvelope(Builder b) {
        this.kind = b.kind;
        this.snapshot = b.snapshot;
        this.rejectedCommand = b.rejectedCommand;
        this.errorCode = b.errorCode;
        this.errorMessage = b.errorMessage;
        this.targetKey = b.targetKey;
        this.generation = b.generation;
        this.channelId = b.channelId;
        this.sessionName = b.sessionName;
        this.reason = b.reason;
        this.code = b.code;
        this.serverFrame = b.serverFrame;
        this.channelMessage = b.channelMessage;
    }

    public JSONObject toJson() throws JSONException {
        JSONObject json = new JSONObject();
        json.put("kind", kind.wireName());
        if (targetKey != null && !targetKey.trim().isEmpty()) {
            json.put("targetKey", targetKey);
        }
        EventSchemaRow row = EVENT_ENVELOPE_SCHEMA_TABLE.get(kind);
        if (row != null) {
            row.encoder.encode(this, json);
        }
        return json;
    }

    public static AndroidConnectionServiceEventEnvelope stateChanged(AndroidConnectionServiceSnapshot snapshot) {
        return new Builder(Kind.STATE_CHANGED).snapshot(snapshot).build();
    }

    public static AndroidConnectionServiceEventEnvelope commandRejected(
        AndroidConnectionCommand command, String errorCode, String errorMessage) {
        return new Builder(Kind.COMMAND_REJECTED).rejectedCommand(command)
            .targetKey(command == null ? null : command.targetKey)
            .errorCode(errorCode).errorMessage(errorMessage).build();
    }

    public static AndroidConnectionServiceEventEnvelope physicalError(String errorCode, String errorMessage) {
        return new Builder(Kind.PHYSICAL_ERROR).errorCode(errorCode).errorMessage(errorMessage).build();
    }

    public static AndroidConnectionServiceEventEnvelope channelOpened(
        String targetKey, String generation, String channelId, String sessionName,
        AndroidConnectionServiceSnapshot snapshot) {
        return new Builder(Kind.CHANNEL_OPENED).targetKey(targetKey).generation(generation).channelId(channelId)
            .sessionName(sessionName).snapshot(snapshot).build();
    }

    public static AndroidConnectionServiceEventEnvelope channelClosed(
        String targetKey, String generation, String channelId, String reason, String code) {
        return new Builder(Kind.CHANNEL_CLOSED).targetKey(targetKey).generation(generation)
            .channelId(channelId).reason(reason).code(code).build();
    }

    public static AndroidConnectionServiceEventEnvelope serverFrame(AndroidConnectionServiceServerFrameEvent frame) {
        return new Builder(Kind.SERVER_FRAME).serverFrame(frame).build();
    }

    public static AndroidConnectionServiceEventEnvelope channelMessage(AndroidConnectionServiceChannelMessageEvent message) {
        return new Builder(Kind.CHANNEL_MESSAGE).channelMessage(message).build();
    }

    public static final class Builder {
        private final Kind kind;
        private AndroidConnectionServiceSnapshot snapshot;
        private AndroidConnectionCommand rejectedCommand;
        private String errorCode;
        private String errorMessage;
        private String targetKey;
        private String generation;
        private String channelId;
        private String sessionName;
        private String reason;
        private String code;
        private AndroidConnectionServiceServerFrameEvent serverFrame;
        private AndroidConnectionServiceChannelMessageEvent channelMessage;

        public Builder(Kind kind) { this.kind = kind; }
        public Builder snapshot(AndroidConnectionServiceSnapshot v) { this.snapshot = v; return this; }
        public Builder rejectedCommand(AndroidConnectionCommand v) { this.rejectedCommand = v; return this; }
        public Builder errorCode(String v) { this.errorCode = v; return this; }
        public Builder errorMessage(String v) { this.errorMessage = v; return this; }
        public Builder targetKey(String v) { this.targetKey = v; return this; }
        public Builder generation(String v) { this.generation = v; return this; }
        public Builder channelId(String v) { this.channelId = v; return this; }
        public Builder sessionName(String v) { this.sessionName = v; return this; }
        public Builder reason(String v) { this.reason = v; return this; }
        public Builder code(String v) { this.code = v; return this; }
        public Builder serverFrame(AndroidConnectionServiceServerFrameEvent v) { this.serverFrame = v; return this; }
        public Builder channelMessage(AndroidConnectionServiceChannelMessageEvent v) { this.channelMessage = v; return this; }
        public AndroidConnectionServiceEventEnvelope build() {
            EventSchemaRow row = kind == null ? null : EVENT_ENVELOPE_SCHEMA_TABLE.get(kind);
            if (row == null) {
                throw new IllegalArgumentException("unknown event envelope kind: " + kind);
            }
            row.validator.validate(this);
            return new AndroidConnectionServiceEventEnvelope(this);
        }
    }
}
