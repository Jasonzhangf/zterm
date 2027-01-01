// @chip:circuit-pure
use pipeline_runtime::operators::{
    arith,
    budget::TierRow,
    lut::{self, RangeBucketRow},
    timer::RetryBackoffRow,
};
use zterm_v3_l0::{
    rate_ladder::{step_rate_ladder, LadderBudgetTable, LadderTickIn},
    route_rank::{pick_best_candidate, RouteCandidateIn, RoutePickOut, RouteScorePolicyTable},
};

pub const ABR_CONTROL_CHIP_ID: &str = "l1.remote_window.abr_ladder";

pub const ABR_BITRATE_LADDER_KBPS: &[u32] = &[500, 1_000, 2_000, 4_000, 8_000];

// @table:decisions id=zterm_v3_l1_remote_window.abr_quality_tiers hit=unique
pub const ABR_TIER_ROWS: &[TierRow<u8>] = &[
    TierRow { min_metric: 0, max_metric: Some(150), tier: 0 },
    TierRow { min_metric: 151, max_metric: Some(500), tier: 1 },
    TierRow { min_metric: 501, max_metric: None, tier: 2 },
];

// @table:decisions id=zterm_v3_l1_remote_window.abr_recovery_backoff hit=unique
pub const ABR_BACKOFF_ROWS: &[RetryBackoffRow<u8>] = &[
    RetryBackoffRow {
        min_attempt: 1,
        max_attempt: Some(2),
        action: 1,
        base_delay_ms: 250,
        multiplier_num: 2,
        multiplier_den: 1,
        max_delay_ms: 2_000,
    },
    RetryBackoffRow {
        min_attempt: 3,
        max_attempt: None,
        action: 2,
        base_delay_ms: 1_000,
        multiplier_num: 2,
        multiplier_den: 1,
        max_delay_ms: 8_000,
    },
];

// @table:decisions id=zterm_v3_l1_remote_window.abr_fps_by_tier hit=unique
pub const ABR_FPS_BY_TIER: &[(u8, u16)] = &[(0, 60), (1, 30), (2, 15)];

// @table:decisions id=zterm_v3_l1_remote_window.abr_path_cost_buckets hit=unique
pub const ABR_COST_BUCKETS: &[RangeBucketRow<u64, u8>] = &[
    RangeBucketRow { min_incl: None, max_excl: Some(30), out: 0 },
    RangeBucketRow { min_incl: Some(30), max_excl: Some(100), out: 1 },
    RangeBucketRow { min_incl: Some(100), max_excl: None, out: 2 },
];

#[derive(Debug, Clone, Copy)]
pub struct AbrControlPolicy<'a> {
    pub ladder: LadderBudgetTable<'a>,
    pub route_score: RouteScorePolicyTable<'a>,
    pub fps_by_tier: &'a [(u8, u16)],
    pub default_fps: u16,
}

pub const DEFAULT_ABR_CONTROL_POLICY: AbrControlPolicy<'static> = AbrControlPolicy {
    ladder: LadderBudgetTable {
        ladder: ABR_BITRATE_LADDER_KBPS,
        backoff_rows: ABR_BACKOFF_ROWS,
        tier_rows: ABR_TIER_ROWS,
        cooldown_ms: 1_000,
        debounce_hold_ms: 300,
        down_steps: 1,
        floor_value: 500,
        ceiling_value: 8_000,
    },
    route_score: RouteScorePolicyTable {
        cost_buckets: ABR_COST_BUCKETS,
        ema_prev_weight: 3,
        ema_total_weight: 4,
        max_cost_limit: 2_000,
        prefer_highest_weight: false,
    },
    fps_by_tier: ABR_FPS_BY_TIER,
    default_fps: 30,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AbrTickIn {
    pub last_fired_ms: Option<u64>,
    pub debounce_since_ms: Option<u64>,
    pub prev_rtt_ms: Option<u64>,
    pub now_ms: u64,
    pub sample_rtt_ms: u64,
    pub current_bitrate_kbps: u32,
    pub packet_loss_bp: u32,
    pub attempt: u32,
    pub pressure_active: bool,
    pub recovery_ready: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AbrTickOut {
    pub next_debounce_since_ms: Option<u64>,
    pub retry_delay_ms: u64,
    pub smoothed_rtt_ms: u64,
    pub next_bitrate_kbps: u32,
    pub target_fps: u16,
    pub tier_code: u8,
    pub rtt_bucket: u8,
    pub cooldown_open: bool,
    pub debounced_trigger: bool,
}

const _: () = assert!(core::mem::size_of::<AbrTickIn>() <= 128);
const _: () = assert!(core::mem::size_of::<AbrTickOut>() <= 128);

pub fn step_abr_control(
    policy: &AbrControlPolicy<'_>,
    input: AbrTickIn,
) -> Result<AbrTickOut, &'static str> {
    let tick = step_rate_ladder(
        &policy.ladder,
        LadderTickIn {
            last_fired_ms: input.last_fired_ms,
            debounce_since_ms: input.debounce_since_ms,
            now_ms: input.now_ms,
            current_level: input.current_bitrate_kbps,
            metric: input.packet_loss_bp,
            attempt: input.attempt,
            pressure_active: input.pressure_active,
            recovery_ready: input.recovery_ready,
        },
    )?;
    let target_fps = lut::lookup_value(policy.fps_by_tier, &tick.tier_code)?
        .unwrap_or(policy.default_fps);
    let smoothed_rtt_ms = arith::ema_u64(
        input.prev_rtt_ms,
        input.sample_rtt_ms,
        policy.route_score.ema_prev_weight,
        policy.route_score.ema_total_weight,
    );
    let rtt_bucket = lut::range_bucket_lut(policy.route_score.cost_buckets, smoothed_rtt_ms)?;
    Ok(AbrTickOut {
        next_debounce_since_ms: tick.next_debounce_since_ms,
        retry_delay_ms: tick.retry_delay_ms,
        smoothed_rtt_ms,
        next_bitrate_kbps: tick.next_level,
        target_fps,
        tier_code: tick.tier_code,
        rtt_bucket,
        cooldown_open: tick.cooldown_open,
        debounced_trigger: tick.debounced_trigger,
    })
}

pub fn pick_stream_path(
    policy: &AbrControlPolicy<'_>,
    candidates: &[RouteCandidateIn],
) -> Result<RoutePickOut, &'static str> {
    pick_best_candidate(&policy.route_score, candidates)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn abr_steps_down_on_debounced_pressure_and_ranks_paths() {
        let tick = AbrTickIn {
            last_fired_ms: Some(1_000),
            debounce_since_ms: Some(2_000),
            prev_rtt_ms: Some(20),
            now_ms: 2_500,
            sample_rtt_ms: 60,
            current_bitrate_kbps: 4_000,
            packet_loss_bp: 300,
            attempt: 1,
            pressure_active: true,
            recovery_ready: false,
        };
        let out = step_abr_control(&DEFAULT_ABR_CONTROL_POLICY, tick).unwrap();
        assert_eq!(out.next_bitrate_kbps, 2_000);
        assert_eq!((out.tier_code, out.target_fps, out.smoothed_rtt_ms, out.rtt_bucket), (1, 30, 30, 1));

        let paths = [
            RouteCandidateIn {
                prev_cost: Some(20),
                sample_cost: 20,
                weight_score: 10,
                candidate_id: 1,
                tier_order: 1,
                enabled: true,
            },
            RouteCandidateIn {
                prev_cost: Some(120),
                sample_cost: 120,
                weight_score: 90,
                candidate_id: 2,
                tier_order: 1,
                enabled: true,
            },
        ];
        assert_eq!(pick_stream_path(&DEFAULT_ABR_CONTROL_POLICY, &paths).unwrap().selected_id, 1);
    }

    #[test]
    fn table_swap_mutates_abr_fps_and_step_depth() {
        const ALT_FPS: &[(u8, u16)] = &[(0, 120), (1, 24), (2, 10)];
        let alt_policy = AbrControlPolicy {
            ladder: LadderBudgetTable {
                down_steps: 2,
                ..DEFAULT_ABR_CONTROL_POLICY.ladder
            },
            fps_by_tier: ALT_FPS,
            ..DEFAULT_ABR_CONTROL_POLICY
        };
        let tick = AbrTickIn {
            last_fired_ms: Some(0),
            debounce_since_ms: Some(1_000),
            prev_rtt_ms: Some(10),
            now_ms: 2_000,
            sample_rtt_ms: 10,
            current_bitrate_kbps: 4_000,
            packet_loss_bp: 300,
            attempt: 1,
            pressure_active: true,
            recovery_ready: false,
        };
        let out = step_abr_control(&alt_policy, tick).unwrap();
        assert_eq!((out.next_bitrate_kbps, out.target_fps), (1_000, 24));
    }
}
