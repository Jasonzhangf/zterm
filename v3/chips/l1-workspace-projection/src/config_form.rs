// @chip:circuit-pure
//! Pure declarative config-form numeric clamping and visible section index filtering.
//! Zero I/O, zero platform names, zero handwritten branches outside `#[cfg(test)]`.

use crate::workspace_split::eval_ws_flag_decode;
use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, mux,
};

pub const L1_CONFIG_FORM_CHIP_ID: &str = "l1.workspace_projection.config_form";

// @table:decisions id=l1_workspace_projection.config_form_section_visibility hit=unique
// Wire order: [group_selected, row_matches_group, has_guard, guard_passed]
pub const DEFAULT_SECTION_VISIBILITY_ROWS: &[FlagRow<u16, 4>] = &[
    FlagRow {
        when: [NOT, ANY, ANY, ANY],
        out: 0,
    },
    FlagRow {
        when: [IS, NOT, ANY, ANY],
        out: 0,
    },
    FlagRow {
        when: [IS, IS, NOT, ANY],
        out: 1,
    },
    FlagRow {
        when: [IS, IS, IS, IS],
        out: 1,
    },
    FlagRow {
        when: [IS, IS, IS, NOT],
        out: 0,
    },
];

pub const SECTION_VISIBILITY_LABELS: &[(u16, bool)] = &[(0, false), (1, true)];

#[derive(Debug, Clone, Copy)]
pub struct ConfigFormPolicy<'a> {
    pub visibility_rows: &'a [FlagRow<u16, 4>],
    pub allow_all_category: bool,
    pub enforce_max_bound: bool,
}

pub const DEFAULT_CONFIG_FORM_POLICY: ConfigFormPolicy<'static> = ConfigFormPolicy {
    visibility_rows: DEFAULT_SECTION_VISIBILITY_ROWS,
    allow_all_category: true,
    enforce_max_bound: true,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FormSectionGateIn<'a> {
    pub category: &'a str,
    pub has_guard: bool,
    pub guard_passed: bool,
}

const _: () = assert!(core::mem::size_of::<FormSectionGateIn<'_>>() <= 128);

fn parse_leading_decimal_int(raw: &str) -> Option<i64> {
    let trimmed = raw.trim_start();
    let (neg, rest) = trimmed
        .strip_prefix('-')
        .map(|s| (true, s))
        .or_else(|| trimmed.strip_prefix('+').map(|s| (false, s)))
        .unwrap_or((false, trimmed));
    let digit_end = rest
        .bytes()
        .take_while(|b| b.is_ascii_digit())
        .count();
    let digits = &rest[..digit_end];
    let parsed = digits.parse::<i64>().ok();
    parsed.map(|val| mux::mux2(neg, val.saturating_neg(), val))
}

pub fn clamp_config_form_number(
    policy: &ConfigFormPolicy<'_>,
    raw_input: &str,
    fallback: i64,
    min: i64,
    max: Option<i64>,
) -> i64 {
    let base = parse_leading_decimal_int(raw_input).unwrap_or(fallback);
    let floored = base.max(min);
    let clamped_opt = mux::mux2(policy.enforce_max_bound, max, None);
    clamped_opt.map(|m| floored.min(m)).unwrap_or(floored)
}

pub fn filter_visible_section_indices(
    policy: &ConfigFormPolicy<'_>,
    active_category: &str,
    group_category: &str,
    sections: &[FormSectionGateIn<'_>],
) -> Result<Vec<usize>, &'static str> {
    let active_is_all = logic::and(policy.allow_all_category, cmp::eq(active_category, "all"));
    let group_selected = logic::or(active_is_all, cmp::eq(active_category, group_category));
    sections
        .iter()
        .enumerate()
        .try_fold(Vec::new(), |mut acc, (idx, section)| {
            let row_matches_group = cmp::eq(section.category, group_category);
            let visible = eval_ws_flag_decode(
                policy.visibility_rows,
                [
                    group_selected,
                    row_matches_group,
                    section.has_guard,
                    section.guard_passed,
                ],
                SECTION_VISIBILITY_LABELS,
                false,
            )?;
            visible.then(|| acc.push(idx));
            Ok(acc)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clamp_config_form_number_matches_parse_int_and_bounds() {
        let pol = &DEFAULT_CONFIG_FORM_POLICY;
        assert_eq!(clamp_config_form_number(pol, "50", 1000, 200, Some(3000)), 200);
        assert_eq!(clamp_config_form_number(pol, "9999", 1000, 200, Some(3000)), 3000);
        assert_eq!(clamp_config_form_number(pol, "abc", 1200, 200, Some(3000)), 1200);
        assert_eq!(clamp_config_form_number(pol, "  450px", 1000, 200, Some(3000)), 450);
        assert_eq!(clamp_config_form_number(pol, "-5", 100, -10, Some(10)), -5);
        assert_eq!(clamp_config_form_number(pol, "9999", 1000, 200, None), 9999);

        // Table-swap: disable max clamping
        let unbounded = ConfigFormPolicy {
            enforce_max_bound: false,
            ..*pol
        };
        assert_eq!(clamp_config_form_number(&unbounded, "9999", 1000, 200, Some(3000)), 9999);
    }

    #[test]
    fn visible_section_indices_filter_and_table_swap() {
        let sections = [
            FormSectionGateIn {
                category: "terminal",
                has_guard: false,
                guard_passed: false,
            },
            FormSectionGateIn {
                category: "input",
                has_guard: true,
                guard_passed: true,
            },
            FormSectionGateIn {
                category: "input",
                has_guard: true,
                guard_passed: false,
            },
        ];
        let pol = &DEFAULT_CONFIG_FORM_POLICY;
        assert_eq!(filter_visible_section_indices(pol, "all", "terminal", &sections), Ok(vec![0]));
        assert_eq!(filter_visible_section_indices(pol, "terminal", "input", &sections), Ok(vec![]));
        assert_eq!(filter_visible_section_indices(pol, "all", "input", &sections), Ok(vec![1]));
        assert_eq!(filter_visible_section_indices(pol, "input", "input", &sections), Ok(vec![1]));

        // Table-swap: disallow "all" wildcard category
        let strict_cat = ConfigFormPolicy {
            allow_all_category: false,
            ..*pol
        };
        assert_eq!(filter_visible_section_indices(&strict_cat, "all", "terminal", &sections), Ok(vec![]));
        assert_eq!(filter_visible_section_indices(&strict_cat, "terminal", "terminal", &sections), Ok(vec![0]));

        // Table-swap: override guard gating to show guarded sections regardless
        const IGNORE_GUARDS: &[FlagRow<u16, 4>] = &[
            FlagRow { when: [NOT, ANY, ANY, ANY], out: 0 },
            FlagRow { when: [IS, NOT, ANY, ANY], out: 0 },
            FlagRow { when: [IS, IS, ANY, ANY], out: 1 },
        ];
        let ignore_guards = ConfigFormPolicy {
            visibility_rows: IGNORE_GUARDS,
            ..*pol
        };
        assert_eq!(filter_visible_section_indices(&ignore_guards, "all", "input", &sections), Ok(vec![1, 2]));
    }
}
