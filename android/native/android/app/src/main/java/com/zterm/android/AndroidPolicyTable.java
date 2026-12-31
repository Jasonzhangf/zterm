package com.zterm.android;

import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Thin fail-closed JNI PEP wrapper around the single Rust `appsdk-table-engine`
 * policy-table PDP in `zterm-dagpipe`.
 *
 * Zero handwritten expression parsing or row matching lives in Java: all policy
 * specs are validated and evaluated inside Rust over JNI.
 */
final class AndroidPolicyTable {
    private static final Match NO_MATCH = new Match(null);

    private final String specJson;

    private AndroidPolicyTable(String specJson) {
        this.specJson = specJson;
    }

    static AndroidPolicyTable fromJson(String specJson) {
        if (specJson == null) {
            throw new IllegalArgumentException("invalid policy table spec: null");
        }
        String responseJson = DagpipeCoreBridge.validatePolicyTable(specJson);
        JSONObject response = parseResponse(responseJson);
        if (!response.optBoolean("ok", false)) {
            throw translateError(response, "illegal_argument");
        }
        return new AndroidPolicyTable(specJson);
    }

    Object evaluate(String tableName, Map<String, Object> facts) {
        Match match = match(tableName, facts);
        if (match == NO_MATCH) {
            throw new IllegalStateException("Unmatched policy table row: " + tableName);
        }
        return match.value;
    }

    String action(String tableName, Map<String, Object> facts) {
        Object value = evaluate(tableName, facts);
        if (!(value instanceof String)) {
            throw new IllegalStateException("Policy action must be a string in table: " + tableName);
        }
        return (String) value;
    }

    Optional<String> tryAction(String tableName, Map<String, Object> facts) {
        Match match = match(tableName, facts);
        return match == NO_MATCH ? Optional.empty() : Optional.ofNullable(match.value).map(String::valueOf);
    }

    boolean flag(String tableName, Map<String, Object> facts) {
        Object value = evaluate(tableName, facts);
        if (!(value instanceof Boolean)) {
            throw new IllegalStateException("Policy result must be boolean in table: " + tableName);
        }
        return (Boolean) value;
    }

    int integer(String tableName, Map<String, Object> facts) {
        Object value = evaluate(tableName, facts);
        if (!(value instanceof Number)) {
            throw new IllegalStateException("Policy result must be numeric in table: " + tableName);
        }
        return ((Number) value).intValue();
    }

    private Match match(String tableName, Map<String, Object> facts) {
        if (tableName == null) {
            throw new IllegalArgumentException("Unknown policy table: null");
        }
        String factsJson = encodeFacts(facts).toString();
        String responseJson = DagpipeCoreBridge.evaluatePolicyTable(specJson, tableName, factsJson);
        JSONObject response = parseResponse(responseJson);
        if (!response.optBoolean("ok", false)) {
            throw translateError(response, "illegal_state");
        }
        if (!response.optBoolean("matched", false)) {
            return NO_MATCH;
        }
        Object rawValue = response.has("value") ? response.opt("value") : JSONObject.NULL;
        return new Match(decodeValue(rawValue));
    }

    private static JSONObject parseResponse(String responseJson) {
        try {
            return new JSONObject(responseJson);
        } catch (JSONException error) {
            throw new IllegalStateException("Invalid JNI policy table response: " + responseJson, error);
        }
    }

    private static RuntimeException translateError(JSONObject response, String defaultKind) {
        String kind = response.optString("errorKind", defaultKind);
        String message = response.optString("error", "Policy table evaluation failed");
        if ("illegal_argument".equals(kind)) {
            return new IllegalArgumentException(message);
        }
        return new IllegalStateException(message);
    }

    private static JSONObject encodeFacts(Map<String, Object> facts) {
        JSONObject json = new JSONObject();
        if (facts == null) {
            return json;
        }
        for (Map.Entry<String, Object> entry : facts.entrySet()) {
            try {
                json.put(entry.getKey(), encodeValue(entry.getValue()));
            } catch (JSONException error) {
                throw new IllegalArgumentException("Invalid policy fact: " + entry.getKey(), error);
            }
        }
        return json;
    }

    private static Object encodeValue(Object value) throws JSONException {
        if (value == null) {
            return JSONObject.NULL;
        }
        if (value instanceof Boolean || value instanceof Number || value instanceof String) {
            return value;
        }
        if (value instanceof Enum<?>) {
            return ((Enum<?>) value).name();
        }
        if (value instanceof JSONObject || value instanceof JSONArray) {
            return value;
        }
        if (value instanceof Collection<?>) {
            JSONArray array = new JSONArray();
            for (Object item : (Collection<?>) value) {
                array.put(encodeValue(item));
            }
            return array;
        }
        if (value instanceof Map<?, ?>) {
            JSONObject obj = new JSONObject();
            for (Map.Entry<?, ?> entry : ((Map<?, ?>) value).entrySet()) {
                obj.put(String.valueOf(entry.getKey()), encodeValue(entry.getValue()));
            }
            return obj;
        }
        if (value.getClass().isArray()) {
            int length = java.lang.reflect.Array.getLength(value);
            JSONArray array = new JSONArray();
            for (int i = 0; i < length; i++) {
                array.put(encodeValue(java.lang.reflect.Array.get(value, i)));
            }
            return array;
        }
        return String.valueOf(value);
    }

    private static Object decodeValue(Object value) {
        if (value == null || JSONObject.NULL.equals(value)) {
            return null;
        }
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray) value;
            List<Object> list = new ArrayList<>(array.length());
            for (int i = 0; i < array.length(); i++) {
                list.add(decodeValue(array.opt(i)));
            }
            return list;
        }
        return value;
    }

    private static final class Match {
        final Object value;
        Match(Object value) { this.value = value; }
    }

    public static Integer toNullableInt(Object result) {
        if (result instanceof Number) return ((Number) result).intValue();
        return null;
    }
}
