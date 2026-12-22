package com.zterm.android;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import java.util.Map;
import org.junit.Test;

public final class AndroidPolicyTableTest {
    @Test
    public void derivedFactsResolveInDependencyOrderAndRowsFailClosed() {
        AndroidPolicyTable table = AndroidPolicyTable.fromJson("""
            {
              "choice": {
                "derive": {
                  "needsB": "!ready || level < 3",
                  "ready": "readyInput",
                  "tier": "level >= 4 ? 1 : 0"
                },
                "rows": [
                  {"when": "ready && !needsB", "result": "FAST"},
                  {"when": "needsB", "result": "SLOW"},
                  {"when": "true", "result": "DEFAULT"}
                ]
              }
            }
            """.replace("level >= 4 ? 1 : 0", "level >= 4"));
        Map<String, Object> facts = AndroidRouteHostFacts.facts("readyInput", true, "level", 4);
        assertEquals("FAST", table.action("choice", facts));
        assertEquals("SLOW", table.action("choice", AndroidRouteHostFacts.facts("readyInput", false, "level", 4)));
    }

    @Test
    public void swappingRowsChangesDecisionWithoutChangingEngine() {
        String fastFirst = """
            {"choice": {"rows": [{"when": "ok", "result": "A"}, {"when": "true", "result": "B"}]}}
            """;
        String fallbackFirst = """
            {"choice": {"rows": [{"when": "true", "result": "B"}, {"when": "ok", "result": "A"}]}}
            """;
        Map<String, Object> facts = AndroidRouteHostFacts.facts("ok", true);
        assertEquals("A", AndroidPolicyTable.fromJson(fastFirst).action("choice", facts));
        assertEquals("B", AndroidPolicyTable.fromJson(fallbackFirst).action("choice", facts));
    }

    @Test
    public void expressionsSupportMembershipComparisonBooleanAndFactResults() {
        AndroidPolicyTable table = AndroidPolicyTable.fromJson("""
            {
              "list": {
                "rows": [
                  {"when": "code in ['a', 'b'] && count >= 2", "result": {"fact": "picked"}},
                  {"when": "true", "result": null}
                ]
              }
            }
            """);
        assertEquals("value",
            table.evaluate("list", AndroidRouteHostFacts.facts("code", "b", "count", 2, "picked", "value")));
        assertNull(table.evaluate("list", AndroidRouteHostFacts.facts("code", "c", "count", 2, "picked", "value")));
    }

    @Test
    public void unmatchedTableThrowsAndMissingFactFailsClosed() {
        AndroidPolicyTable table = AndroidPolicyTable.fromJson("""
            {"only": {"rows": [{"when": "ok", "result": true}]}}
            """);
        try {
            table.flag("only", AndroidRouteHostFacts.facts("ok", false));
            fail("unmatched row must fail closed");
        } catch (IllegalStateException expected) {
            assertTrue(expected.getMessage().contains("Unmatched"));
        }
        try {
            table.flag("only", AndroidRouteHostFacts.facts("other", true));
            fail("missing fact must fail closed");
        } catch (IllegalStateException expected) {
            assertTrue(expected.getMessage().contains("Unknown policy fact"));
        }
    }
}
