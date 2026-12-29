package com.zterm.android;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Declarative policy-table engine for Android native policy owners.
 *
 * Policy owners declare pure JSON data: derived facts plus ordered condition
 * rows and their actions/values. This engine owns expression evaluation and
 * row matching; policy classes only construct typed input facts and execute
 * the returned action. Unmatched rows fail closed with an exception.
 */
final class AndroidPolicyTable {
    private static final Match NO_MATCH = new Match(null);

    private final Map<String, CompiledTable> tables;

    private AndroidPolicyTable(Map<String, CompiledTable> tables) {
        this.tables = tables;
    }

    static AndroidPolicyTable fromJson(String specJson) {
        try {
            JSONObject root = new JSONObject(specJson);
            Map<String, CompiledTable> tables = new LinkedHashMap<>();
            for (java.util.Iterator<String> rootKeys = root.keys(); rootKeys.hasNext();) {
                String name = rootKeys.next();
                JSONObject tableJson = root.getJSONObject(name);
                Map<String, Expr> derive = new LinkedHashMap<>();
                JSONObject deriveJson = tableJson.optJSONObject("derive");
                if (deriveJson != null) {
                    for (java.util.Iterator<String> keys = deriveJson.keys(); keys.hasNext();) {
                        String fact = keys.next();
                        derive.put(fact, Expr.parse(deriveJson.getString(fact)));
                    }
                }
                JSONArray rowsJson = tableJson.getJSONArray("rows");
                List<Row> rows = new ArrayList<>();
                for (int i = 0; i < rowsJson.length(); i++) {
                    JSONObject rowJson = rowsJson.getJSONObject(i);
                    Object result = rowJson.has("result") ? rowJson.get("result") : rowJson.get("action");
                    if (!rowJson.has("result") && !rowJson.has("action")) {
                        throw new IllegalArgumentException("policy row missing result/action: " + name);
                    }
                    rows.add(new Row(Expr.parse(rowJson.getString("when")), result));
                }
                tables.put(name, new CompiledTable(derive, rows));
            }
            return new AndroidPolicyTable(tables);
        } catch (JSONException error) {
            throw new IllegalArgumentException("invalid policy table spec", error);
        }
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
        CompiledTable table = tables.get(tableName);
        if (table == null) {
            throw new IllegalArgumentException("Unknown policy table: " + tableName);
        }
        Map<String, Object> env = new LinkedHashMap<>(facts);
        List<String> pending = new ArrayList<>(table.derive.keySet());
        while (!pending.isEmpty()) {
            int before = pending.size();
            String lastMissing = "";
            for (String name : new ArrayList<>(pending)) {
                try {
                    env.put(name, table.derive.get(name).eval(env));
                    pending.remove(name);
                } catch (IllegalStateException error) {
                    if (error.getMessage() == null || !error.getMessage().startsWith("Unknown policy fact:")) throw error;
                    lastMissing = error.getMessage();
                }
            }
            if (pending.size() == before) {
                throw new IllegalStateException(lastMissing.length() > 0 ? lastMissing : "Cyclic policy derive facts");
            }
        }
        for (Row row : table.rows) {
            if (row.when.isTruthy(env)) {
                return new Match(resolveResult(row.result, env));
            }
        }
        return NO_MATCH;
    }

    private static Object resolveResult(Object result, Map<String, Object> env) {
        if (result instanceof JSONObject) {
            JSONObject obj = (JSONObject) result;
            if (obj.has("fact")) {
                String fact = obj.optString("fact");
                if (!env.containsKey(fact)) {
                    throw new IllegalStateException("Unknown result fact: " + fact);
                }
                return env.get(fact);
            }
        }
        if (JSONObject.NULL.equals(result)) return null;
        if (result instanceof JSONArray) {
            JSONArray array = (JSONArray) result;
            List<Object> list = new ArrayList<>();
            for (int i = 0; i < array.length(); i++) list.add(array.opt(i));
            return list;
        }
        return result;
    }

    private static final class Match {
        final Object value;
        Match(Object value) { this.value = value; }
    }

    private static final class CompiledTable {
        final Map<String, Expr> derive;
        final List<Row> rows;
        CompiledTable(Map<String, Expr> derive, List<Row> rows) {
            this.derive = derive;
            this.rows = rows;
        }
    }

    private static final class Row {
        final Expr when;
        final Object result;
        Row(Expr when, Object result) { this.when = when; this.result = result; }
    }

    @FunctionalInterface
    private interface Expr {
        Object eval(Map<String, Object> env);

        default boolean isTruthy(Map<String, Object> env) {
            Object value = eval(env);
            if (value instanceof Boolean) return (Boolean) value;
            throw new IllegalStateException("Policy condition must evaluate to boolean: " + value);
        }

        static Expr parse(String source) {
            Parser parser = new Parser(source);
            Expr expr = parser.parseExpression();
            parser.expectEnd();
            return expr;
        }
    }

    private static final class Parser {
        private final List<Token> tokens;
        private int index;

        Parser(String source) {
            this.tokens = tokenize(source);
        }

        Expr parseExpression() { return parseOr(); }

        private Expr parseOr() {
            Expr left = parseAnd();
            while (match("||")) {
                Expr right = parseAnd();
                Expr lhs = left;
                left = env -> bool(lhs.eval(env)) || bool(right.eval(env));
            }
            return left;
        }

        private Expr parseAnd() {
            Expr left = parseEquality();
            while (match("&&")) {
                Expr right = parseEquality();
                Expr lhs = left;
                left = env -> bool(lhs.eval(env)) && bool(right.eval(env));
            }
            return left;
        }

        private Expr parseEquality() {
            Expr left = parseCompare();
            while (true) {
                if (match("==")) {
                    Expr right = parseCompare();
                    Expr lhs = left;
                    left = env -> valuesEqual(lhs.eval(env), right.eval(env));
                } else if (match("!=")) {
                    Expr right = parseCompare();
                    Expr lhs = left;
                    left = env -> !valuesEqual(lhs.eval(env), right.eval(env));
                } else if (match("in")) {
                    Expr right = parseCompare();
                    Expr lhs = left;
                    left = env -> contains(right.eval(env), lhs.eval(env));
                } else {
                    return left;
                }
            }
        }

        private Expr parseCompare() {
            Expr left = parseUnary();
            while (true) {
                String op = peekOperator("<", "<=", ">", ">=");
                if (op == null) return left;
                index++;
                Expr right = parseUnary();
                Expr lhs = left;
                left = env -> compare(lhs.eval(env), right.eval(env), op);
            }
        }

        private Expr parseUnary() {
            if (match("!")) {
                Expr inner = parseUnary();
                return env -> !bool(inner.eval(env));
            }
            return parsePrimary();
        }

        private Expr parsePrimary() {
            Token token = next();
            if (token.kind == Kind.STRING) {
                Object value = token.value;
                return env -> value;
            }
            if (token.kind == Kind.NUMBER) {
                Object value = token.value;
                return env -> value;
            }
            if (token.kind == Kind.IDENT) {
                if ("true".equals(token.text)) return env -> Boolean.TRUE;
                if ("false".equals(token.text)) return env -> Boolean.FALSE;
                if ("null".equals(token.text)) return env -> null;
                if ("(".equals(token.text)) {
                    Expr inner = parseExpression();
                    expect(")");
                    return inner;
                }
                if ("[".equals(token.text)) {
                    List<Expr> items = new ArrayList<>();
                    if (!match("]")) {
                        items.add(parseExpression());
                        while (match(",")) items.add(parseExpression());
                        expect("]");
                    }
                    return env -> {
                        List<Object> values = new ArrayList<>();
                        for (Expr item : items) values.add(item.eval(env));
                        return values;
                    };
                }
                String name = token.text;
                return env -> {
                    if (!env.containsKey(name)) throw new IllegalStateException("Unknown policy fact: " + name);
                    return env.get(name);
                };
            }
            throw new IllegalArgumentException("Unexpected policy token: " + token.text);
        }

        void expectEnd() {
            if (index != tokens.size()) {
                throw new IllegalArgumentException("Trailing policy tokens: " + tokens.get(index).text);
            }
        }

        private boolean match(String text) {
            if (index < tokens.size() && tokens.get(index).text.equals(text)) {
                index++;
                return true;
            }
            return false;
        }

        private void expect(String text) {
            if (!match(text)) throw new IllegalArgumentException("Expected '" + text + "' in policy expression");
        }

        private String peekOperator(String... options) {
            if (index >= tokens.size()) return null;
            for (String option : options) {
                if (tokens.get(index).text.equals(option)) return option;
            }
            return null;
        }

        private Token next() {
            if (index >= tokens.size()) throw new IllegalArgumentException("Unexpected end of policy expression");
            return tokens.get(index++);
        }
    }

    private enum Kind { IDENT, STRING, NUMBER }

    private static final class Token {
        final Kind kind;
        final String text;
        final Object value;
        Token(Kind kind, String text, Object value) {
            this.kind = kind;
            this.text = text;
            this.value = value;
        }
    }

    private static List<Token> tokenize(String source) {
        List<Token> tokens = new ArrayList<>();
        int i = 0;
        while (i < source.length()) {
            char ch = source.charAt(i);
            if (Character.isWhitespace(ch)) { i++; continue; }
            if (ch == '"' || ch == '\'') {
                char quote = ch;
                StringBuilder sb = new StringBuilder();
                i++;
                while (i < source.length() && source.charAt(i) != quote) {
                    if (source.charAt(i) == '\\' && i + 1 < source.length()) {
                        i++;
                        sb.append(source.charAt(i));
                    } else {
                        sb.append(source.charAt(i));
                    }
                    i++;
                }
                i++;
                tokens.add(new Token(Kind.STRING, sb.toString(), sb.toString()));
                continue;
            }
            if (Character.isDigit(ch) || (ch == '-' && i + 1 < source.length() && Character.isDigit(source.charAt(i + 1)))) {
                int start = i;
                i++;
                while (i < source.length() && (Character.isDigit(source.charAt(i)) || source.charAt(i) == '.')) i++;
                String text = source.substring(start, i);
                Object number = text.contains(".") ? (Object) Double.parseDouble(text) : (Object) Long.parseLong(text);
                tokens.add(new Token(Kind.NUMBER, text, number));
                continue;
            }
            if (Character.isLetter(ch) || ch == '_') {
                int start = i;
                i++;
                while (i < source.length() && (Character.isLetterOrDigit(source.charAt(i)) || source.charAt(i) == '_')) i++;
                String text = source.substring(start, i);
                tokens.add(new Token(Kind.IDENT, text, text));
                continue;
            }
            if (i + 1 < source.length()) {
                String two = source.substring(i, i + 2);
                if (List.of("&&", "||", "==", "!=", "<=", ">=").contains(two)) {
                    tokens.add(new Token(Kind.IDENT, two, two));
                    i += 2;
                    continue;
                }
            }
            String one = String.valueOf(ch);
            tokens.add(new Token(Kind.IDENT, one, one));
            i++;
        }
        return tokens;
    }

    private static boolean bool(Object value) {
        if (!(value instanceof Boolean)) {
            throw new IllegalStateException("Policy boolean operand required: " + value);
        }
        return (Boolean) value;
    }

    private static boolean valuesEqual(Object left, Object right) {
        if (left instanceof Number && right instanceof Number) {
            return Double.compare(((Number) left).doubleValue(), ((Number) right).doubleValue()) == 0;
        }
        return Objects.equals(left, right);
    }

    private static boolean contains(Object collection, Object item) {
        if (collection instanceof List) {
            for (Object entry : (List<?>) collection) {
                if (valuesEqual(entry, item)) return true;
            }
            return false;
        }
        if (collection instanceof String && item != null) {
            return ((String) collection).contains(String.valueOf(item));
        }
        throw new IllegalStateException("Policy 'in' operand must be a list: " + collection);
    }

    private static boolean compare(Object left, Object right, String op) {
        if (!(left instanceof Number) || !(right instanceof Number)) {
            throw new IllegalStateException("Policy comparison requires numeric operands: " + left + " " + op + " " + right);
        }
        double a = ((Number) left).doubleValue();
        double b = ((Number) right).doubleValue();
        if ("<".equals(op)) return a < b;
        if ("<=".equals(op)) return a <= b;
        if (">".equals(op)) return a > b;
        return a >= b;
    }

    public static Integer toNullableInt(Object result) {
        if (result instanceof Number) return ((Number) result).intValue();
        return null;
    }
}
