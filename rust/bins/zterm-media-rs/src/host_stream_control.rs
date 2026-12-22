use serde_json::{json, Value};

#[derive(Debug, Clone, Copy)]
struct StaticOptionRow {
    value: &'static str,
    label: &'static str,
    description: Option<&'static str>,
}

// @table:decisions object=HostStreamControl module=host_stream_control
const ATLAS_BANDWIDTH_STRATEGY_OPTIONS: &[StaticOptionRow] = &[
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

// @table:decisions object=HostStreamControl module=host_stream_control
const STAGE_FONT_TIER_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow { value: "small", label: "小", description: Some("标准原窗口尺寸") },
    StaticOptionRow { value: "medium", label: "中", description: Some("窗口尺寸 0.8x（字体更大）") },
    StaticOptionRow { value: "large", label: "大", description: Some("窗口尺寸 0.6x（字体最大）") },
];

// @table:decisions object=HostStreamControl module=host_stream_control
const QUALITY_PRESET_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow { value: "smooth", label: "流畅", description: None },
    StaticOptionRow { value: "balanced", label: "均衡", description: None },
    StaticOptionRow { value: "ultra", label: "超清", description: None },
    StaticOptionRow { value: "custom", label: "自定义", description: None },
];

// @table:decisions object=HostStreamControl module=host_stream_control
const BITRATE_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow { value: "0", label: "不限（自适应）", description: None },
    StaticOptionRow { value: "4000000", label: "4 Mbps", description: None },
    StaticOptionRow { value: "8000000", label: "8 Mbps", description: None },
    StaticOptionRow { value: "12000000", label: "12 Mbps", description: None },
    StaticOptionRow { value: "20000000", label: "20 Mbps", description: None },
    StaticOptionRow { value: "40000000", label: "40 Mbps", description: None },
];

// @table:decisions object=HostStreamControl module=host_stream_control
const RESOLUTION_MODE_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow { value: "native", label: "原分辨率", description: None },
    StaticOptionRow { value: "auto", label: "自适应", description: None },
];

// @table:decisions object=HostStreamControl module=host_stream_control
const GOP_OPTIONS: &[StaticOptionRow] = &[
    StaticOptionRow { value: "0", label: "跟随预设", description: None },
    StaticOptionRow { value: "6", label: "6 秒", description: None },
    StaticOptionRow { value: "8", label: "8 秒", description: None },
    StaticOptionRow { value: "10", label: "10 秒", description: None },
    StaticOptionRow { value: "12", label: "12 秒", description: None },
];

#[derive(Debug, Clone, Copy)]
struct OsStreamCapabilityRow {
    os: &'static str,
    hevc_supported: bool,
    fps_values: &'static [u32],
}

// @table:decisions object=HostStreamControl module=host_stream_control
const OS_STREAM_CAPABILITY_RULES: &[OsStreamCapabilityRow] = &[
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
struct VirtualDisplayPresetRow {
    label: &'static str,
    width: u32,
    height: u32,
}

// @table:decisions object=HostStreamControl module=host_stream_control
const VIRTUAL_DISPLAY_PRESET_ROWS: &[VirtualDisplayPresetRow] = &[
    VirtualDisplayPresetRow { label: "600×800（竖屏紧凑）", width: 600, height: 800 },
    VirtualDisplayPresetRow { label: "800×1000（竖屏标准）", width: 800, height: 1000 },
    VirtualDisplayPresetRow { label: "1080×1440（竖屏高清）", width: 1080, height: 1440 },
];

fn resolve_os_capability_row(os: &str) -> OsStreamCapabilityRow {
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

fn static_options_json(rows: &[StaticOptionRow]) -> Vec<Value> {
    rows.iter()
        .map(|row| {
            let mut obj = json!({
                "value": row.value,
                "label": row.label,
                "disabled": false,
            });
            if let Some(desc) = row.description {
                obj["description"] = json!(desc);
            }
            obj
        })
        .collect()
}

pub(crate) fn compute_canonical_digest(value: &Value) -> String {
    let encoded = serde_json::to_string(value).unwrap_or_default();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in encoded.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

pub(crate) struct HostStreamControlInput<'a> {
    pub os: &'a str,
    pub revision: u64,
    pub atlas_bandwidth_strategy: &'a str,
    pub stage_font_tier: &'a str,
    pub virtual_display_available: bool,
    pub active_groups: &'a [Value],
    pub active_stream_count: usize,
    pub active_quality_preset: &'a str,
    pub active_max_bitrate_bps: u64,
    pub active_max_fps: u32,
    pub active_resolution_mode: &'a str,
    pub active_codec: &'a str,
    pub active_gop_sec: u32,
    pub network_priority: Option<&'a str>,
    pub network_priority_updated_at_ms: u64,
    pub privacy_screen: bool,
    pub mute_local_audio: bool,
    pub privacy_curtain_active: bool,
    pub local_audio_muted: bool,
}

pub(crate) fn build_host_stream_control_json(input: &HostStreamControlInput<'_>) -> Value {
    let os_cap = resolve_os_capability_row(input.os);
    let mut capabilities = vec![
        "remote-window-stream".to_string(),
        "codec:h264".to_string(),
        "codec-negotiation:v1".to_string(),
        "host-stream-control:v1".to_string(),
    ];
    if os_cap.hevc_supported {
        capabilities.push("codec:hevc".to_string());
        capabilities.push("atlas:uniform-native".to_string());
    }
    if input.virtual_display_available {
        capabilities.push("virtual-display".to_string());
    }

    let fps_options: Vec<Value> = os_cap
        .fps_values
        .iter()
        .map(|fps| {
            json!({
                "value": fps.to_string(),
                "label": format!("{fps} fps"),
                "disabled": false,
            })
        })
        .collect();

    let mut codec_options = vec![
        json!({ "value": "preset", "label": "跟随预设", "disabled": false }),
        json!({ "value": "h264", "label": "H.264", "disabled": false }),
    ];
    if os_cap.hevc_supported {
        codec_options.push(json!({
            "value": "hevc",
            "label": "H.265 / HEVC",
            "disabled": false,
        }));
    }

    let group_controls = json!([
        {
            "key": "atlasBandwidthStrategy",
            "label": "组合带宽与分辨率策略",
            "scope": "group",
            "kind": "enum",
            "options": static_options_json(ATLAS_BANDWIDTH_STRATEGY_OPTIONS),
            "currentValue": input.atlas_bandwidth_strategy,
        },
        {
            "key": "stageFontTier",
            "label": "组合字号档位",
            "scope": "group",
            "kind": "enum",
            "options": static_options_json(STAGE_FONT_TIER_OPTIONS),
            "currentValue": input.stage_font_tier,
        },
    ]);

    let stream_controls = json!([
        {
            "key": "qualityPreset",
            "label": "画质预设",
            "scope": "stream",
            "kind": "enum",
            "options": static_options_json(QUALITY_PRESET_OPTIONS),
            "currentValue": input.active_quality_preset,
        },
        {
            "key": "maxBitrateBps",
            "label": "码率上限",
            "scope": "stream",
            "kind": "enum",
            "options": static_options_json(BITRATE_OPTIONS),
            "currentValue": input.active_max_bitrate_bps.to_string(),
        },
        {
            "key": "maxFrameRateFps",
            "label": "帧率上限",
            "scope": "stream",
            "kind": "enum",
            "options": fps_options,
            "currentValue": input.active_max_fps.to_string(),
        },
        {
            "key": "resolutionMode",
            "label": "分辨率锁定",
            "scope": "stream",
            "kind": "enum",
            "options": static_options_json(RESOLUTION_MODE_OPTIONS),
            "currentValue": input.active_resolution_mode,
        },
        {
            "key": "preferredCodec",
            "label": "编码器",
            "scope": "stream",
            "kind": "enum",
            "options": codec_options,
            "currentValue": input.active_codec,
        },
        {
            "key": "keyframeIntervalSec",
            "label": "GOP 间隔",
            "scope": "stream",
            "kind": "enum",
            "options": static_options_json(GOP_OPTIONS),
            "currentValue": input.active_gop_sec.to_string(),
        },
    ]);

    let virtual_display_presets: Vec<Value> = if input.virtual_display_available {
        VIRTUAL_DISPLAY_PRESET_ROWS
            .iter()
            .map(|row| json!({ "label": row.label, "width": row.width, "height": row.height }))
            .collect()
    } else {
        Vec::new()
    };

    let current_state = json!({
        "atlasBandwidthStrategy": input.atlas_bandwidth_strategy,
        "stageFontTier": input.stage_font_tier,
        "activeStreamCount": input.active_stream_count,
        "activeGroupCount": input.active_groups.len(),
        "qualityPreset": input.active_quality_preset,
        "maxBitrateBps": input.active_max_bitrate_bps,
        "maxFrameRateFps": input.active_max_fps,
        "resolutionMode": input.active_resolution_mode,
        "preferredCodec": input.active_codec,
        "keyframeIntervalSec": input.active_gop_sec,
        "networkPriority": input.network_priority,
        "networkPriorityUpdatedAtMs": input.network_priority_updated_at_ms,
        "privacyScreen": input.privacy_screen,
        "muteLocalAudio": input.mute_local_audio,
        "privacyCurtainActive": input.privacy_curtain_active,
        "localAudioMuted": input.local_audio_muted,
    });

    let digest_material = json!({
        "schemaVersion": 1,
        "capabilities": capabilities,
        "groupControls": group_controls,
        "streamControls": stream_controls,
        "virtualDisplayPresets": virtual_display_presets,
        "activeGroups": input.active_groups,
        "currentState": current_state,
    });
    let digest = compute_canonical_digest(&digest_material);

    json!({
        "schemaVersion": 1,
        "revision": input.revision,
        "digest": digest,
        "capabilities": capabilities,
        "groupControls": group_controls,
        "streamControls": stream_controls,
        "virtualDisplayPresets": virtual_display_presets,
        "activeGroups": input.active_groups,
        "currentState": current_state,
    })
}

pub(crate) async fn snapshot_host_stream_control(
    state: &crate::encoder_pool::AppState,
    active_groups: &[Value],
) -> Value {
    let (atlas_strategy, font_tier) = state
        .desktop_stage
        .lock()
        .ok()
        .map(|g| {
            let snap = g.snapshot_json();
            (
                snap["atlasBandwidthStrategy"]
                    .as_str()
                    .unwrap_or("primary-high-fps")
                    .to_string(),
                snap["activeTier"].as_str().unwrap_or("small").to_string(),
            )
        })
        .unwrap_or_else(|| ("primary-high-fps".to_string(), "small".to_string()));

    let (active_stream_count, active_max_fps, active_codec) = {
        let guard = state.active_streams.lock().await;
        let first = guard.values().next();
        (
            guard.len(),
            first.map(|s| s.demand.fps).unwrap_or(60),
            first
                .map(|s| match s.encoder_key.codec_id {
                    1 => "hevc",
                    _ => "h264",
                })
                .unwrap_or("preset"),
        )
    };

    let revision = state
        .stream_control_revision
        .load(std::sync::atomic::Ordering::Relaxed);
    let global_net = *state.global_network_priority.lock().await;
    let privacy = state.privacy_audio.snapshot();

    build_host_stream_control_json(&HostStreamControlInput {
        os: std::env::consts::OS,
        revision,
        atlas_bandwidth_strategy: &atlas_strategy,
        stage_font_tier: &font_tier,
        virtual_display_available: crate::virtual_display::is_available(),
        active_groups,
        active_stream_count,
        active_quality_preset: "balanced",
        active_max_bitrate_bps: 0,
        active_max_fps,
        active_resolution_mode: "native",
        active_codec,
        active_gop_sec: 0,
        network_priority: global_net.map(|g| g.primary_network.as_str()),
        network_priority_updated_at_ms: global_net.map(|g| g.updated_at_ms).unwrap_or(0),
        privacy_screen: privacy.privacy_screen,
        mute_local_audio: privacy.mute_local_audio,
        privacy_curtain_active: privacy.privacy_curtain_active,
        local_audio_muted: privacy.local_audio_muted,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_input<'a>(os: &'a str, strategy: &'a str, vdd: bool) -> HostStreamControlInput<'a> {
        HostStreamControlInput {
            os,
            revision: 1,
            atlas_bandwidth_strategy: strategy,
            stage_font_tier: "small",
            virtual_display_available: vdd,
            active_groups: &[],
            active_stream_count: 0,
            active_quality_preset: "balanced",
            active_max_bitrate_bps: 0,
            active_max_fps: 60,
            active_resolution_mode: "native",
            active_codec: "preset",
            active_gop_sec: 0,
            network_priority: None,
            network_priority_updated_at_ms: 0,
            privacy_screen: true,
            mute_local_audio: true,
            privacy_curtain_active: false,
            local_audio_muted: false,
        }
    }

    #[test]
    fn host_stream_control_conditions_codec_and_fps_on_os() {
        let mac = build_host_stream_control_json(&sample_input("macos", "primary-high-fps", true));
        let mac_caps: Vec<&str> = mac["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(mac_caps.contains(&"codec:hevc"));
        assert!(mac_caps.contains(&"host-stream-control:v1"));
        assert!(mac_caps.contains(&"virtual-display"));
        let mac_codecs: Vec<&str> = mac["streamControls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["key"] == "preferredCodec")
            .unwrap()["options"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|o| o["value"].as_str())
            .collect();
        assert_eq!(mac_codecs, vec!["preset", "h264", "hevc"]);
        assert!(!mac["virtualDisplayPresets"].as_array().unwrap().is_empty());

        let win = build_host_stream_control_json(&sample_input("windows", "primary-high-fps", false));
        let win_caps: Vec<&str> = win["capabilities"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        assert!(!win_caps.contains(&"codec:hevc"));
        assert!(!win_caps.contains(&"virtual-display"));
        let win_codecs: Vec<&str> = win["streamControls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["key"] == "preferredCodec")
            .unwrap()["options"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|o| o["value"].as_str())
            .collect();
        assert_eq!(win_codecs, vec!["preset", "h264"]);
        let win_fps: Vec<&str> = win["streamControls"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["key"] == "maxFrameRateFps")
            .unwrap()["options"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|o| o["value"].as_str())
            .collect();
        assert_eq!(win_fps, vec!["30", "60"]);
        assert!(win["virtualDisplayPresets"].as_array().unwrap().is_empty());
    }

    #[test]
    fn host_stream_control_digest_tracks_state_changes_deterministically() {
        let a = build_host_stream_control_json(&sample_input("macos", "primary-high-fps", true));
        let b = build_host_stream_control_json(&HostStreamControlInput {
            revision: 99,
            ..sample_input("macos", "primary-high-fps", true)
        });
        let c = build_host_stream_control_json(&sample_input("macos", "primary-quarter", true));
        assert_eq!(a["digest"], b["digest"]);
        assert_ne!(a["digest"], c["digest"]);
    }
}
