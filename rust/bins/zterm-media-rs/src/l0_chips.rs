//! Shared L0 atomic chips for `zterm-media-rs` circuits (AppSDK Chip Spec §11.1).
//!
//! Both primitives are domain-free, zero-IO and read their discrete rules only from the
//! caller circuit's cold slot (`&C`) through a narrow trait, so one L0 step function is wired
//! into many L1 circuits (`Chip::new(.., decide_flag_row)` / `Chip::new(.., fold_lanes)`):
//! - `decide_flag_row`: classify a fixed vector of boolean facts into exactly one table row.
//! - `fold_lanes`: fold a borrowed batch of numeric lanes with one table-declared fold per lane.
//!
//! Rules are evaluated only via `appsdk_table_engine::find_rule` (ambiguous rows are rejected).
use appsdk_table_engine as table_engine;

/// A chip value with an opaque pass-through payload, so a shared L0 step can sit between
/// domain steps without the domain data leaking into the L0 contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Tagged<V, P> {
    pub value: V,
    pub payload: P,
}

/// One decision row: every fact slot is `Some(expected)` or `None` (any value).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct FlagRow<O, const N: usize> {
    pub when: [Option<bool>; N],
    pub out: O,
}

/// Row-literal shorthands: fact must be true / must be false / any value.
pub(crate) const IS: Option<bool> = Some(true);
pub(crate) const NOT: Option<bool> = Some(false);
pub(crate) const ANY: Option<bool> = None;

/// Cold-slot view consumed by [`decide_flag_row`].
pub(crate) trait FlagRowTable<const N: usize> {
    type Out: Copy;
    fn flag_rows(&self) -> &[FlagRow<Self::Out, N>];
}

/// Typed cold policy that owns exactly one flag decision table. Domain modules alias it per
/// decision (`type XxxColdPolicy = FlagRowPolicy<'static, XxxOut, N>`), so each table keeps a
/// distinct cold type while sharing one L0 evaluator.
#[derive(Debug, Clone, Copy)]
pub(crate) struct FlagRowPolicy<'a, O, const N: usize> {
    pub rules: &'a [FlagRow<O, N>],
}

impl<O: Copy, const N: usize> FlagRowTable<N> for FlagRowPolicy<'_, O, N> {
    type Out = O;
    fn flag_rows(&self) -> &[FlagRow<O, N>] {
        self.rules
    }
}

impl<O: Copy, const N: usize> FlagRowPolicy<'_, O, N> {
    /// Single-step use of the L0 chip (no circuit shell): facts -> unique row output.
    pub(crate) fn decide(&self, facts: [bool; N]) -> Result<O, String> {
        decide_flag_row(self, Tagged { value: facts, payload: () }).map(|t| t.value)
    }
}

/// L0 `decide_flag_row`: boolean facts -> the unique matching row output.
pub(crate) fn decide_flag_row<C, P, const N: usize>(
    cold: &C,
    facts: Tagged<[bool; N], P>,
) -> Result<Tagged<C::Out, P>, String>
where
    C: FlagRowTable<N>,
{
    let row = table_engine::find_rule(cold.flag_rows(), |row| {
        row.when
            .iter()
            .zip(facts.value.iter())
            .all(|(expected, fact)| expected.is_none_or(|v| v == *fact))
    })
    .map_err(str::to_string)?
    .ok_or_else(|| "FLAG_ROW_NO_MATCH".to_string())?;
    Ok(Tagged { value: row.out, payload: facts.payload })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LaneFold {
    Max,
    Min,
    Sum,
}

/// One fold row: which fold applies to lane `lane`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct LaneFoldRule {
    pub lane: usize,
    pub fold: LaneFold,
}

/// Cold-slot view consumed by [`fold_lanes`].
pub(crate) trait LaneFoldTable<const N: usize> {
    fn lane_fold_rows(&self) -> &[LaneFoldRule];
}

/// Batch item view consumed by [`fold_lanes`].
pub(crate) trait Lanes<const N: usize> {
    fn lanes(&self) -> [u32; N];
}

/// L0 `fold_lanes`: borrowed batch -> per-lane fold (`None` for an empty batch).
pub(crate) fn fold_lanes<C, T, const N: usize>(cold: &C, items: &[T]) -> Result<Option<[u32; N]>, String>
where
    C: LaneFoldTable<N>,
    T: Lanes<N>,
{
    let mut folds = [LaneFold::Max; N];
    for (lane, fold) in folds.iter_mut().enumerate() {
        *fold = table_engine::find_rule(cold.lane_fold_rows(), |row| row.lane == lane)
            .map_err(str::to_string)?
            .ok_or_else(|| "LANE_FOLD_NO_MATCH".to_string())?
            .fold;
    }
    let mut items = items.iter();
    let Some(first) = items.next() else {
        return Ok(None);
    };
    let mut acc = first.lanes();
    for item in items {
        for ((slot, value), fold) in acc.iter_mut().zip(item.lanes()).zip(folds) {
            *slot = match fold {
                LaneFold::Max => (*slot).max(value),
                LaneFold::Min => (*slot).min(value),
                LaneFold::Sum => slot.saturating_add(value),
            };
        }
    }
    Ok(Some(acc))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Rows(&'static [FlagRow<u8, 2>]);
    impl FlagRowTable<2> for Rows {
        type Out = u8;
        fn flag_rows(&self) -> &[FlagRow<u8, 2>] {
            self.0
        }
    }
    struct Folds(&'static [LaneFoldRule]);
    impl LaneFoldTable<2> for Folds {
        fn lane_fold_rows(&self) -> &[LaneFoldRule] {
            self.0
        }
    }
    impl Lanes<2> for [u32; 2] {
        fn lanes(&self) -> [u32; 2] {
            *self
        }
    }

    #[test]
    fn l0_ports_stay_within_64_bytes() {
        const { assert!(std::mem::size_of::<Tagged<[bool; 8], [u32; 8]>>() <= 64) };
        const { assert!(std::mem::size_of::<Option<[u32; 8]>>() <= 64) };
        const { assert!(std::mem::size_of::<&[[u32; 2]]>() <= 64) };
    }

    #[test]
    fn decide_flag_row_matches_unique_row_and_rejects_gaps_and_conflicts() {
        static ROWS: &[FlagRow<u8, 2>] = &[
            FlagRow { when: [Some(true), None], out: 1 },
            FlagRow { when: [Some(false), Some(true)], out: 2 },
        ];
        let facts = |a, b| Tagged { value: [a, b], payload: 7u8 };
        assert_eq!(decide_flag_row(&Rows(ROWS), facts(true, false)), Ok(Tagged { value: 1, payload: 7 }));
        assert_eq!(decide_flag_row(&Rows(ROWS), facts(false, true)).map(|t| t.value), Ok(2));
        assert_eq!(decide_flag_row(&Rows(ROWS), facts(false, false)), Err("FLAG_ROW_NO_MATCH".into()));
        static CONFLICT: &[FlagRow<u8, 2>] = &[
            FlagRow { when: [Some(true), None], out: 1 },
            FlagRow { when: [None, Some(true)], out: 2 },
        ];
        assert_eq!(decide_flag_row(&Rows(CONFLICT), facts(true, true)), Err("TABLE_RULE_AMBIGUOUS".into()));
    }

    #[test]
    fn fold_lanes_applies_table_declared_fold_per_lane() {
        static MAX_SUM: &[LaneFoldRule] = &[
            LaneFoldRule { lane: 0, fold: LaneFold::Max },
            LaneFoldRule { lane: 1, fold: LaneFold::Sum },
        ];
        static MIN_MIN: &[LaneFoldRule] = &[
            LaneFoldRule { lane: 0, fold: LaneFold::Min },
            LaneFoldRule { lane: 1, fold: LaneFold::Min },
        ];
        let items: &[[u32; 2]] = &[[3, 1], [5, 2], [4, 3]];
        assert_eq!(fold_lanes(&Folds(MAX_SUM), items), Ok(Some([5, 6])));
        assert_eq!(fold_lanes(&Folds(MIN_MIN), items), Ok(Some([3, 1])));
        assert_eq!(fold_lanes::<_, [u32; 2], 2>(&Folds(MAX_SUM), &[]), Ok(None));
        assert_eq!(fold_lanes(&Folds(&MAX_SUM[..1]), items), Err("LANE_FOLD_NO_MATCH".into()));
    }
}
