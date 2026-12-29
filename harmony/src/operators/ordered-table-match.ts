// Generic ordered rule-table matcher for Harmony web operators; policy files stay declarative tables + matcher calls.

export function matchOrderedRule<T extends object>(
  rules: readonly T[],
  facts: Record<string, unknown>,
): T | undefined {
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index] as Record<string, unknown>;
    let matched = true;
    const keys = Object.keys(facts);
    for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
      const key = keys[keyIndex];
      const expected = rule[key];
      if (expected !== undefined && expected !== facts[key]) {
        matched = false;
        break;
      }
    }
    if (matched) return rules[index];
  }
  return undefined;
}
