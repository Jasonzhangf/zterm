//! Pure host stream control option tables and OS capability lookup.

#[derive(Debug, Clone, Copy)]
pub(crate) struct StaticOptionRow {
    pub(crate) value: &'static str,
    pub(crate) label: &'static str,
    pub(crate) description: Option<&'static str>,
}

// @table:decisions id=host_stream_control.atlas_bandwidth_strategy_options object=HostStreamControl module=host_stream_control
pub(crate) const ATLAS_BANDWIDTH_STRATEGY_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow {
        value: "primary-high-fps",
        label: "同分辨率 · 非焦点降帧（默认）",
        description: Some("所有窗口保持原始分辨率，切换 0ms；弱网时仅降低非焦点窗口帧率"),
    },
    StaticOptionRow {
        value: "uniform-native",
        label: "同分辨率 · 同帧率",
        description: Some("所有窗口保持原始分辨率与相同帧率，适合高带宽局域网"),
    },
    StaticOptionRow {
        value: "primary-quarter",
        label: "主清从 1/4（省带宽）",
        description: Some("仅主窗口原分辨率，其余窗口采集端 1/4 缩放（仅移动端极端弱网建议）"),
    },
    StaticOptionRow {
        value: "primary-quarter-low-fps",
        label: "主清从 1/4 + 降帧",
        description: Some("主窗口原分辨率高帧率，其余窗口 1/4 分辨率且低帧率"),
    },
    StaticOptionRow {
        value: "dynamic-weak-net",
        label: "弱网动态降分辨率",
        description: Some("弱网时自动按阶梯降低分辨率与帧率维持流畅"),
    },
];

// @table:decisions id=host_stream_control.stage_font_tier_options object=HostStreamControl module=host_stream_control
pub(crate) const STAGE_FONT_TIER_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow { value: "small", label: "小", description: Some("标准原窗口尺寸") },
    StaticOptionRow { value: "medium", label: "中", description: Some("窗口尺寸 0.8x（字体更大）") },
    StaticOptionRow { value: "large", label: "大", description: Some("窗口尺寸 0.6x（字体最大）") },
];

// @table:decisions id=host_stream_control.quality_preset_options object=HostStreamControl module=host_stream_control
pub(crate) const QUALITY_PRESET_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow { value: "smooth", label: "流畅", description: None },
    StaticOptionRow { value: "balanced", label: "均衡", description: None },
    StaticOptionRow { value: "ultra", label: "超清", description: None },
    StaticOptionRow { value: "custom", label: "自定义", description: None },
];

// @table:decisions id=host_stream_control.bitrate_options object=HostStreamControl module=host_stream_control
pub(crate) const BITRATE_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow { value: "0", label: "不限（自适应）", description: None },
    StaticOptionRow { value: "4000000", label: "4 Mbps", description: None },
    StaticOptionRow { value: "8000000", label: "8 Mbps", description: None },
    StaticOptionRow { value: "12000000", label: "12 Mbps", description: None },
    StaticOptionRow { value: "20000000", label: "20 Mbps", description: None },
    StaticOptionRow { value: "40000000", label: "40 Mbps", description: None },
];

// @table:decisions id=host_stream_control.resolution_mode_options object=HostStreamControl module=host_stream_control
pub(crate) const RESOLUTION_MODE_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow { value: "native", label: "原分辨率", description: None },
    StaticOptionRow { value: "auto", label: "自适应", description: None },
];

// @table:decisions id=host_stream_control.gop_options object=HostStreamControl module=host_stream_control
pub(crate) const GOP_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow { value: "0", label: "跟随预设", description: None },
    StaticOptionRow { value: "6", label: "6 秒", description: None },
    StaticOptionRow { value: "8", label: "8 秒", description: None },
    StaticOptionRow { value: "10", label: "10 秒", description: None },
    StaticOptionRow { value: "12", label: "12 秒", description: None },
];

#[derive(Debug, Clone, Copy)]
pub(crate) struct OsStreamCapabilityRow {
    pub(crate) os: &'static str,
    pub(crate) hevc_supported: bool,
    pub(crate) fps_values: &'static [u32],
}

// @table:decisions id=host_stream_control.os_stream_capability_rules object=HostStreamControl module=host_stream_control
pub(crate) const OS_STREAM_CAPABILITY_RULES: &[OsStreamCapabilityRow] = &[
    OsStreamCapabilityRow {
        os: "macos",
        hevc_supported: true,
        fps_values: &[30, 60, 90, 120],
    },
    OsStreamCapabilityRow {
        os: "windows",
        hevc_supported: false,
        fps_values: &[30, 60],
    },
    OsStreamCapabilityRow {
        os: "linux",
        hevc_supported: false,
        fps_values: &[30, 60],
    },
];

#[derive(Debug, Clone, Copy)]
pub(crate) struct VirtualDisplayPresetRow {
    pub(crate) label: &'static str,
    pub(crate) width: u32,
    pub(crate) height: u32,
}

// @table:decisions id=host_stream_control.virtual_display_preset_rows object=HostStreamControl module=host_stream_control
pub(crate) const VIRTUAL_DISPLAY_PRESET_ROWS: &[VirtualDisplayPresetRow] = &[
    VirtualDisplayPresetRow { label: "600×800（竖屏紧凑）", width: 600, height: 800 },
    VirtualDisplayPresetRow { label: "800×1000（竖屏标准）", width: 800, height: 1000 },
    VirtualDisplayPresetRow { label: "1080×1440（竖屏高清）", width: 1080, height: 1440 },
];

pub(crate) fn resolve_os_capability_row(os: &str) -> OsStreamCapabilityRow {
    OS_STREAM_CAPABILITY_RULES
        .iter()
        .copied()
        .find(|row| row.os == os)
        .unwrap_or(OsStreamCapabilityRow {
            os: "other",
            hevc_supported: false,
            fps_values: &[30, 60],
        })
}
