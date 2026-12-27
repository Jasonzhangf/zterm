// Generic ordered rule-table engine for Harmony policy files.
// Policies keep declarative tables + matcher calls; loop/compare execution lives here.

export function matchOrderedRule<T extends object>(
  rules: readonly T[],
  facts: Record<string, Object>,
): T | undefined {
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index] as Record<string, Object>;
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

// Ordered matcher variant where a boolean fact may be overridden per-rule by a numeric threshold field.
export function matchOrderedRuleWithThreshold<T extends object>(
  rules: readonly T[],
  facts: Record<string, Object>,
  thresholdFactKey: string,
  overrideField: string,
  measuredValue: number,
): T | undefined {
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index] as Record<string, Object>;
    let matched = true;
    const keys = Object.keys(facts);
    for (let keyIndex = 0; keyIndex < keys.length; keyIndex += 1) {
      const key = keys[keyIndex];
      const override = rule[overrideField];
      if (key === thresholdFactKey && typeof override === 'number') {
        if (measuredValue < override) {
          matched = false;
          break;
        }
        continue;
      }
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
