// Only an exclusive subscriber can decide which region may lose detail.
// @table:decisions object=AtlasBudget module=zterm-capture-vt
const ROI: &[(bool, bool, bool)] = &[
    (false, false, false),
    (false, true, false),
    (true, false, false),
    (true, true, true),
];

pub(crate) struct AtlasBudget {
    primary: Option<u32>,
    exclusive: bool,
    constrained: bool,
    path_constrained: bool,
    applied: Option<(u32, bool)>,
}

impl AtlasBudget {
    pub fn new(bps: u32, fps: u32) -> Self {
        Self {
            primary: None,
            exclusive: false,
            constrained: Self::pressure(bps, bps, fps),
            path_constrained: false,
            applied: None,
        }
    }

    pub fn primary(&mut self, window: u32, exclusive: bool, path_constrained: bool) -> Option<(u32, bool)> {
        self.primary = Some(window);
        self.exclusive = exclusive;
        self.path_constrained = path_constrained;
        self.change()
    }

    fn pressure(effective: u32, ceiling: u32, fps: u32) -> bool {
        // A small smooth canvas can also use 2.5 Mbps at full cadence.
        // The client's below-5-Mbps network tier caps motion at 24 fps.
        (effective < 5_000_000 && fps <= 24)
            || u64::from(effective) * 4 <= u64::from(ceiling) * 3
    }

    pub fn rate(&mut self, effective: u32, ceiling: u32, fps: u32) -> Option<(u32, bool)> {
        self.constrained = Self::pressure(effective, ceiling, fps);
        self.change()
    }

    fn change(&mut self) -> Option<(u32, bool)> {
        let window = self.primary?;
        let row = appsdk_table_engine::find_rule(ROI, |r| {
            (r.0, r.1) == (self.exclusive, self.constrained || self.path_constrained)
        })
        .expect("unique atlas bandwidth rule")
        .expect("complete atlas bandwidth rules");
        let next = (window, row.2);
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
