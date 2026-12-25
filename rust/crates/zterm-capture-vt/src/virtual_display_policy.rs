//! Pure virtual display topology/plan/mode policy tables.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsDisplayTopologyAction {
    KeepCurrentPrimary4k,
    SwitchPhysicalTo4k,
    PromoteVddPrimary4k,
    KeepAsIs,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsDisplayTopologyRule {
    pub primary_is_4k: bool,
    pub primary_is_vdd: Option<bool>,
    pub primary_supports_4k: Option<bool>,
    pub vdd_available: Option<bool>,
    pub action: WindowsDisplayTopologyAction,
}

// (primary_is_4k, primary_is_vdd, primary_supports_4k, vdd_available) -> display topology action
// @table:decisions id=virtual_display.windows_display_topology_rules object=VirtualDisplay module=virtual_display
pub(crate) const WINDOWS_DISPLAY_TOPOLOGY_RULES: &[WindowsDisplayTopologyRule] = &[
    WindowsDisplayTopologyRule {
        primary_is_4k: true,
        primary_is_vdd: None,
        primary_supports_4k: None,
        vdd_available: None,
        action: WindowsDisplayTopologyAction::KeepCurrentPrimary4k,
    },
    WindowsDisplayTopologyRule {
        primary_is_4k: false,
        primary_is_vdd: Some(false),
        primary_supports_4k: Some(true),
        vdd_available: None,
        action: WindowsDisplayTopologyAction::SwitchPhysicalTo4k,
    },
    WindowsDisplayTopologyRule {
        primary_is_4k: false,
        primary_is_vdd: Some(false),
        primary_supports_4k: Some(false),
        vdd_available: Some(true),
        action: WindowsDisplayTopologyAction::PromoteVddPrimary4k,
    },
    WindowsDisplayTopologyRule {
        primary_is_4k: false,
        primary_is_vdd: Some(true),
        primary_supports_4k: None,
        vdd_available: Some(true),
        action: WindowsDisplayTopologyAction::PromoteVddPrimary4k,
    },
    WindowsDisplayTopologyRule {
        primary_is_4k: false,
        primary_is_vdd: Some(false),
        primary_supports_4k: Some(false),
        vdd_available: Some(false),
        action: WindowsDisplayTopologyAction::KeepAsIs,
    },
    WindowsDisplayTopologyRule {
        primary_is_4k: false,
        primary_is_vdd: Some(true),
        primary_supports_4k: None,
        vdd_available: Some(false),
        action: WindowsDisplayTopologyAction::KeepAsIs,
    },
];

pub fn decide_windows_display_topology(
    primary_is_4k: bool,
    primary_is_vdd: bool,
    primary_supports_4k: bool,
    vdd_available: bool,
) -> WindowsDisplayTopologyAction {
    use pipeline_runtime::ontology::CompositeChip;
    crate::capture_policy_chips::virtual_display_topology_chips()
        .run(
            &crate::capture_policy_chips::DEFAULT_VIRTUAL_DISPLAY_TOPOLOGY_COLD_POLICY,
            crate::capture_policy_chips::VirtualDisplayTopologyHotInput {
                primary_is_4k,
                primary_is_vdd,
                primary_supports_4k,
                vdd_available,
            },
        )
        .unwrap_or(WindowsDisplayTopologyAction::KeepAsIs)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WindowsSingleVddPlan {
    ReuseDirectly,
    ResizeOrAttachInPlace,
    RegisterModeAndResizeInPlace,
    CreateSingleVdd,
}

#[derive(Debug, Clone, Copy)]
pub struct WindowsSingleVddPlanRule {
    pub vdd_exists: bool,
    pub vdd_attached: Option<bool>,
    pub size_matches: Option<bool>,
    pub mode_supported: Option<bool>,
    pub plan: WindowsSingleVddPlan,
}

// Single virtual display invariant: reuse existing display when present,
// resize in place when resolution changes, and only ever maintain count=1.
// @table:decisions id=virtual_display.windows_single_vdd_plan_table object=VirtualDisplay module=virtual_display
pub(crate) const WINDOWS_SINGLE_VDD_PLAN_TABLE: &[WindowsSingleVddPlanRule] = &[
    WindowsSingleVddPlanRule {
        vdd_exists: true,
        vdd_attached: Some(true),
        size_matches: Some(true),
        mode_supported: None,
        plan: WindowsSingleVddPlan::ReuseDirectly,
    },
    WindowsSingleVddPlanRule {
        vdd_exists: true,
        vdd_attached: Some(true),
        size_matches: Some(false),
        mode_supported: Some(true),
        plan: WindowsSingleVddPlan::ResizeOrAttachInPlace,
    },
    WindowsSingleVddPlanRule {
        vdd_exists: true,
        vdd_attached: Some(false),
        size_matches: None,
        mode_supported: Some(true),
        plan: WindowsSingleVddPlan::ResizeOrAttachInPlace,
    },
    WindowsSingleVddPlanRule {
        vdd_exists: true,
        vdd_attached: None,
        size_matches: None,
        mode_supported: Some(false),
        plan: WindowsSingleVddPlan::RegisterModeAndResizeInPlace,
    },
    WindowsSingleVddPlanRule {
        vdd_exists: false,
        vdd_attached: None,
        size_matches: None,
        mode_supported: None,
        plan: WindowsSingleVddPlan::CreateSingleVdd,
    },
];

pub fn decide_windows_single_vdd_plan(
    vdd_exists: bool,
    vdd_attached: bool,
    size_matches: bool,
    mode_supported: bool,
) -> WindowsSingleVddPlan {
    WINDOWS_SINGLE_VDD_PLAN_TABLE
        .iter()
        .find(|row| {
            row.vdd_exists == vdd_exists
                && row.vdd_attached.is_none_or(|v| v == vdd_attached)
                && row.size_matches.is_none_or(|v| v == size_matches)
                && row.mode_supported.is_none_or(|v| v == mode_supported)
        })
        .map(|row| row.plan)
        .unwrap_or(WindowsSingleVddPlan::CreateSingleVdd)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsVddModeAttempt {
    pub use_display_frequency: bool,
    pub use_no_reset: bool,
    pub set_primary_if_needed: bool,
    pub orientation_dmdo: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WindowsVddModeAttemptRule {
    pub is_portrait: Option<bool>,
    pub attempt: WindowsVddModeAttempt,
}

// Declarative ordered attempt table for applying a Windows MttVDD display mode.
// Landscape tries native DMDO_DEFAULT first; portrait also tries DMDO_90 fallback.
// @table:decisions id=virtual_display.windows_vdd_mode_attempt_table object=VirtualDisplay module=virtual_display
pub(crate) const WINDOWS_VDD_MODE_ATTEMPT_TABLE: &[WindowsVddModeAttemptRule] = &[
    WindowsVddModeAttemptRule {
        is_portrait: None,
        attempt: WindowsVddModeAttempt {
            use_display_frequency: true,
            use_no_reset: true,
            set_primary_if_needed: true,
            orientation_dmdo: 0,
        },
    },
    WindowsVddModeAttemptRule {
        is_portrait: None,
        attempt: WindowsVddModeAttempt {
            use_display_frequency: false,
            use_no_reset: true,
            set_primary_if_needed: true,
            orientation_dmdo: 0,
        },
    },
    WindowsVddModeAttemptRule {
        is_portrait: None,
        attempt: WindowsVddModeAttempt {
            use_display_frequency: false,
            use_no_reset: false,
            set_primary_if_needed: false,
            orientation_dmdo: 0,
        },
    },
    WindowsVddModeAttemptRule {
        is_portrait: Some(true),
        attempt: WindowsVddModeAttempt {
            use_display_frequency: false,
            use_no_reset: true,
            set_primary_if_needed: false,
            orientation_dmdo: 1,
        },
    },
    WindowsVddModeAttemptRule {
        is_portrait: Some(true),
        attempt: WindowsVddModeAttempt {
            use_display_frequency: false,
            use_no_reset: false,
            set_primary_if_needed: false,
            orientation_dmdo: 1,
        },
    },
];

pub fn select_windows_vdd_mode_attempts(width_px: u32, height_px: u32) -> Vec<WindowsVddModeAttempt> {
    let is_portrait = width_px < height_px;
    WINDOWS_VDD_MODE_ATTEMPT_TABLE
        .iter()
        .filter(|row| row.is_portrait.is_none_or(|p| p == is_portrait))
        .map(|row| row.attempt)
        .collect()
}
