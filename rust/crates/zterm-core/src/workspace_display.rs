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
#[path = "workspace_display_tests_test.rs"]
mod tests;
