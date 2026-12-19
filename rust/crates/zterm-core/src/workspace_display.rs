//! Both the Android picker (Wasm) and the media service use this admission table.
use appsdk_table_engine::find_rule;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum SizePlan {
    Allow = 0,
    InvalidEdge = 1,
    TooLarge = 2,
}

pub const MIN_EDGE: u32 = 320;
pub const MAX_EDGE: u32 = 4096;
pub const MAX_PIXELS: u32 = 8_388_608;

type SizeRule = (bool, bool, SizePlan);
const SIZE_RULES: &[SizeRule] = &[
    (false, false, SizePlan::InvalidEdge),
    (false, true, SizePlan::InvalidEdge),
    (true, false, SizePlan::TooLarge),
    (true, true, SizePlan::Allow),
];

fn plan_size(rules: &[SizeRule], width: f64, height: f64) -> Result<SizePlan, &'static str> {
    let edges = [width, height].iter().all(|edge| {
        (MIN_EDGE as f64..=MAX_EDGE as f64).contains(edge) && edge % 2.0 == 0.0
    });
    let area = width * height <= MAX_PIXELS as f64;
    find_rule(rules, |row| (row.0, row.1) == (edges, area))?
        .map(|row| row.2)
        .ok_or("TABLE_NO_MATCH")
}

pub fn display_size(width: f64, height: f64) -> Result<SizePlan, &'static str> {
    plan_size(SIZE_RULES, width, height)
}

#[cfg(target_arch = "wasm32")]
#[no_mangle]
pub extern "C" fn workspace_display_size(width: f64, height: f64) -> u32 {
    match display_size(width, height) {
        Ok(plan) => plan as u32,
        Err(_) => 3,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changing_the_rule_changes_the_plan_and_duplicate_rules_block_execution() {
        let mut rows = SIZE_RULES.to_vec();
        assert_eq!(display_size(800., 1280.), Ok(SizePlan::Allow));
        rows[3].2 = SizePlan::TooLarge;
        assert_eq!(plan_size(&rows, 800., 1280.), Ok(SizePlan::TooLarge));
        rows.push((true, true, SizePlan::Allow));
        let mut writes = vec![];
        let result = plan_size(&rows, 800., 1280.).map(|plan| writes.push(plan));
        assert_eq!(result, Err("TABLE_RULE_AMBIGUOUS"));
        assert!(writes.is_empty());
    }

    #[test]
    fn allows_4k_and_portrait_phone_resolutions() {
        for (w, h) in [
            (3840., 2160.),
            (900., 1950.),
            (1080., 2340.),
            (1170., 2532.),
            (1440., 2560.),
        ] {
            assert_eq!(display_size(w, h), Ok(SizePlan::Allow), "{w}x{h}");
        }
    }
}
