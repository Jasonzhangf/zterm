use crate::capture_policy_chips::{
    atlas_budget_roi_chips, AtlasBudgetHotInput, DEFAULT_ATLAS_BUDGET_COLD_POLICY,
};
use pipeline_runtime::ontology::CompositeChip;

pub(crate) struct AtlasBudget {
    primary: Option<u32>,
    exclusive: bool,
    effective_bps: u32,
    ceiling_bps: u32,
    fps: u32,
    path_constrained: bool,
    force_roi_secondary_fps: bool,
    strategy_code: u8,
    secondary_fps_divisor: u32,
    allow_dynamic_scale: bool,
    applied: Option<(u32, bool)>,
}

impl AtlasBudget {
    pub fn new(bps: u32, fps: u32) -> Self {
        Self {
            primary: None,
            exclusive: false,
            effective_bps: bps,
            ceiling_bps: bps,
            fps,
            path_constrained: false,
            force_roi_secondary_fps: false,
            strategy_code: 0,
            secondary_fps_divisor: 1,
            allow_dynamic_scale: false,
            applied: None,
        }
    }

    pub fn set_strategy(
        &mut self,
        strategy_code: u8,
        secondary_fps_divisor: u32,
        allow_dynamic_scale: bool,
    ) -> Option<(u32, bool)> {
        self.strategy_code = strategy_code;
        self.secondary_fps_divisor = secondary_fps_divisor.max(1);
        self.allow_dynamic_scale = allow_dynamic_scale;
        self.force_roi_secondary_fps = secondary_fps_divisor > 1;
        self.change()
    }

    pub fn primary(&mut self, window: u32, exclusive: bool, path_constrained: bool) -> Option<(u32, bool)> {
        self.primary = Some(window);
        self.exclusive = exclusive;
        self.path_constrained = path_constrained;
        self.change()
    }

    pub fn rate(&mut self, effective: u32, ceiling: u32, fps: u32) -> Option<(u32, bool)> {
        self.effective_bps = effective;
        self.ceiling_bps = ceiling;
        self.fps = fps;
        self.change()
    }

    fn change(&mut self) -> Option<(u32, bool)> {
        let window = self.primary?;
        let decision = atlas_budget_roi_chips()
            .run(
                &DEFAULT_ATLAS_BUDGET_COLD_POLICY,
                AtlasBudgetHotInput {
                    window,
                    exclusive: self.exclusive,
                    effective_bps: self.effective_bps,
                    ceiling_bps: self.ceiling_bps,
                    fps: self.fps,
                    path_constrained: self.path_constrained,
                    force_roi_secondary_fps: self.force_roi_secondary_fps,
                },
            )
            .expect("complete unique atlas bandwidth rules");
        let next = (decision.window, decision.roi_enabled);
        (self.applied.replace(next) != Some(next)).then_some(next)
    }

    pub fn invalidate(&mut self) {
        self.applied = None;
    }
}

#[test]
fn small_lan_frames_do_not_imply_congestion() {
    let mut budget = AtlasBudget::new(2_500_000, 30);
    assert_eq!(budget.primary(21, true, false), Some((21, false)));
    assert_eq!(budget.rate(2_500_000, 2_500_000, 15), Some((21, true)));
    assert_eq!(budget.rate(2_500_000, 2_500_000, 30), Some((21, false)));
    assert_eq!(budget.rate(3_000_000, 3_000_000, 24), Some((21, true)));
    assert_eq!(budget.rate(6_000_000, 6_000_000, 24), Some((21, false)));
}

#[test]
fn roi_tracks_effective_budget_and_focus_without_restarting() {
    let mut budget = AtlasBudget::new(16_000_000, 30);
    assert_eq!(budget.primary(21, true, false), Some((21, false)));
    assert_eq!(budget.rate(8_000_000, 16_000_000, 30), Some((21, true)));
    assert_eq!(budget.primary(22, true, false), Some((22, true)));
    assert_eq!(budget.rate(7_000_000, 16_000_000, 30), None);
    assert_eq!(budget.primary(22, false, false), Some((22, false)));
    assert_eq!(budget.rate(2_500_000, 2_500_000, 15), None);
    assert_eq!(budget.primary(22, true, false), Some((22, true)));
    assert_eq!(budget.rate(14_000_000, 14_000_000, 30), Some((22, false)));
}

#[test]
fn roi_engages_on_constrained_path_only_when_exclusive() {
    let mut budget = AtlasBudget::new(16_000_000, 30);
    assert_eq!(budget.primary(21, true, false), Some((21, false)));
    assert_eq!(budget.primary(21, true, true), Some((21, true)));
    assert_eq!(budget.primary(21, false, true), Some((21, false)));
}

#[test]
fn strategy_forces_secondary_fps_throttle_when_divisor_gt_one() {
    let mut budget = AtlasBudget::new(16_000_000, 30);
    assert_eq!(budget.primary(21, true, false), Some((21, false)));
    assert_eq!(budget.set_strategy(2, 3, false), Some((21, true)));
    assert_eq!(budget.set_strategy(0, 1, false), Some((21, false)));
    assert_eq!(budget.set_strategy(3, 4, true), Some((21, true)));
}
