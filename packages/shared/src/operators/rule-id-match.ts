// Generic ordered matcher: first rule whose `id` is active in the fact map wins.
// Used by declarative policy tables whose matched branch is identified by a rule id.

export function matchOrderedRuleId<TRule extends { readonly id: string }, TFacts extends Record<string, boolean>>(
  rules: readonly TRule[],
  facts: TFacts,
): TRule | undefined {
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index];
    if (facts[rule.id] === true) return rule;
  }
  return undefined;
}
