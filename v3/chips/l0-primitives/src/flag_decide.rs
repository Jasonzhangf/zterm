// @chip:circuit-pure
use pipeline_runtime::operators::{
    cmp,
    flag_lut::{decide_flag_row, FlagRow, FlagRowPolicy, FlagRowTable, Tagged},
    logic::{self, SignalBus},
    lut, mux,
};

pub const FLAG_DECIDE_CHIP_ID: &str = "l0.flag_decide";

#[derive(Debug, Clone, Copy)]
pub struct FlagDecisionPolicy<'a, O: Copy, const N: usize> {
    pub rows: &'a [FlagRow<O, N>],
    pub required_mask: u64,
    pub enforce_mask: bool,
    pub deny_on_empty_mask: bool,
}

impl<O: Copy, const N: usize> FlagRowTable<N> for FlagDecisionPolicy<'_, O, N> {
    type Out = O;

    fn flag_rows(&self) -> &[FlagRow<Self::Out, N>] {
        self.rows
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlagEvalIn {
    pub facts: [bool; 8],
    pub context_id: u64,
    pub mask_override: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FlagEvalOut {
    pub verdict: u16,
    pub context_id: u64,
    pub mask_ok: bool,
    pub empty_mask: bool,
}

const _: () = assert!(core::mem::size_of::<FlagEvalIn>() <= 64);
const _: () = assert!(core::mem::size_of::<FlagEvalOut>() <= 64);

pub fn decide_tagged_flags<O: Copy, P, const N: usize>(
    policy: &FlagDecisionPolicy<'_, O, N>,
    facts: Tagged<[bool; N], P>,
) -> Result<Tagged<O, P>, String> {
    decide_flag_row(policy, facts)
}

pub fn decide_flag_bus(
    policy: &FlagDecisionPolicy<'_, u16, 8>,
    input: FlagEvalIn,
) -> Result<FlagEvalOut, String> {
    let bus = SignalBus::<8>::from_wires(input.facts);
    let effective_mask = mux::mux2(
        cmp::ne(input.mask_override, 0),
        input.mask_override,
        policy.required_mask,
    );
    let empty_mask = cmp::eq(effective_mask, 0);
    let mask_ok = logic::implies(
        policy.enforce_mask,
        logic::and(
            logic::implies(policy.deny_on_empty_mask, logic::not(empty_mask)),
            bus.and_mask(effective_mask),
        ),
    );
    mux::require(mask_ok, "FLAG_MASK_DENIED").map_err(str::to_string)?;
    let decided = decide_flag_row(
        policy,
        Tagged {
            value: input.facts,
            payload: input.context_id,
        },
    )?;
    Ok(FlagEvalOut {
        verdict: decided.value,
        context_id: decided.payload,
        mask_ok,
        empty_mask,
    })
}

pub fn decide_flag_priority<O: Copy, const N: usize>(
    policy: &FlagRowPolicy<'_, O, N>,
    facts: [bool; N],
) -> Result<O, &'static str> {
    lut::pla_ordered(
        policy.rules,
        |row| {
            let matches: Vec<bool> = row
                .when
                .iter()
                .zip(facts.iter())
                .map(|(expected, actual)| lut::cell_eq(*expected, *actual))
                .collect();
            logic::all(&matches)
        },
        |row| Ok(row.out),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use pipeline_runtime::operators::flag_lut::{ANY, IS, NOT};

    #[test]
    fn table_swap_mutates_flag_verdict() {
        const TABLE_A: &[FlagRow<u16, 8>] = &[
            FlagRow {
                when: [IS, NOT, ANY, ANY, ANY, ANY, ANY, ANY],
                out: 10,
            },
            FlagRow {
                when: [NOT, ANY, ANY, ANY, ANY, ANY, ANY, ANY],
                out: 20,
            },
        ];
        const TABLE_B: &[FlagRow<u16, 8>] = &[
            FlagRow {
                when: [IS, NOT, ANY, ANY, ANY, ANY, ANY, ANY],
                out: 99,
            },
            FlagRow {
                when: [NOT, ANY, ANY, ANY, ANY, ANY, ANY, ANY],
                out: 20,
            },
        ];
        let pol_a = FlagDecisionPolicy {
            rows: TABLE_A,
            required_mask: 0b0000_0001,
            enforce_mask: true,
            deny_on_empty_mask: true,
        };
        let pol_b = FlagDecisionPolicy {
            rows: TABLE_B,
            required_mask: 0b0000_0001,
            enforce_mask: true,
            deny_on_empty_mask: true,
        };
        let input = FlagEvalIn {
            facts: [true, false, false, false, false, false, false, false],
            context_id: 7,
            mask_override: 0,
        };
        let out_a = decide_flag_bus(&pol_a, input).unwrap();
        let out_b = decide_flag_bus(&pol_b, input).unwrap();
        assert_eq!(out_a.verdict, 10);
        assert_eq!(out_b.verdict, 99);
        assert_eq!(out_a.context_id, 7);
        assert_eq!(out_b.context_id, 7);

        let deny_pol = FlagDecisionPolicy {
            rows: TABLE_A,
            required_mask: 0b0000_0010,
            enforce_mask: true,
            deny_on_empty_mask: true,
        };
        assert_eq!(decide_flag_bus(&deny_pol, input).unwrap_err(), "FLAG_MASK_DENIED");
    }

    #[test]
    fn priority_and_tagged_flag_lookup() {
        const RULES: &[FlagRow<u8, 2>] = &[
            FlagRow { when: [IS, ANY], out: 1 },
            FlagRow { when: [IS, NOT], out: 2 },
        ];
        let pol = FlagRowPolicy { rules: RULES };
        assert_eq!(decide_flag_priority(&pol, [true, false]), Ok(1));

        let tagged_pol = FlagDecisionPolicy {
            rows: RULES,
            required_mask: 0,
            enforce_mask: false,
            deny_on_empty_mask: false,
        };
        let err = decide_tagged_flags(
            &tagged_pol,
            Tagged {
                value: [true, false],
                payload: 42u32,
            },
        )
        .unwrap_err();
        assert_eq!(err, "TABLE_RULE_AMBIGUOUS");
    }
}
