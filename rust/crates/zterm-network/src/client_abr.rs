// @chip:circuit-pure
// Typed circuits in this file expand to `compile_chips(typed)` + `StaticChain::bind_chips` via `zterm_chips_typed!`.
//! Client-side zero-IO, zero-branch ABR, smooth resolution scaling, codec negotiation,
//! adaptive ceiling policy, loss attribution, auto-route switch recommendation, and
//! honest link telemetry circuits.
//!
//! Single authoritative source shared by native Rust and the synchronous `wasm32`
//! binding consumed by `@zterm/shared` across Mac, Android, HarmonyOS, Windows, and Web.

use zterm_chip_wrapper::zterm_chips_typed;
use appsdk_chip_compiler::compile_chips;
use pipeline_runtime::ontology::{Chip, CompositeChip, Effect, StaticChain};
use pipeline_runtime::operators::{cmp, logic, lut, mux};
use serde::{Deserialize, Serialize};

pub const ABR_FPS_LADDER: &[u32] = &[10, 15, 18, 24, 30, 45, 60, 75, 90, 120, 144];
pub const ABR_GOP_LADDER: &[u32] = &[6, 10, 15, 20];
pub const SLOW_START_BITRATE_CAP_BPS: f64 = 3_000_000.0;
pub const RTT_SPIKE_DELTA_MS: f64 = 120.0;
pub const RTT_SPIKE_MIN_MS: f64 = 180.0;
pub const RTT_HEALTHY_DELTA_MS: f64 = 80.0;
pub const RECOVERY_CONFIRM_TICKS: u32 = 8;
pub const GOP_STEP_6S_TICKS: u32 = 20;
pub const GOP_STEP_8S_TICKS: u32 = 45;
pub const SMOOTH_RESOLUTION_GRADIENT_STEPS: &[f64] = &[1.0, 0.9, 0.8, 0.7, 0.6, 0.5];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AbrPreference {
    Smooth,
    Balanced,
    Quality,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ResolutionMode {
    Native,
    #[serde(rename = "2160p")]
    P2160,
    #[serde(rename = "1080p")]
    P1080,
    #[serde(rename = "720p")]
    P720,
    Half,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ResolutionPreset {
    Balanced,
    Sharp,
    Smooth,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Dimensions {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolutionModeRule {
    pub mode: ResolutionMode,
    pub short_edge: u32,
    pub half: bool,
}

// @table:decisions id=zterm_network.client_resolution_mode_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_RESOLUTION_MODE_RULES: &[ResolutionModeRule] = &[
    ResolutionModeRule { mode: ResolutionMode::Native, short_edge: 0, half: false },
    ResolutionModeRule { mode: ResolutionMode::Half, short_edge: 0, half: true },
    ResolutionModeRule { mode: ResolutionMode::P2160, short_edge: 2160, half: false },
    ResolutionModeRule { mode: ResolutionMode::P1080, short_edge: 1080, half: false },
    ResolutionModeRule { mode: ResolutionMode::P720, short_edge: 720, half: false },
];

fn align_even(v: f64) -> u32 {
    let f = (v / 2.0).floor() * 2.0;
    (f as i64).max(2) as u32
}

pub fn resolve_resolution_dimensions(source: Dimensions, mode: ResolutionMode) -> Result<Dimensions, String> {
    let native_w = source.width.max(2) as f64;
    let native_h = source.height.max(2) as f64;
    let row = lut::pla_unique(
        CLIENT_RESOLUTION_MODE_RULES,
        |r| cmp::eq(r.mode, mode),
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;
    let short_edge = native_w.min(native_h);
    let target_edge = row.short_edge as f64;
    let should_scale_edge = logic::and(cmp::gt(row.short_edge, 0), cmp::gt(short_edge, target_edge));
    let scale = mux::mux2(should_scale_edge, target_edge / short_edge.max(1.0), 1.0);
    let w = mux::mux2(
        row.half,
        align_even((native_w / 2.0).round()),
        align_even((native_w * scale).floor()),
    );
    let h = mux::mux2(
        row.half,
        align_even((native_h / 2.0).round()),
        align_even((native_h * scale).floor()),
    );
    Ok(Dimensions { width: w, height: h })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamResolutionPriorityRule {
    pub resolution_locked: bool,
    pub quality_preset: Option<ResolutionPreset>,
    pub smooth_cap_1080p: bool,
}

// @table:decisions id=zterm_network.client_stream_resolution_priority_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_STREAM_RESOLUTION_PRIORITY_RULES: &[StreamResolutionPriorityRule] = &[
    StreamResolutionPriorityRule {
        resolution_locked: true,
        quality_preset: None,
        smooth_cap_1080p: false,
    },
    StreamResolutionPriorityRule {
        resolution_locked: false,
        quality_preset: Some(ResolutionPreset::Smooth),
        smooth_cap_1080p: true,
    },
    StreamResolutionPriorityRule {
        resolution_locked: false,
        quality_preset: Some(ResolutionPreset::Sharp),
        smooth_cap_1080p: false,
    },
    StreamResolutionPriorityRule {
        resolution_locked: false,
        quality_preset: Some(ResolutionPreset::Balanced),
        smooth_cap_1080p: false,
    },
];

pub fn resolve_stream_resolution(
    source_size: Dimensions,
    quality_preset: ResolutionPreset,
    resolution_mode: ResolutionMode,
) -> Result<Dimensions, String> {
    let locked = cmp::ne(resolution_mode, ResolutionMode::Native);
    let row = lut::pla_unique(
        CLIENT_STREAM_RESOLUTION_PRIORITY_RULES,
        |r| {
            logic::and(
                cmp::eq(r.resolution_locked, locked),
                r.quality_preset.is_none_or(|p| cmp::eq(p, quality_preset)),
            )
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;
    let w = source_size.width.max(2) as f64;
    let h = source_size.height.max(2) as f64;
    let over_1080 = logic::or(cmp::gt(w, 1920.0), cmp::gt(h, 1080.0));
    let down = (1920.0 / w).min(1080.0 / h);
    let smooth_dims = mux::mux2(
        over_1080,
        Dimensions {
            width: align_even((w * down).round()).max(320),
            height: align_even((h * down).round()).max(240),
        },
        Dimensions {
            width: align_even(w),
            height: align_even(h),
        },
    );
    let fallback_mode = mux::mux2(locked, resolution_mode, ResolutionMode::Native);
    let base_dims = resolve_resolution_dimensions(source_size, fallback_mode)?;
    Ok(mux::mux2(row.smooth_cap_1080p, smooth_dims, base_dims))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ProfileApplyAction {
    RestartStream,
    UpdateQualityInPlace,
}

// @table:decisions id=zterm_network.client_profile_apply_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_PROFILE_APPLY_RULES: &[(bool, ProfileApplyAction)] = &[
    (true, ProfileApplyAction::RestartStream),
    (false, ProfileApplyAction::UpdateQualityInPlace),
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileShape {
    #[serde(default)]
    pub preferred_codec: Option<String>,
    pub max_capture_width: u32,
    pub max_capture_height: u32,
    #[serde(default)]
    pub preference: Option<String>,
}

pub fn decide_profile_apply_action(prev: &ProfileShape, next: &ProfileShape) -> Result<ProfileApplyAction, String> {
    let changed = logic::or4(
        cmp::ne(&prev.preferred_codec, &next.preferred_codec),
        cmp::ne(prev.max_capture_width, next.max_capture_width),
        cmp::ne(prev.max_capture_height, next.max_capture_height),
        cmp::ne(&prev.preference, &next.preference),
    );
    lut::pla_unique(
        CLIENT_PROFILE_APPLY_RULES,
        |r| cmp::eq(r.0, changed),
        |r| Ok(r.1),
    )
    .map_err(str::to_string)
}

// ---------------------------------------------------------------------------
// 2. Smooth Bitrate Resolution Scale Circuit
// ---------------------------------------------------------------------------

pub fn step_down_smooth_resolution_gradient(current_scale: f64) -> f64 {
    let safe = mux::mux2(current_scale.is_finite(), current_scale, 1.0);
    SMOOTH_RESOLUTION_GRADIENT_STEPS
        .iter()
        .copied()
        .find(|&step| cmp::lt(step, safe - 1e-6))
        .unwrap_or(0.5)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmoothBitrateScaleRow {
    pub is_smooth_preference: bool,
    #[serde(default)]
    pub at_final_stage: Option<bool>,
    pub min_bitrate_bps: f64,
    #[serde(default)]
    pub max_bitrate_bps_exclusive: Option<f64>,
    pub scale: f64,
    pub downscale_clamp: bool,
    #[serde(default)]
    pub step_down_one_rung: Option<bool>,
}

// @table:decisions id=zterm_network.client_smooth_bitrate_scale_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_SMOOTH_BITRATE_SCALE_RULES: &[SmoothBitrateScaleRow] = &[
    SmoothBitrateScaleRow {
        is_smooth_preference: false,
        at_final_stage: None,
        min_bitrate_bps: 0.0,
        max_bitrate_bps_exclusive: None,
        scale: 1.0,
        downscale_clamp: false,
        step_down_one_rung: Some(false),
    },
    SmoothBitrateScaleRow {
        is_smooth_preference: true,
        at_final_stage: Some(false),
        min_bitrate_bps: 0.0,
        max_bitrate_bps_exclusive: None,
        scale: 1.0,
        downscale_clamp: false,
        step_down_one_rung: Some(false),
    },
    SmoothBitrateScaleRow {
        is_smooth_preference: true,
        at_final_stage: Some(true),
        min_bitrate_bps: 1_500_000.0,
        max_bitrate_bps_exclusive: None,
        scale: 1.0,
        downscale_clamp: false,
        step_down_one_rung: Some(false),
    },
    SmoothBitrateScaleRow {
        is_smooth_preference: true,
        at_final_stage: Some(true),
        min_bitrate_bps: 0.0,
        max_bitrate_bps_exclusive: Some(1_500_000.0),
        scale: 0.9,
        downscale_clamp: true,
        step_down_one_rung: Some(true),
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmoothBitrateScaleInput {
    pub preference: AbrPreference,
    pub bitrate_bps: f64,
    #[serde(default)]
    pub at_final_stage: Option<bool>,
    #[serde(default)]
    pub current_scale: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmoothBitrateScaleOutput {
    pub scale: f64,
    pub downscale_clamp: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct SmoothBitrateScaleCold<'a> {
    pub rules: &'a [SmoothBitrateScaleRow],
}

#[derive(Debug, Clone, Copy)]
struct SmoothBitrateFacts {
    is_smooth: bool,
    at_final: bool,
    safe_bitrate: f64,
    safe_scale: f64,
}

fn chip_classify_smooth_scale(
    cold: &SmoothBitrateScaleCold<'_>,
    input: SmoothBitrateScaleInput,
) -> Result<SmoothBitrateFacts, String> {
    mux::require(logic::not(cold.rules.is_empty()), "ABR_SMOOTH_SCALE_EMPTY_COLD_TABLE")
        .map_err(str::to_string)?;
    Ok(SmoothBitrateFacts {
        is_smooth: cmp::eq(input.preference, AbrPreference::Smooth),
        at_final: cmp::eq(input.at_final_stage, Some(true)),
        safe_bitrate: mux::mux2(input.bitrate_bps.is_finite(), input.bitrate_bps.max(0.0), 0.0),
        safe_scale: input
            .current_scale
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(0.5, 1.0))
            .unwrap_or(1.0),
    })
}

fn chip_decide_smooth_scale(
    cold: &SmoothBitrateScaleCold<'_>,
    facts: SmoothBitrateFacts,
) -> Result<SmoothBitrateScaleOutput, String> {
    let row = lut::pla_unique(
        cold.rules,
        |r| {
            logic::and4(
                cmp::eq(r.is_smooth_preference, facts.is_smooth),
                r.at_final_stage.is_none_or(|e| cmp::eq(e, facts.at_final)),
                cmp::ge(facts.safe_bitrate, r.min_bitrate_bps),
                r.max_bitrate_bps_exclusive
                    .is_none_or(|max_b| cmp::lt(facts.safe_bitrate, max_b)),
            )
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;
    let scale = mux::mux2(
        cmp::eq(row.step_down_one_rung, Some(true)),
        step_down_smooth_resolution_gradient(facts.safe_scale),
        row.scale,
    );
    Ok(SmoothBitrateScaleOutput {
        scale,
        downscale_clamp: row.downscale_clamp,
    })
}

zterm_chips_typed!(
    pub smooth_bitrate_scale_chips<'a>,
    CompositeChip<SmoothBitrateScaleCold<'a>, SmoothBitrateScaleInput, SmoothBitrateScaleOutput>,
    StaticChain::bind_chips(
        "net.client_abr.smooth_scale",
        "abr_smooth_bitrate_facts",
        "abr_smooth_bitrate_scale",
        [
            Chip::new(
                "classify_abr_smooth_bitrate_facts",
                "abr_smooth_bitrate_facts",
                "classified_abr_smooth_bitrate_facts",
                Effect::Pure,
                chip_classify_smooth_scale,
            ),
            Chip::new(
                "decide_abr_smooth_bitrate_scale",
                "classified_abr_smooth_bitrate_facts",
                "abr_smooth_bitrate_scale",
                Effect::Pure,
                chip_decide_smooth_scale,
            ),
        ],
    )
);

pub fn eval_smooth_bitrate_scale(
    input: SmoothBitrateScaleInput,
    custom_rules: Option<&[SmoothBitrateScaleRow]>,
) -> Result<SmoothBitrateScaleOutput, String> {
    let cold = SmoothBitrateScaleCold {
        rules: custom_rules.unwrap_or(CLIENT_SMOOTH_BITRATE_SCALE_RULES),
    };
    smooth_bitrate_scale_chips().run(&cold, input)
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BitrateToResolutionOutput {
    pub width: u32,
    pub height: u32,
    pub scale: f64,
}

pub fn apply_bitrate_to_resolution(
    base_width: f64,
    base_height: f64,
    bitrate_bps: f64,
    preference: AbrPreference,
    at_final_stage: Option<bool>,
    current_scale: Option<f64>,
) -> Result<BitrateToResolutionOutput, String> {
    let safe_w = (base_width.round() as i64).max(320) as u32;
    let safe_h = (base_height.round() as i64).max(240) as u32;
    let res = eval_smooth_bitrate_scale(
        SmoothBitrateScaleInput {
            preference,
            bitrate_bps,
            at_final_stage,
            current_scale,
        },
        None,
    )?;
    let clamped_w = ((safe_w as f64 * res.scale).round() as u32).max(safe_w.min(1280)) & !1;
    let clamped_h = ((safe_h as f64 * res.scale).round() as u32).max(safe_h.min(720)) & !1;
    Ok(BitrateToResolutionOutput {
        width: mux::mux2(res.downscale_clamp, clamped_w, safe_w & !1),
        height: mux::mux2(res.downscale_clamp, clamped_h, safe_h & !1),
        scale: res.scale,
    })
}

// ---------------------------------------------------------------------------
// 3. Baseline RTT & Slow-Start Operators
// ---------------------------------------------------------------------------

fn positive_finite(val: Option<f64>) -> Option<f64> {
    val.filter(|v| logic::and(v.is_finite(), cmp::gt(*v, 0.0)))
}

pub fn update_baseline_rtt_ms(prev: Option<f64>, sample: Option<f64>) -> Option<f64> {
    let p = positive_finite(prev);
    let s = positive_finite(sample);
    s.map(|sv| p.map(|pv| pv.min(sv)).unwrap_or(sv)).or(p)
}

fn valid_rtt_pair(rtt: Option<f64>, baseline: Option<f64>) -> Option<(f64, f64)> {
    rtt.filter(|v| v.is_finite()).zip(positive_finite(baseline))
}

pub fn is_baseline_relative_rtt_spike(rtt: Option<f64>, baseline: Option<f64>) -> bool {
    valid_rtt_pair(rtt, baseline).is_some_and(|(r, b)| {
        logic::and(cmp::ge(r - b, RTT_SPIKE_DELTA_MS), cmp::ge(r, RTT_SPIKE_MIN_MS))
    })
}

pub fn is_baseline_relative_rtt_healthy(rtt: Option<f64>, baseline: Option<f64>) -> bool {
    valid_rtt_pair(rtt, baseline).is_none_or(|(r, b)| cmp::lt(r - b, RTT_HEALTHY_DELTA_MS))
}

pub fn resolve_slow_start_bitrate_bps(
    target_bitrate_bps: f64,
    user_locked_bitrate: bool,
    bypass_slow_start: bool,
) -> f64 {
    let valid = logic::and(target_bitrate_bps.is_finite(), cmp::gt(target_bitrate_bps, 0.0));
    let bypass = logic::or(user_locked_bitrate, bypass_slow_start);
    mux::mux2(
        logic::and(valid, logic::not(bypass)),
        target_bitrate_bps.min(SLOW_START_BITRATE_CAP_BPS),
        target_bitrate_bps,
    )
}

// ---------------------------------------------------------------------------
// 4. Client-Initiated Codec Negotiation Circuit
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ClientCodecRequestKind {
    ExplicitHevc,
    ExplicitH264,
    ExplicitOther,
    Auto,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ClientNegotiatedCodec {
    Hevc,
    H264,
    Vp9,
    Vp8,
    Av1,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientCodecNegotiationRow {
    pub request_kind: ClientCodecRequestKind,
    #[serde(default)]
    pub runtime_supports_hevc: Option<bool>,
    #[serde(default)]
    pub host_supports_hevc: Option<bool>,
    pub preferred_codec: ClientNegotiatedCodec,
    pub initiate_hevc: bool,
    pub include_h264_fallback: bool,
}

// @table:decisions id=zterm_network.client_codec_negotiation_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_CODEC_NEGOTIATION_RULES: &[ClientCodecNegotiationRow] = &[
    ClientCodecNegotiationRow {
        request_kind: ClientCodecRequestKind::ExplicitHevc,
        runtime_supports_hevc: Some(true),
        host_supports_hevc: Some(true),
        preferred_codec: ClientNegotiatedCodec::Hevc,
        initiate_hevc: true,
        include_h264_fallback: true,
    },
    ClientCodecNegotiationRow {
        request_kind: ClientCodecRequestKind::ExplicitHevc,
        runtime_supports_hevc: Some(true),
        host_supports_hevc: Some(false),
        preferred_codec: ClientNegotiatedCodec::H264,
        initiate_hevc: false,
        include_h264_fallback: false,
    },
    ClientCodecNegotiationRow {
        request_kind: ClientCodecRequestKind::ExplicitHevc,
        runtime_supports_hevc: Some(false),
        host_supports_hevc: None,
        preferred_codec: ClientNegotiatedCodec::H264,
        initiate_hevc: false,
        include_h264_fallback: false,
    },
    ClientCodecNegotiationRow {
        request_kind: ClientCodecRequestKind::ExplicitH264,
        runtime_supports_hevc: None,
        host_supports_hevc: None,
        preferred_codec: ClientNegotiatedCodec::H264,
        initiate_hevc: false,
        include_h264_fallback: false,
    },
    ClientCodecNegotiationRow {
        request_kind: ClientCodecRequestKind::Auto,
        runtime_supports_hevc: None,
        host_supports_hevc: None,
        preferred_codec: ClientNegotiatedCodec::H264,
        initiate_hevc: false,
        include_h264_fallback: false,
    },
    ClientCodecNegotiationRow {
        request_kind: ClientCodecRequestKind::ExplicitOther,
        runtime_supports_hevc: None,
        host_supports_hevc: None,
        preferred_codec: ClientNegotiatedCodec::Other,
        initiate_hevc: false,
        include_h264_fallback: true,
    },
];

pub struct CodecOrderRow {
    pub key: &'static str,
    pub order: &'static [&'static str],
}

// @table:decisions id=zterm_network.client_codec_order_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_CODEC_ORDER_RULES: &[CodecOrderRow] = &[
    CodecOrderRow { key: "h265", order: &["H265", "HEVC", "H264", "VP8"] },
    CodecOrderRow { key: "hevc", order: &["H265", "HEVC", "H264", "VP8"] },
    CodecOrderRow { key: "h264", order: &["H264", "H265", "HEVC", "VP8"] },
    CodecOrderRow { key: "av1", order: &["AV1", "VP8"] },
    CodecOrderRow { key: "vp9", order: &["VP9", "VP8"] },
    CodecOrderRow { key: "vp8", order: &["VP8"] },
];

pub fn resolve_preferred_codec_order(pref: Option<&str>) -> Vec<&'static str> {
    let key = pref.unwrap_or("auto").to_lowercase();
    lut::pla_unique(
        CLIENT_CODEC_ORDER_RULES,
        |r| cmp::eq(r.key, key.as_str()),
        |r| Ok(r.order.to_vec()),
    )
    .unwrap_or(vec!["H264", "H265", "HEVC", "VP9", "AV1", "VP8"])
}

fn codec_name(codec: ClientNegotiatedCodec) -> &'static str {
    ["hevc", "h264", "vp9", "vp8", "av1", "h264"][codec_idx(codec)]
}

fn codec_idx(codec: ClientNegotiatedCodec) -> usize {
    usize::from(cmp::eq(codec, ClientNegotiatedCodec::H264)) * 1
        + usize::from(cmp::eq(codec, ClientNegotiatedCodec::Vp9)) * 2
        + usize::from(cmp::eq(codec, ClientNegotiatedCodec::Vp8)) * 3
        + usize::from(cmp::eq(codec, ClientNegotiatedCodec::Av1)) * 4
        + usize::from(cmp::eq(codec, ClientNegotiatedCodec::Other)) * 5
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientCodecNegotiationInput {
    #[serde(default)]
    pub requested_pref: Option<String>,
    pub runtime_supports_hevc: bool,
    #[serde(default)]
    pub host_supports_hevc: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientCodecNegotiationOutput {
    pub preferred_codec: ClientNegotiatedCodec,
    pub supported_codecs: Vec<String>,
    pub initiate_hevc: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct ClientCodecNegotiationCold<'a> {
    pub rules: &'a [ClientCodecNegotiationRow],
}

#[derive(Debug, Clone, Copy)]
struct ClassifiedCodecRequest {
    request_kind: ClientCodecRequestKind,
    runtime_supports_hevc: bool,
    host_supports_hevc: bool,
    other_codec: Option<ClientNegotiatedCodec>,
}

fn chip_classify_codec_request(
    cold: &ClientCodecNegotiationCold<'_>,
    input: ClientCodecNegotiationInput,
) -> Result<ClassifiedCodecRequest, String> {
    mux::require(
        logic::not(cold.rules.is_empty()),
        "CLIENT_CODEC_NEGOTIATION_EMPTY_COLD_TABLE",
    )
    .map_err(str::to_string)?;
    let norm = input
        .requested_pref
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_lowercase();
    let is_hevc = logic::or(cmp::eq(norm.as_str(), "hevc"), cmp::eq(norm.as_str(), "h265"));
    let is_h264 = cmp::eq(norm.as_str(), "h264");
    let other_codec = mux::priority_mux(
        [
            (cmp::eq(norm.as_str(), "vp9"), Some(ClientNegotiatedCodec::Vp9)),
            (cmp::eq(norm.as_str(), "vp8"), Some(ClientNegotiatedCodec::Vp8)),
            (cmp::eq(norm.as_str(), "av1"), Some(ClientNegotiatedCodec::Av1)),
        ],
        None,
    );
    let request_kind = mux::priority_mux(
        [
            (is_hevc, ClientCodecRequestKind::ExplicitHevc),
            (is_h264, ClientCodecRequestKind::ExplicitH264),
            (cmp::is_some(&other_codec), ClientCodecRequestKind::ExplicitOther),
        ],
        ClientCodecRequestKind::Auto,
    );
    Ok(ClassifiedCodecRequest {
        request_kind,
        runtime_supports_hevc: input.runtime_supports_hevc,
        host_supports_hevc: input.host_supports_hevc.unwrap_or(true),
        other_codec,
    })
}

fn chip_decide_codec_negotiation(
    cold: &ClientCodecNegotiationCold<'_>,
    facts: ClassifiedCodecRequest,
) -> Result<ClientCodecNegotiationOutput, String> {
    let row = lut::pla_unique(
        cold.rules,
        |r| {
            logic::and3(
                cmp::eq(r.request_kind, facts.request_kind),
                r.runtime_supports_hevc
                    .is_none_or(|e| cmp::eq(e, facts.runtime_supports_hevc)),
                r.host_supports_hevc
                    .is_none_or(|e| cmp::eq(e, facts.host_supports_hevc)),
            )
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;
    let preferred_codec = mux::mux2(
        cmp::eq(row.preferred_codec, ClientNegotiatedCodec::Other),
        facts.other_codec.unwrap_or(ClientNegotiatedCodec::H264),
        row.preferred_codec,
    );
    let pref_str = codec_name(preferred_codec).to_string();
    let add_fallback = logic::and(
        row.include_h264_fallback,
        cmp::ne(preferred_codec, ClientNegotiatedCodec::H264),
    );
    let supported_codecs = mux::mux2_lazy(
        add_fallback,
        pref_str,
        |p| vec![p, "h264".to_string()],
        |p| vec![p],
    );
    Ok(ClientCodecNegotiationOutput {
        preferred_codec,
        supported_codecs,
        initiate_hevc: row.initiate_hevc,
    })
}

zterm_chips_typed!(
    pub client_codec_negotiation_chips<'a>,
    CompositeChip< ClientCodecNegotiationCold<'a>, ClientCodecNegotiationInput, ClientCodecNegotiationOutput, >,
    StaticChain::bind_chips(
        "net.client_abr.codec_negotiation",
        "client_codec_request",
        "client_codec_negotiation",
        [
            Chip::new(
                "classify_client_codec_request",
                "client_codec_request",
                "classified_client_codec_request",
                Effect::Pure,
                chip_classify_codec_request,
            ),
            Chip::new(
                "decide_client_codec_negotiation",
                "classified_client_codec_request",
                "client_codec_negotiation",
                Effect::Pure,
                chip_decide_codec_negotiation,
            ),
        ],
    )
);

pub fn eval_client_codec_negotiation(
    input: ClientCodecNegotiationInput,
    custom_rules: Option<&[ClientCodecNegotiationRow]>,
) -> Result<ClientCodecNegotiationOutput, String> {
    let cold = ClientCodecNegotiationCold {
        rules: custom_rules.unwrap_or(CLIENT_CODEC_NEGOTIATION_RULES),
    };
    client_codec_negotiation_chips().run(&cold, input)
}

// ---------------------------------------------------------------------------
// 5. Loss Attribution Circuit
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AbrLossAttribution {
    Healthy,
    BitrateOvershoot,
    RouteDegraded,
    NetworkLoss,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AbrLossDiagnosisTemplate {
    HealthyWithCeiling,
    HealthyNoCeiling,
    OvershootOverCeiling,
    OvershootBufferbloat,
    RouteJitterCongestion,
    TransientStallKeyframe,
    SuspectedRateOrBurstOvershoot,
    RandomNetworkLoss,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbrLossAttributionRow {
    pub congested: bool,
    #[serde(default)]
    pub has_ceiling_estimate: Option<bool>,
    #[serde(default)]
    pub is_bitrate_overshoot: Option<bool>,
    #[serde(default)]
    pub is_route_degraded: Option<bool>,
    #[serde(default)]
    pub is_transient_playback_stall: Option<bool>,
    #[serde(default)]
    pub is_above_floor_rate: Option<bool>,
    pub attribution: AbrLossAttribution,
    pub diagnosis_template: AbrLossDiagnosisTemplate,
}

// @table:decisions id=zterm_network.client_loss_attribution_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_LOSS_ATTRIBUTION_RULES: &[AbrLossAttributionRow] = &[
    AbrLossAttributionRow {
        congested: false,
        has_ceiling_estimate: Some(true),
        is_bitrate_overshoot: None,
        is_route_degraded: None,
        is_transient_playback_stall: None,
        is_above_floor_rate: None,
        attribution: AbrLossAttribution::Healthy,
        diagnosis_template: AbrLossDiagnosisTemplate::HealthyWithCeiling,
    },
    AbrLossAttributionRow {
        congested: false,
        has_ceiling_estimate: Some(false),
        is_bitrate_overshoot: None,
        is_route_degraded: None,
        is_transient_playback_stall: None,
        is_above_floor_rate: None,
        attribution: AbrLossAttribution::Healthy,
        diagnosis_template: AbrLossDiagnosisTemplate::HealthyNoCeiling,
    },
    AbrLossAttributionRow {
        congested: true,
        has_ceiling_estimate: Some(true),
        is_bitrate_overshoot: Some(true),
        is_route_degraded: None,
        is_transient_playback_stall: None,
        is_above_floor_rate: None,
        attribution: AbrLossAttribution::BitrateOvershoot,
        diagnosis_template: AbrLossDiagnosisTemplate::OvershootOverCeiling,
    },
    AbrLossAttributionRow {
        congested: true,
        has_ceiling_estimate: Some(false),
        is_bitrate_overshoot: Some(true),
        is_route_degraded: None,
        is_transient_playback_stall: None,
        is_above_floor_rate: None,
        attribution: AbrLossAttribution::BitrateOvershoot,
        diagnosis_template: AbrLossDiagnosisTemplate::OvershootBufferbloat,
    },
    AbrLossAttributionRow {
        congested: true,
        has_ceiling_estimate: None,
        is_bitrate_overshoot: Some(false),
        is_route_degraded: Some(true),
        is_transient_playback_stall: None,
        is_above_floor_rate: None,
        attribution: AbrLossAttribution::RouteDegraded,
        diagnosis_template: AbrLossDiagnosisTemplate::RouteJitterCongestion,
    },
    AbrLossAttributionRow {
        congested: true,
        has_ceiling_estimate: None,
        is_bitrate_overshoot: Some(false),
        is_route_degraded: Some(false),
        is_transient_playback_stall: Some(true),
        is_above_floor_rate: None,
        attribution: AbrLossAttribution::RouteDegraded,
        diagnosis_template: AbrLossDiagnosisTemplate::TransientStallKeyframe,
    },
    AbrLossAttributionRow {
        congested: true,
        has_ceiling_estimate: None,
        is_bitrate_overshoot: Some(false),
        is_route_degraded: Some(false),
        is_transient_playback_stall: Some(false),
        is_above_floor_rate: Some(true),
        attribution: AbrLossAttribution::BitrateOvershoot,
        diagnosis_template: AbrLossDiagnosisTemplate::SuspectedRateOrBurstOvershoot,
    },
    AbrLossAttributionRow {
        congested: true,
        has_ceiling_estimate: None,
        is_bitrate_overshoot: Some(false),
        is_route_degraded: Some(false),
        is_transient_playback_stall: Some(false),
        is_above_floor_rate: Some(false),
        attribution: AbrLossAttribution::NetworkLoss,
        diagnosis_template: AbrLossDiagnosisTemplate::RandomNetworkLoss,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbrLossAttributionThresholds {
    pub ceiling_overshoot_ratio: f64,
    pub high_rate_bufferbloat_bps: f64,
    pub route_degraded_baseline_rtt_ms: f64,
    pub transient_stall_max_loss_pct: f64,
    pub floor_rate_bps: f64,
}

impl Default for AbrLossAttributionThresholds {
    fn default() -> Self {
        Self {
            ceiling_overshoot_ratio: 1.08,
            high_rate_bufferbloat_bps: 2_500_000.0,
            route_degraded_baseline_rtt_ms: 180.0,
            transient_stall_max_loss_pct: 0.5,
            floor_rate_bps: 1_000_000.0,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbrLossAttributionInput {
    pub congested: bool,
    pub current_bitrate_bps: f64,
    #[serde(default)]
    pub estimated_ceiling_bps: Option<f64>,
    pub rtt_congested: bool,
    #[serde(default)]
    pub baseline_rtt_ms: Option<f64>,
    pub playback_stalled: bool,
    pub ewma_loss_pct: f64,
    pub clamped_loss: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbrLossAttributionOutput {
    pub attribution: AbrLossAttribution,
    pub diagnosis_template: AbrLossDiagnosisTemplate,
}

#[derive(Debug, Clone, Copy)]
pub struct AbrLossAttributionCold<'a> {
    pub table: &'a [AbrLossAttributionRow],
    pub thresholds: AbrLossAttributionThresholds,
}

#[derive(Debug, Clone, Copy)]
struct ClassifiedLossFacts {
    congested: bool,
    has_ceiling: bool,
    overshoot: bool,
    route_degraded: bool,
    transient_stall: bool,
    above_floor_rate: bool,
}

fn chip_classify_loss_attribution(
    cold: &AbrLossAttributionCold<'_>,
    input: AbrLossAttributionInput,
) -> Result<ClassifiedLossFacts, String> {
    let t = cold.thresholds;
    let over_ceiling = input
        .estimated_ceiling_bps
        .is_some_and(|c| cmp::gt(input.current_bitrate_bps, (c * t.ceiling_overshoot_ratio).round()));
    let bufferbloat = logic::and(
        input.rtt_congested,
        cmp::gt(input.current_bitrate_bps, t.high_rate_bufferbloat_bps),
    );
    Ok(ClassifiedLossFacts {
        congested: input.congested,
        has_ceiling: input.estimated_ceiling_bps.is_some_and(|c| cmp::ne(c, 0.0)),
        overshoot: logic::or(over_ceiling, bufferbloat),
        route_degraded: logic::or(
            input.rtt_congested,
            input
                .baseline_rtt_ms
                .is_some_and(|b| cmp::ge(b, t.route_degraded_baseline_rtt_ms)),
        ),
        transient_stall: logic::and3(
            input.playback_stalled,
            cmp::lt(input.ewma_loss_pct, t.transient_stall_max_loss_pct),
            cmp::lt(input.clamped_loss, t.transient_stall_max_loss_pct),
        ),
        above_floor_rate: cmp::gt(input.current_bitrate_bps, t.floor_rate_bps),
    })
}

fn chip_decide_loss_attribution(
    cold: &AbrLossAttributionCold<'_>,
    facts: ClassifiedLossFacts,
) -> Result<AbrLossAttributionOutput, String> {
    lut::pla_unique(
        cold.table,
        |r| {
            logic::and(
                logic::and3(
                    cmp::eq(r.congested, facts.congested),
                    r.has_ceiling_estimate.is_none_or(|e| cmp::eq(e, facts.has_ceiling)),
                    r.is_bitrate_overshoot.is_none_or(|e| cmp::eq(e, facts.overshoot)),
                ),
                logic::and3(
                    r.is_route_degraded.is_none_or(|e| cmp::eq(e, facts.route_degraded)),
                    r.is_transient_playback_stall
                        .is_none_or(|e| cmp::eq(e, facts.transient_stall)),
                    r.is_above_floor_rate.is_none_or(|e| cmp::eq(e, facts.above_floor_rate)),
                ),
            )
        },
        |r| {
            Ok(AbrLossAttributionOutput {
                attribution: r.attribution,
                diagnosis_template: r.diagnosis_template,
            })
        },
    )
    .map_err(str::to_string)
}

zterm_chips_typed!(
    pub loss_attribution_chips<'a>,
    CompositeChip<AbrLossAttributionCold<'a>, AbrLossAttributionInput, AbrLossAttributionOutput>,
    StaticChain::bind_chips(
        "net.client_abr.loss_attribution",
        "abr_loss_attribution_facts",
        "abr_loss_attribution_plan",
        [
            Chip::new(
                "classify_abr_loss_attribution_facts",
                "abr_loss_attribution_facts",
                "classified_abr_loss_attribution_facts",
                Effect::Pure,
                chip_classify_loss_attribution,
            ),
            Chip::new(
                "decide_abr_loss_attribution",
                "classified_abr_loss_attribution_facts",
                "abr_loss_attribution_plan",
                Effect::Pure,
                chip_decide_loss_attribution,
            ),
        ],
    )
);

pub fn eval_loss_attribution(
    input: AbrLossAttributionInput,
    custom_table: Option<&[AbrLossAttributionRow]>,
    custom_thresholds: Option<AbrLossAttributionThresholds>,
) -> Result<AbrLossAttributionOutput, String> {
    let cold = AbrLossAttributionCold {
        table: custom_table.unwrap_or(CLIENT_LOSS_ATTRIBUTION_RULES),
        thresholds: custom_thresholds.unwrap_or_default(),
    };
    loss_attribution_chips().run(&cold, input)
}

fn format_opt_num(v: Option<f64>) -> String {
    v.map(|n| {
        let rounded = n.round();
        mux::mux2_lazy(
            cmp::lt((n - rounded).abs(), 1e-9),
            (),
            |_| format!("{}", rounded as i64),
            |_| format!("{n}"),
        )
    })
    .unwrap_or("--".to_string())
}

fn format_loss_diagnosis(
    tpl: AbrLossDiagnosisTemplate,
    req_mbps: &str,
    ceil_mbps: Option<String>,
    rtt_ms: Option<f64>,
    baseline_rtt_ms: Option<f64>,
    clamped_loss: f64,
    ewma_loss_pct: f64,
) -> String {
    let ceil = ceil_mbps.unwrap_or("--".to_string());
    let rtt = format_opt_num(rtt_ms);
    let base = format_opt_num(baseline_rtt_ms);
    let templates = [
        format!("链路稳定 (当前 {req_mbps}Mbps，实测上限 ~{ceil}Mbps，RTT {rtt}ms)"),
        format!("链路稳定 (当前 {req_mbps}Mbps，RTT {rtt}ms)"),
        format!("策略码率超实测上限: 请求 {req_mbps}Mbps > 实测上限 {ceil}Mbps (RTT {rtt}ms / 基线 {base}ms)"),
        format!("策略码率过高引发缓冲膨胀: 请求 {req_mbps}Mbps，RTT 飙升至 {rtt}ms (基线 {base}ms)"),
        format!("当前线路抖动/拥塞: 低码率 {req_mbps}Mbps 下 RTT {rtt}ms (基线 {base}ms)，丢包 {clamped_loss}%"),
        format!("瞬时卡顿/关键帧恢复: 码率 {req_mbps}Mbps / RTT {rtt}ms，平滑丢包 {ewma_loss_pct}%"),
        format!("疑似突发或码率偏高（建议运行大小包多路测速确认）: 码率 {req_mbps}Mbps / RTT {rtt}ms，平滑丢包 {ewma_loss_pct}%"),
        format!("底层网络随机丢包: 码率 {req_mbps}Mbps / RTT {rtt}ms 稳定，平滑丢包 {ewma_loss_pct}%"),
    ];
    templates[tpl as usize].clone()
}

pub fn classify_loss_attribution_full(
    current_bitrate_bps: f64,
    estimated_ceiling_bps: Option<f64>,
    ewma_loss_pct: f64,
    clamped_loss: f64,
    rtt_ms: Option<f64>,
    baseline_rtt_ms: Option<f64>,
    rtt_congested: bool,
    congested: bool,
    playback_stalled: bool,
) -> Result<(AbrLossAttribution, String), String> {
    let plan = eval_loss_attribution(
        AbrLossAttributionInput {
            congested,
            current_bitrate_bps,
            estimated_ceiling_bps,
            rtt_congested,
            baseline_rtt_ms,
            playback_stalled,
            ewma_loss_pct,
            clamped_loss,
        },
        None,
        None,
    )?;
    let req_mbps = format!("{:.1}", current_bitrate_bps / 1_000_000.0);
    let ceil_mbps = estimated_ceiling_bps
        .filter(|c| cmp::ne(*c, 0.0))
        .map(|c| format!("{:.1}", c / 1_000_000.0));
    let diagnosis = format_loss_diagnosis(
        plan.diagnosis_template,
        &req_mbps,
        ceil_mbps,
        rtt_ms,
        baseline_rtt_ms,
        clamped_loss,
        ewma_loss_pct,
    );
    Ok((plan.attribution, diagnosis))
}

// ---------------------------------------------------------------------------
// 6. Auto-Route Relay Switch Recommendation Circuit
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AutoRouteSwitchTarget {
    RelayOnly,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoRouteSwitchTableRow {
    pub eligible_for_auto_switch: bool,
    #[serde(default)]
    pub route_degraded_and_confirmed: Option<bool>,
    #[serde(default)]
    pub relay_beats_current_rtt_threshold: Option<bool>,
    #[serde(default)]
    pub switch_to: Option<AutoRouteSwitchTarget>,
}

// @table:decisions id=zterm_network.client_auto_route_switch_table object=ClientAbrPolicy module=zterm_network
pub const CLIENT_AUTO_ROUTE_SWITCH_TABLE: &[AutoRouteSwitchTableRow] = &[
    AutoRouteSwitchTableRow {
        eligible_for_auto_switch: false,
        route_degraded_and_confirmed: None,
        relay_beats_current_rtt_threshold: None,
        switch_to: None,
    },
    AutoRouteSwitchTableRow {
        eligible_for_auto_switch: true,
        route_degraded_and_confirmed: Some(false),
        relay_beats_current_rtt_threshold: None,
        switch_to: None,
    },
    AutoRouteSwitchTableRow {
        eligible_for_auto_switch: true,
        route_degraded_and_confirmed: Some(true),
        relay_beats_current_rtt_threshold: Some(false),
        switch_to: None,
    },
    AutoRouteSwitchTableRow {
        eligible_for_auto_switch: true,
        route_degraded_and_confirmed: Some(true),
        relay_beats_current_rtt_threshold: Some(true),
        switch_to: Some(AutoRouteSwitchTarget::RelayOnly),
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbrAutoRouteSwitchThresholds {
    pub fallback_observed_rtt_ms: f64,
    pub degraded_baseline_rtt_ms: f64,
    pub degraded_sample_rtt_ms: f64,
    pub min_route_degraded_streak: u32,
    pub relay_rtt_advantage_factor: f64,
}

impl Default for AbrAutoRouteSwitchThresholds {
    fn default() -> Self {
        Self {
            fallback_observed_rtt_ms: 999.0,
            degraded_baseline_rtt_ms: 180.0,
            degraded_sample_rtt_ms: 350.0,
            min_route_degraded_streak: 8,
            relay_rtt_advantage_factor: 0.75,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbrAutoRouteSwitchInput {
    pub route_policy: String,
    pub already_overridden: bool,
    pub is_relay_path: bool,
    pub loss_attribution: AbrLossAttribution,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
    #[serde(default)]
    pub baseline_rtt_ms: Option<f64>,
    pub route_degraded_streak: u32,
    pub has_healthy_relay_probe: bool,
    #[serde(default)]
    pub relay_probe_rtt_ms: Option<f64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbrAutoRouteSwitchOutput {
    pub switch_to: Option<AutoRouteSwitchTarget>,
    pub current_observed_rtt_ms: f64,
    pub relay_probe_rtt_ms: Option<f64>,
}

#[derive(Debug, Clone, Copy)]
pub struct AbrAutoRouteSwitchCold<'a> {
    pub table: &'a [AutoRouteSwitchTableRow],
    pub thresholds: AbrAutoRouteSwitchThresholds,
}

#[derive(Debug, Clone, Copy)]
struct ClassifiedAutoRouteFacts {
    eligible: bool,
    degraded_confirmed: bool,
    relay_beats: bool,
    observed_rtt: f64,
    relay_rtt: Option<f64>,
}

fn chip_classify_auto_route(
    cold: &AbrAutoRouteSwitchCold<'_>,
    input: AbrAutoRouteSwitchInput,
) -> Result<ClassifiedAutoRouteFacts, String> {
    let t = cold.thresholds;
    let observed_rtt = input
        .rtt_ms
        .or(input.baseline_rtt_ms)
        .unwrap_or(t.fallback_observed_rtt_ms);
    let degraded = logic::or3(
        cmp::eq(input.loss_attribution, AbrLossAttribution::RouteDegraded),
        input
            .baseline_rtt_ms
            .is_some_and(|b| cmp::ge(b, t.degraded_baseline_rtt_ms)),
        input.rtt_ms.is_some_and(|r| cmp::ge(r, t.degraded_sample_rtt_ms)),
    );
    Ok(ClassifiedAutoRouteFacts {
        eligible: logic::and3(
            cmp::eq(input.route_policy.as_str(), "auto"),
            logic::not(input.already_overridden),
            logic::not(input.is_relay_path),
        ),
        degraded_confirmed: logic::and(
            degraded,
            cmp::ge(input.route_degraded_streak, t.min_route_degraded_streak),
        ),
        relay_beats: logic::and(
            input.has_healthy_relay_probe,
            input
                .relay_probe_rtt_ms
                .is_some_and(|rr| cmp::lt(rr, observed_rtt * t.relay_rtt_advantage_factor)),
        ),
        observed_rtt,
        relay_rtt: input.relay_probe_rtt_ms,
    })
}

fn chip_decide_auto_route(
    cold: &AbrAutoRouteSwitchCold<'_>,
    facts: ClassifiedAutoRouteFacts,
) -> Result<AbrAutoRouteSwitchOutput, String> {
    let row = lut::pla_unique(
        cold.table,
        |r| {
            logic::and3(
                cmp::eq(r.eligible_for_auto_switch, facts.eligible),
                r.route_degraded_and_confirmed
                    .is_none_or(|e| cmp::eq(e, facts.degraded_confirmed)),
                r.relay_beats_current_rtt_threshold
                    .is_none_or(|e| cmp::eq(e, facts.relay_beats)),
            )
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;
    Ok(AbrAutoRouteSwitchOutput {
        switch_to: row.switch_to,
        current_observed_rtt_ms: facts.observed_rtt,
        relay_probe_rtt_ms: facts.relay_rtt,
    })
}

zterm_chips_typed!(
    pub auto_route_switch_chips<'a>,
    CompositeChip<AbrAutoRouteSwitchCold<'a>, AbrAutoRouteSwitchInput, AbrAutoRouteSwitchOutput>,
    StaticChain::bind_chips(
        "net.client_abr.auto_route_switch",
        "abr_auto_route_facts",
        "abr_auto_route_recommendation",
        [
            Chip::new(
                "classify_abr_auto_route_facts",
                "abr_auto_route_facts",
                "classified_abr_auto_route_facts",
                Effect::Pure,
                chip_classify_auto_route,
            ),
            Chip::new(
                "decide_abr_auto_route_switch",
                "classified_abr_auto_route_facts",
                "abr_auto_route_recommendation",
                Effect::Pure,
                chip_decide_auto_route,
            ),
        ],
    )
);

pub fn eval_auto_route_switch(
    input: AbrAutoRouteSwitchInput,
    custom_table: Option<&[AutoRouteSwitchTableRow]>,
    custom_thresholds: Option<AbrAutoRouteSwitchThresholds>,
) -> Result<AbrAutoRouteSwitchOutput, String> {
    let cold = AbrAutoRouteSwitchCold {
        table: custom_table.unwrap_or(CLIENT_AUTO_ROUTE_SWITCH_TABLE),
        thresholds: custom_thresholds.unwrap_or_default(),
    };
    auto_route_switch_chips().run(&cold, input)
}

// ---------------------------------------------------------------------------
// 7. ABR Step Phase Action & Full Step Circuit
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AbrStepPhaseAction {
    HoldCongestionStreak,
    ApplyCongestionDrop,
    ResetStreaksNoop,
    ApplyRecoverOrGop,
    AccumulateCleanStreak,
    SteadyNoop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbrStepPhaseActionRow {
    pub congested: bool,
    #[serde(default)]
    pub congestion_streak_confirmed: Option<bool>,
    #[serde(default)]
    pub has_congestion_parameter_drop: Option<bool>,
    #[serde(default)]
    pub recovery_or_gop_candidate: Option<bool>,
    #[serde(default)]
    pub recovery_confirmed_or_gop_changed: Option<bool>,
    pub phase_action: AbrStepPhaseAction,
}

// @table:decisions id=zterm_network.client_abr_step_phase_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_ABR_STEP_PHASE_RULES: &[AbrStepPhaseActionRow] = &[
    AbrStepPhaseActionRow {
        congested: true,
        congestion_streak_confirmed: Some(false),
        has_congestion_parameter_drop: None,
        recovery_or_gop_candidate: None,
        recovery_confirmed_or_gop_changed: None,
        phase_action: AbrStepPhaseAction::HoldCongestionStreak,
    },
    AbrStepPhaseActionRow {
        congested: true,
        congestion_streak_confirmed: Some(true),
        has_congestion_parameter_drop: Some(true),
        recovery_or_gop_candidate: None,
        recovery_confirmed_or_gop_changed: None,
        phase_action: AbrStepPhaseAction::ApplyCongestionDrop,
    },
    AbrStepPhaseActionRow {
        congested: true,
        congestion_streak_confirmed: Some(true),
        has_congestion_parameter_drop: Some(false),
        recovery_or_gop_candidate: None,
        recovery_confirmed_or_gop_changed: None,
        phase_action: AbrStepPhaseAction::ResetStreaksNoop,
    },
    AbrStepPhaseActionRow {
        congested: false,
        congestion_streak_confirmed: None,
        has_congestion_parameter_drop: None,
        recovery_or_gop_candidate: Some(true),
        recovery_confirmed_or_gop_changed: Some(true),
        phase_action: AbrStepPhaseAction::ApplyRecoverOrGop,
    },
    AbrStepPhaseActionRow {
        congested: false,
        congestion_streak_confirmed: None,
        has_congestion_parameter_drop: None,
        recovery_or_gop_candidate: Some(true),
        recovery_confirmed_or_gop_changed: Some(false),
        phase_action: AbrStepPhaseAction::AccumulateCleanStreak,
    },
    AbrStepPhaseActionRow {
        congested: false,
        congestion_streak_confirmed: None,
        has_congestion_parameter_drop: None,
        recovery_or_gop_candidate: Some(false),
        recovery_confirmed_or_gop_changed: None,
        phase_action: AbrStepPhaseAction::SteadyNoop,
    },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbrStepPhaseThresholds {
    pub severe_congestion_confirm_streak: u32,
    pub mild_congestion_confirm_streak: u32,
    pub clean_recovery_confirm_streak: u32,
}

impl Default for AbrStepPhaseThresholds {
    fn default() -> Self {
        Self {
            severe_congestion_confirm_streak: 2,
            mild_congestion_confirm_streak: 4,
            clean_recovery_confirm_streak: 8,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbrStepPhaseActionInput {
    pub congested: bool,
    pub severe_congestion: bool,
    pub next_loss_streak: u32,
    pub has_congestion_parameter_drop: bool,
    pub needs_recovery: bool,
    pub link_stable: bool,
    pub gop_changed: bool,
    pub next_clean_streak: u32,
}

#[derive(Debug, Clone, Copy)]
pub struct AbrStepPhaseCold<'a> {
    pub table: &'a [AbrStepPhaseActionRow],
    pub thresholds: AbrStepPhaseThresholds,
}

#[derive(Debug, Clone, Copy)]
struct ClassifiedStepPhaseFacts {
    congested: bool,
    streak_confirmed: bool,
    has_drop: bool,
    recovery_candidate: bool,
    recovery_confirmed: bool,
}

fn chip_classify_step_phase(
    cold: &AbrStepPhaseCold<'_>,
    input: AbrStepPhaseActionInput,
) -> Result<ClassifiedStepPhaseFacts, String> {
    let required = mux::mux2(
        input.severe_congestion,
        cold.thresholds.severe_congestion_confirm_streak,
        cold.thresholds.mild_congestion_confirm_streak,
    );
    Ok(ClassifiedStepPhaseFacts {
        congested: input.congested,
        streak_confirmed: cmp::ge(input.next_loss_streak, required),
        has_drop: input.has_congestion_parameter_drop,
        recovery_candidate: logic::or(
            logic::and(input.needs_recovery, input.link_stable),
            input.gop_changed,
        ),
        recovery_confirmed: logic::or(
            input.gop_changed,
            cmp::ge(
                input.next_clean_streak,
                cold.thresholds.clean_recovery_confirm_streak,
            ),
        ),
    })
}

fn chip_decide_step_phase(
    cold: &AbrStepPhaseCold<'_>,
    facts: ClassifiedStepPhaseFacts,
) -> Result<AbrStepPhaseAction, String> {
    lut::pla_unique(
        cold.table,
        |r| {
            logic::and(
                logic::and3(
                    cmp::eq(r.congested, facts.congested),
                    r.congestion_streak_confirmed
                        .is_none_or(|e| cmp::eq(e, facts.streak_confirmed)),
                    r.has_congestion_parameter_drop
                        .is_none_or(|e| cmp::eq(e, facts.has_drop)),
                ),
                logic::and(
                    r.recovery_or_gop_candidate
                        .is_none_or(|e| cmp::eq(e, facts.recovery_candidate)),
                    r.recovery_confirmed_or_gop_changed
                        .is_none_or(|e| cmp::eq(e, facts.recovery_confirmed)),
                ),
            )
        },
        |r| Ok(r.phase_action),
    )
    .map_err(str::to_string)
}

zterm_chips_typed!(
    pub step_phase_action_chips<'a>,
    CompositeChip<AbrStepPhaseCold<'a>, AbrStepPhaseActionInput, AbrStepPhaseAction>,
    StaticChain::bind_chips(
        "net.client_abr.step",
        "abr_step_phase_facts",
        "abr_step_phase_action",
        [
            Chip::new(
                "classify_abr_step_phase_facts",
                "abr_step_phase_facts",
                "classified_abr_step_phase_facts",
                Effect::Pure,
                chip_classify_step_phase,
            ),
            Chip::new(
                "decide_abr_step_phase_action",
                "classified_abr_step_phase_facts",
                "abr_step_phase_action",
                Effect::Pure,
                chip_decide_step_phase,
            ),
        ],
    )
);

pub fn eval_step_phase_action(
    input: AbrStepPhaseActionInput,
    custom_table: Option<&[AbrStepPhaseActionRow]>,
    custom_thresholds: Option<AbrStepPhaseThresholds>,
) -> Result<AbrStepPhaseAction, String> {
    let cold = AbrStepPhaseCold {
        table: custom_table.unwrap_or(CLIENT_ABR_STEP_PHASE_RULES),
        thresholds: custom_thresholds.unwrap_or_default(),
    };
    step_phase_action_chips().run(&cold, input)
}

#[derive(Debug, Clone, Copy)]
pub struct PrefCongestionRule {
    pub preference: AbrPreference,
    pub bitrate_drop_factor: f64,
    pub severe_fps_drop_steps: usize,
}

// @table:decisions id=zterm_network.client_abr_pref_congestion_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_ABR_PREF_CONGESTION_RULES: &[PrefCongestionRule] = &[
    PrefCongestionRule { preference: AbrPreference::Quality, bitrate_drop_factor: 0.94, severe_fps_drop_steps: 2 },
    PrefCongestionRule { preference: AbrPreference::Balanced, bitrate_drop_factor: 0.88, severe_fps_drop_steps: 1 },
    PrefCongestionRule { preference: AbrPreference::Smooth, bitrate_drop_factor: 0.82, severe_fps_drop_steps: 1 },
];

// @table:decisions id=zterm_network.client_abr_gop_ramp_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_ABR_GOP_RAMP_RULES: &[(u32, u32)] = &[
    (GOP_STEP_8S_TICKS * 2, 20),
    (GOP_STEP_8S_TICKS, 15),
    (GOP_STEP_6S_TICKS, 10),
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowAbrState {
    pub adapted_bitrate_bps: Option<f64>,
    pub adapted_fps: Option<u32>,
    pub adapted_gop_sec: Option<u32>,
    pub loss_streak: u32,
    pub clean_streak: u32,
    pub gop_stable_ticks: u32,
    pub baseline_rtt_ms: Option<f64>,
    pub ewma_loss_pct: f64,
    pub measured_clean_bitrate_bps: Option<f64>,
    pub estimated_ceiling_bps: Option<f64>,
    pub last_loss_attribution: AbrLossAttribution,
    pub last_diagnosis: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowAbrStepInput {
    pub packet_loss_pct: f64,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
    pub target_bitrate_bps: f64,
    pub target_fps: u32,
    pub base_gop_sec: u32,
    pub user_locked_gop: bool,
    #[serde(default)]
    pub preference: Option<AbrPreference>,
    #[serde(default)]
    pub game_mode: Option<bool>,
    #[serde(default)]
    pub max_ceiling_bitrate_bps: Option<f64>,
    #[serde(default)]
    pub max_ceiling_fps: Option<u32>,
    #[serde(default)]
    pub received_bitrate_bps: Option<f64>,
    #[serde(default)]
    pub freeze_delta: Option<u32>,
    #[serde(default)]
    pub pli_delta: Option<u32>,
    #[serde(default)]
    pub decoder_stalled: Option<bool>,
    #[serde(default)]
    pub decoded_fps: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteWindowAbrStepResult {
    pub state: RemoteWindowAbrState,
    pub action: String,
    pub next_bitrate_bps: f64,
    pub next_fps: u32,
    pub next_gop_sec: u32,
    pub loss_attribution: AbrLossAttribution,
    pub diagnosis: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub history_message: Option<String>,
}

pub fn step_remote_window_abr(
    prev: &RemoteWindowAbrState,
    input: &RemoteWindowAbrStepInput,
) -> Result<RemoteWindowAbrStepResult, String> {
    let pref = input.preference.unwrap_or(AbrPreference::Balanced);
    let game_mode = input.game_mode.unwrap_or(false);
    let freeze_delta = input.freeze_delta.unwrap_or(0);
    let pli_delta = input.pli_delta.unwrap_or(0);
    let decoder_stalled = input.decoder_stalled.unwrap_or(false);

    let effective_ceil_bps = input
        .max_ceiling_bitrate_bps
        .filter(|v| v.is_finite())
        .map(|v| v.round().max(input.target_bitrate_bps))
        .unwrap_or(input.target_bitrate_bps);
    let effective_ceil_fps = input
        .max_ceiling_fps
        .map(|v| v.max(input.target_fps))
        .unwrap_or(input.target_fps);

    let baseline_rtt_ms = update_baseline_rtt_ms(prev.baseline_rtt_ms, input.rtt_ms);
    let clamped_loss = mux::mux2(
        input.packet_loss_pct.is_finite(),
        input.packet_loss_pct.max(0.0),
        0.0,
    );
    let ewma_loss_pct = ((prev.ewma_loss_pct * 0.75 + clamped_loss * 0.25) * 100.0).round() / 100.0;
    let current_gop = prev.adapted_gop_sec.unwrap_or(input.base_gop_sec);
    let current_fps = prev.adapted_fps.unwrap_or(input.target_fps);
    let current_bitrate = prev.adapted_bitrate_bps.unwrap_or(input.target_bitrate_bps);

    let rtt_congested = is_baseline_relative_rtt_spike(input.rtt_ms, baseline_rtt_ms);
    let rtt_healthy = is_baseline_relative_rtt_healthy(input.rtt_ms, baseline_rtt_ms);
    let observed_good_bps = input
        .received_bitrate_bps
        .filter(|v| logic::and(v.is_finite(), cmp::gt(*v, 200_000.0)))
        .map(|v| v.round());
    let zero_fps_stall = logic::and(
        input.decoded_fps.is_some_and(|f| logic::and(f.is_finite(), cmp::eq(f, 0.0))),
        logic::or(cmp::gt(observed_good_bps.unwrap_or(0.0), 100_000.0), cmp::gt(pli_delta, 0)),
    );
    let playback_stalled = logic::or4(
        cmp::gt(freeze_delta, 0),
        cmp::ge(pli_delta, 2),
        decoder_stalled,
        zero_fps_stall,
    );
    let severe_congestion = logic::or(cmp::ge(clamped_loss, 8.0), cmp::ge(freeze_delta, 2));
    let congested = logic::or4(
        cmp::ge(ewma_loss_pct, 3.0),
        cmp::ge(clamped_loss, 5.0),
        rtt_congested,
        playback_stalled,
    );
    let fps_healthy_clean = input
        .decoded_fps
        .is_none_or(|f| logic::or(logic::not(f.is_finite()), cmp::ge(f, 5.0)));
    let record_clean_sample = logic::and(
        logic::and3(logic::not(congested), cmp::eq(clamped_loss, 0.0), cmp::lt(ewma_loss_pct, 0.5)),
        logic::and3(rtt_healthy, logic::not(playback_stalled), fps_healthy_clean),
    );
    let measured_clean_bitrate_bps = mux::mux2_lazy(logic::and(record_clean_sample, cmp::is_some(&observed_good_bps)), (), |_| Some( {
            let obs = observed_good_bps.unwrap_or(0.0);
            prev.measured_clean_bitrate_bps
                .map(|p| (p * 0.9 + obs * 0.1).round())
                .unwrap_or(obs)
        }), |_| None)
        .or(prev.measured_clean_bitrate_bps);

    let (loss_attribution, diagnosis) = classify_loss_attribution_full(
        current_bitrate,
        prev.estimated_ceiling_bps,
        ewma_loss_pct,
        clamped_loss,
        input.rtt_ms,
        baseline_rtt_ms,
        rtt_congested,
        congested,
        playback_stalled,
    )?;

    let next_loss_streak = mux::mux2(congested, prev.loss_streak.saturating_add(1), 0);
    let pref_spec = lut::pla_unique(
        CLIENT_ABR_PREF_CONGESTION_RULES,
        |r| cmp::eq(r.preference, pref),
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;
    let bitrate_floor = (input.target_bitrate_bps * 0.2).round().clamp(400_000.0, 1_200_000.0);
    let fps_floor = 10u32;
    let should_trim_fps = mux::mux2(
        logic::and(logic::not(game_mode), cmp::eq(pref, AbrPreference::Smooth)),
        logic::or(
            cmp::le(current_bitrate, (bitrate_floor * 1.15).round()),
            cmp::ge(ewma_loss_pct, 7.0),
        ),
        cmp::gt(current_fps, fps_floor),
    );
    let drop_factor = mux::mux2(
        game_mode,
        pref_spec.bitrate_drop_factor.max(0.90),
        mux::mux2(
            should_trim_fps,
            pref_spec.bitrate_drop_factor.max(0.88),
            pref_spec.bitrate_drop_factor,
        ),
    );
    let dropped_bitrate = (current_bitrate * drop_factor).round().max(bitrate_floor);
    let fps_drop_steps = mux::mux2(
        severe_congestion,
        pref_spec.severe_fps_drop_steps,
        mux::mux2(logic::and(game_mode, cmp::gt(current_fps, 60)), 2, 1),
    );
    let lower_fps = mux::mux2(
        should_trim_fps,
        (0..fps_drop_steps).fold(current_fps, |acc, _| {
            ABR_FPS_LADDER
                .iter()
                .rev()
                .copied()
                .find(|&f| logic::and(cmp::lt(f, acc), cmp::ge(f, fps_floor)))
                .unwrap_or(acc)
        }),
        current_fps,
    );
    let lower_gop = ABR_GOP_LADDER
        .iter()
        .rev()
        .copied()
        .find(|&g| cmp::lt(g, current_gop))
        .unwrap_or(6);
    let dropped_gop = mux::mux2(input.user_locked_gop, current_gop, current_gop.min(lower_gop));
    let has_drop = logic::or3(
        cmp::lt(lower_fps, current_fps),
        cmp::lt(dropped_bitrate, current_bitrate),
        cmp::lt(dropped_gop, current_gop),
    );

    let link_stable = logic::and3(cmp::lt(ewma_loss_pct, 1.2), cmp::lt(clamped_loss, 2.0), rtt_healthy);
    let can_ramp_gop = logic::and3(logic::not(congested), logic::not(input.user_locked_gop), link_stable);
    let gop_stable_ticks = mux::mux2(can_ramp_gop, prev.gop_stable_ticks.saturating_add(1), prev.gop_stable_ticks);
    let target_gop = lut::pla_ordered(
        CLIENT_ABR_GOP_RAMP_RULES,
        |r| cmp::ge(gop_stable_ticks, r.0),
        |r| Ok(r.1),
    )
    .unwrap_or(6);
    let gop_ramped = logic::and(can_ramp_gop, cmp::gt(target_gop, current_gop));
    let next_gop = mux::mux2(gop_ramped, target_gop, current_gop);
    let adapted_gop_sec = mux::mux2(gop_ramped, Some(next_gop), prev.adapted_gop_sec);
    let gop_history_kind = mux::mux2_lazy(gop_ramped, (), |_| Some( "mode".to_string()), |_| None);
    let gop_history_msg = mux::mux2_lazy(gop_ramped, (), |_| Some( format!("网络长期稳定，温和调整 GOP 至 {next_gop}s")), |_| None);

    let effective_recovery_cap = prev
        .estimated_ceiling_bps
        .map(|c| effective_ceil_bps.min((c * 1.12).round()))
        .unwrap_or(effective_ceil_bps);
    let needs_bitrate_ramp = cmp::lt(current_bitrate, effective_recovery_cap);
    let needs_fps_ramp = cmp::lt(current_fps, effective_ceil_fps);
    let needs_recovery = logic::or(needs_bitrate_ramp, needs_fps_ramp);
    let gop_changed = cmp::ne(next_gop, current_gop);
    let next_clean_streak = mux::mux2(needs_recovery, prev.clean_streak.saturating_add(1), prev.clean_streak);

    let thresholds = mux::mux2(
        game_mode,
        AbrStepPhaseThresholds {
            severe_congestion_confirm_streak: 1,
            mild_congestion_confirm_streak: 2,
            clean_recovery_confirm_streak: RECOVERY_CONFIRM_TICKS,
        },
        AbrStepPhaseThresholds::default(),
    );
    let phase = eval_step_phase_action(
        AbrStepPhaseActionInput {
            congested,
            severe_congestion,
            next_loss_streak,
            has_congestion_parameter_drop: has_drop,
            needs_recovery,
            link_stable,
            gop_changed,
            next_clean_streak,
        },
        None,
        Some(thresholds),
    )?;

    let drop_anchor = prev
        .measured_clean_bitrate_bps
        .map(|clean| dropped_bitrate.min(clean))
        .unwrap_or(dropped_bitrate);
    let lowered_ceiling = prev
        .estimated_ceiling_bps
        .map(|c| c.min(drop_anchor))
        .unwrap_or(drop_anchor);
    let bitrate_step = (current_bitrate * 0.12).round().clamp(250_000.0, 800_000.0);
    let raised_bitrate = mux::mux2(
        needs_bitrate_ramp,
        effective_recovery_cap.min(current_bitrate + bitrate_step),
        current_bitrate,
    );
    let raised_fps = mux::mux2(
        needs_fps_ramp,
        ABR_FPS_LADDER
            .iter()
            .copied()
            .find(|&f| cmp::gt(f, current_fps))
            .unwrap_or(effective_ceil_fps)
            .min(effective_ceil_fps),
        current_fps,
    );
    let raised_ceiling = prev
        .estimated_ceiling_bps
        .map(|c| mux::mux2(cmp::gt(raised_bitrate, c), raised_bitrate, c));

    let is_hold = cmp::eq(phase, AbrStepPhaseAction::HoldCongestionStreak);
    let is_drop = cmp::eq(phase, AbrStepPhaseAction::ApplyCongestionDrop);
    let is_reset_noop = cmp::eq(phase, AbrStepPhaseAction::ResetStreaksNoop);
    let is_recover = cmp::eq(phase, AbrStepPhaseAction::ApplyRecoverOrGop);
    let is_accum = cmp::eq(phase, AbrStepPhaseAction::AccumulateCleanStreak);

    let est_ceiling = mux::priority_mux(
        [
            (logic::or(is_drop, is_reset_noop), Some(lowered_ceiling)),
            (is_recover, raised_ceiling),
        ],
        prev.estimated_ceiling_bps,
    );
    let next_state = RemoteWindowAbrState {
        adapted_bitrate_bps: mux::priority_mux(
            [
                (is_drop, cmp::lt(dropped_bitrate, input.target_bitrate_bps).then_some(dropped_bitrate)),
                (is_recover, cmp::ne(raised_bitrate, input.target_bitrate_bps).then_some(raised_bitrate)),
            ],
            prev.adapted_bitrate_bps,
        ),
        adapted_fps: mux::priority_mux(
            [
                (is_drop, cmp::lt(lower_fps, input.target_fps).then_some(lower_fps)),
                (is_recover, cmp::ne(raised_fps, input.target_fps).then_some(raised_fps)),
            ],
            prev.adapted_fps,
        ),
        adapted_gop_sec: mux::priority_mux(
            [
                (is_hold, prev.adapted_gop_sec),
                (is_drop, mux::mux2(input.user_locked_gop, prev.adapted_gop_sec, Some(dropped_gop))),
                (is_reset_noop, prev.adapted_gop_sec),
            ],
            adapted_gop_sec,
        ),
        loss_streak: mux::mux2(is_hold, next_loss_streak, 0),
        clean_streak: mux::priority_mux(
            [
                (is_accum, next_clean_streak),
                (is_recover, mux::mux2(cmp::ge(next_clean_streak, RECOVERY_CONFIRM_TICKS), 0, next_clean_streak)),
            ],
            0,
        ),
        gop_stable_ticks: mux::mux2(logic::or3(is_hold, is_drop, is_reset_noop), 0, gop_stable_ticks),
        baseline_rtt_ms,
        ewma_loss_pct,
        measured_clean_bitrate_bps,
        estimated_ceiling_bps: est_ceiling,
        last_loss_attribution: loss_attribution,
        last_diagnosis: diagnosis.clone(),
    };
    let action = mux::priority_mux(
        [(is_drop, "congestion"), (is_recover, "recover-or-gop")],
        "none",
    )
    .to_string();
    let history_kind = mux::mux2_lazy(
        is_drop,
        (),
        |_| Some("congestion".to_string()),
        |_| mux::mux2_lazy(is_recover, (), |_| gop_history_kind, |_| None),
    );
    let history_message = mux::mux2_lazy(
        is_drop,
        (),
        |_| {
            Some(format!(
                "{diagnosis} → 温和调整 {lower_fps}fps · {:.1}Mbps · GOP {dropped_gop}s",
                dropped_bitrate / 1_000_000.0
            ))
        },
        |_| mux::mux2_lazy(is_recover, (), |_| gop_history_msg, |_| None),
    );
    Ok(RemoteWindowAbrStepResult {
        state: next_state,
        action,
        next_bitrate_bps: mux::priority_mux(
            [(is_drop, dropped_bitrate), (is_recover, raised_bitrate)],
            current_bitrate,
        ),
        next_fps: mux::priority_mux([(is_drop, lower_fps), (is_recover, raised_fps)], current_fps),
        next_gop_sec: mux::priority_mux(
            [(is_drop, dropped_gop), (logic::or(is_hold, is_reset_noop), current_gop)],
            next_gop,
        ),
        loss_attribution,
        diagnosis,
        history_kind,
        history_message,
    })
}

// ---------------------------------------------------------------------------
// 8. Adaptive ABR Ceiling Policy Table
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum AbrPathKind {
    Lan,
    P2p,
    Relay,
    Unknown,
}

#[derive(Debug, Clone, Copy)]
pub struct AdaptiveCeilingRule {
    pub path_kind: AbrPathKind,
    pub high_res_4k: Option<bool>,
    pub game_mode: Option<bool>,
    pub max_ceiling_bitrate_bps: u64,
    pub max_ceiling_fps: u32,
}

// @table:decisions id=zterm_network.client_adaptive_ceiling_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_ADAPTIVE_CEILING_RULES: &[AdaptiveCeilingRule] = &[
    AdaptiveCeilingRule { path_kind: AbrPathKind::Lan, high_res_4k: Some(true), game_mode: None, max_ceiling_bitrate_bps: 80_000_000, max_ceiling_fps: 90 },
    AdaptiveCeilingRule { path_kind: AbrPathKind::Lan, high_res_4k: Some(false), game_mode: Some(true), max_ceiling_bitrate_bps: 80_000_000, max_ceiling_fps: 144 },
    AdaptiveCeilingRule { path_kind: AbrPathKind::Lan, high_res_4k: Some(false), game_mode: Some(false), max_ceiling_bitrate_bps: 80_000_000, max_ceiling_fps: 120 },
    AdaptiveCeilingRule { path_kind: AbrPathKind::P2p, high_res_4k: None, game_mode: None, max_ceiling_bitrate_bps: 35_000_000, max_ceiling_fps: 90 },
    AdaptiveCeilingRule { path_kind: AbrPathKind::Unknown, high_res_4k: None, game_mode: None, max_ceiling_bitrate_bps: 35_000_000, max_ceiling_fps: 90 },
    AdaptiveCeilingRule { path_kind: AbrPathKind::Relay, high_res_4k: None, game_mode: None, max_ceiling_bitrate_bps: 12_000_000, max_ceiling_fps: 60 },
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdaptiveCeilingOutput {
    pub max_ceiling_bitrate_bps: u64,
    pub max_ceiling_fps: u32,
}

pub fn resolve_adaptive_abr_ceiling_policy(
    path_kind: AbrPathKind,
    high_res_4k: bool,
    game_mode: bool,
) -> Result<AdaptiveCeilingOutput, String> {
    lut::pla_unique(
        CLIENT_ADAPTIVE_CEILING_RULES,
        |r| {
            logic::and3(
                cmp::eq(r.path_kind, path_kind),
                r.high_res_4k.is_none_or(|e| cmp::eq(e, high_res_4k)),
                r.game_mode.is_none_or(|e| cmp::eq(e, game_mode)),
            )
        },
        |r| {
            Ok(AdaptiveCeilingOutput {
                max_ceiling_bitrate_bps: r.max_ceiling_bitrate_bps,
                max_ceiling_fps: r.max_ceiling_fps,
            })
        },
    )
    .map_err(str::to_string)
}

// ---------------------------------------------------------------------------
// 9. Honest Client Link Telemetry Circuit (downlink-only EMA)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ClientLinkTelemetryKind {
    Stalled,
    Congested,
    Degraded,
    Waiting,
    Healthy,
}

#[derive(Debug, Clone, Copy)]
pub struct ClientLinkTelemetryStatusRule {
    pub stalled: Option<bool>,
    pub high_loss: Option<bool>,
    pub mild_degraded: Option<bool>,
    pub waiting: Option<bool>,
    pub kind: ClientLinkTelemetryKind,
    pub attribution: AbrLossAttribution,
    pub status_label: &'static str,
}

// @table:decisions id=zterm_network.client_link_telemetry_status_rules object=ClientAbrPolicy module=zterm_network
pub const CLIENT_LINK_TELEMETRY_STATUS_RULES: &[ClientLinkTelemetryStatusRule] = &[
    ClientLinkTelemetryStatusRule { stalled: Some(true), high_loss: None, mild_degraded: None, waiting: None, kind: ClientLinkTelemetryKind::Stalled, attribution: AbrLossAttribution::RouteDegraded, status_label: "画面停滞" },
    ClientLinkTelemetryStatusRule { stalled: Some(false), high_loss: Some(true), mild_degraded: None, waiting: None, kind: ClientLinkTelemetryKind::Congested, attribution: AbrLossAttribution::BitrateOvershoot, status_label: "拥塞丢包" },
    ClientLinkTelemetryStatusRule { stalled: Some(false), high_loss: Some(false), mild_degraded: Some(true), waiting: None, kind: ClientLinkTelemetryKind::Degraded, attribution: AbrLossAttribution::RouteDegraded, status_label: "轻度波动" },
    ClientLinkTelemetryStatusRule { stalled: Some(false), high_loss: Some(false), mild_degraded: Some(false), waiting: Some(true), kind: ClientLinkTelemetryKind::Waiting, attribution: AbrLossAttribution::Healthy, status_label: "等待画面" },
    ClientLinkTelemetryStatusRule { stalled: Some(false), high_loss: Some(false), mild_degraded: Some(false), waiting: Some(false), kind: ClientLinkTelemetryKind::Healthy, attribution: AbrLossAttribution::Healthy, status_label: "链路健康" },
];

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientLinkTelemetryState {
    pub baseline_rtt_ms: Option<f64>,
    pub measured_clean_bitrate_bps: Option<f64>,
    pub last_attribution: AbrLossAttribution,
    pub last_status_label: String,
    pub last_diagnosis: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientLinkTelemetryInput {
    pub downlink_bps: f64,
    pub packet_loss_pct: f64,
    #[serde(default)]
    pub rtt_ms: Option<f64>,
    #[serde(default)]
    pub decoded_fps: Option<f64>,
    pub decoder_stalled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientLinkTelemetryResult {
    pub state: ClientLinkTelemetryState,
    pub kind: ClientLinkTelemetryKind,
    pub attribution: AbrLossAttribution,
    pub status_label: String,
    pub diagnosis: String,
}

pub fn evaluate_client_link_telemetry(
    prev: &ClientLinkTelemetryState,
    input: ClientLinkTelemetryInput,
) -> Result<ClientLinkTelemetryResult, String> {
    let safe_down = mux::mux2(
        input.downlink_bps.is_finite(),
        input.downlink_bps.round().max(0.0),
        0.0,
    );
    let clamped_loss = mux::mux2(
        input.packet_loss_pct.is_finite(),
        input.packet_loss_pct.max(0.0),
        0.0,
    );
    let baseline_rtt_ms = update_baseline_rtt_ms(prev.baseline_rtt_ms, input.rtt_ms);
    let rtt_spike = is_baseline_relative_rtt_spike(input.rtt_ms, baseline_rtt_ms);
    let stalled = logic::or(
        input.decoder_stalled,
        logic::and(
            cmp::eq(input.decoded_fps, Some(0.0)),
            logic::or(cmp::gt(safe_down, 0.0), cmp::gt(clamped_loss, 0.0)),
        ),
    );
    let high_loss = cmp::ge(clamped_loss, 5.0);
    let mild_degraded = logic::or(cmp::gt(clamped_loss, 0.0), rtt_spike);
    let waiting = logic::and(cmp::le(safe_down, 0.0), cmp::eq(input.decoded_fps.unwrap_or(0.0), 0.0));
    let row = lut::pla_unique(
        CLIENT_LINK_TELEMETRY_STATUS_RULES,
        |r| {
            logic::and4(
                r.stalled.is_none_or(|e| cmp::eq(e, stalled)),
                r.high_loss.is_none_or(|e| cmp::eq(e, high_loss)),
                r.mild_degraded.is_none_or(|e| cmp::eq(e, mild_degraded)),
                r.waiting.is_none_or(|e| cmp::eq(e, waiting)),
            )
        },
        |r| Ok(*r),
    )
    .map_err(str::to_string)?;
    let fps_healthy = input
        .decoded_fps
        .is_none_or(|f| logic::or(logic::not(f.is_finite()), cmp::ge(f, 5.0)));
    let update_clean = logic::and3(
        cmp::eq(row.kind, ClientLinkTelemetryKind::Healthy),
        cmp::gt(safe_down, 100_000.0),
        fps_healthy,
    );
    let measured_clean_bitrate_bps = mux::mux2_lazy(update_clean, (), |_| Some( {
            prev.measured_clean_bitrate_bps
                .map(|p| (p * 0.9 + safe_down * 0.1).round())
                .unwrap_or(safe_down)
        }), |_| None)
        .or(prev.measured_clean_bitrate_bps);
    let down_mbps = format!("{:.1}", safe_down / 1_000_000.0);
    let clean_mbps = measured_clean_bitrate_bps
        .map(|c| format!("{:.1}", c / 1_000_000.0))
        .unwrap_or("--".to_string());
    let rtt_str = format_opt_num(input.rtt_ms);
    let diagnoses = [
        "收到数据但解码帧率为 0 fps，等待关键帧/降码率恢复".to_string(),
        format!("丢包 {clamped_loss}% · 实际下行 {down_mbps}Mbps，等待服务端降码率"),
        format!("丢包 {clamped_loss}% / RTT {rtt_str}ms · 实际下行 {down_mbps}Mbps"),
        "等待首帧视频数据".to_string(),
        format!("链路稳定 (实际 {down_mbps}Mbps，稳定均值 {clean_mbps}Mbps，RTT {rtt_str}ms)"),
    ];
    let diagnosis = diagnoses[row.kind as usize].clone();
    let state = ClientLinkTelemetryState {
        baseline_rtt_ms,
        measured_clean_bitrate_bps,
        last_attribution: row.attribution,
        last_status_label: row.status_label.to_string(),
        last_diagnosis: diagnosis.clone(),
    };
    Ok(ClientLinkTelemetryResult {
        state,
        kind: row.kind,
        attribution: row.attribution,
        status_label: row.status_label.to_string(),
        diagnosis,
    })
}
