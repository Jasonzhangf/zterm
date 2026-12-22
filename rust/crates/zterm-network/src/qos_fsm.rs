// @chip:circuit-pure
//! Pure zero-IO gate-level + table-driven FSM operator for VideoQoS congestion & recovery.
//! Zero handwritten `if` / `match`: every guard and register update uses
//! `pipeline_runtime::operators` (`logic`, `cmp`, `mux`, `arith`).

use appsdk_table_engine::{authorize, find_rule};
use pipeline_runtime::operators::{arith, cmp, logic, mux};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoQosState {
    Clean,
    ModerateObserving,
    ModerateTrimmed,
    SevereCut,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum VideoQosOp {
    RampUp,
    TrimModerate,
    CutSevere,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnabledVideoQosOp {
    pub op: VideoQosOp,
    pub enabled: bool,
    pub reason: Option<&'static str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoQosMemory {
    pub state: VideoQosState,
    pub moderate_streak: u8,
    pub clean_streak: u8,
    pub last_change_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoQosSample {
    pub loss_pct: u8,
    pub jitter_ms: u32,
    pub now_ms: u64,
    pub below_ceiling: bool,
    pub queue_overflow_recent: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoQosPlan {
    pub next_memory: VideoQosMemory,
    pub action: Option<VideoQosOp>,
    pub reason: &'static str,
}

#[derive(Debug, Clone, Copy)]
pub struct VideoQosTransitionSpecRow {
    streak: Streak,
    pub from: VideoQosState,
    pub op: Option<VideoQosOp>,
    pub guard: fn(&VideoQosMemory, VideoQosSample) -> bool,
    pub to: VideoQosState,
    pub emit: &'static str,
}

pub const QOS_COOLDOWN_MS: u64 = 3_000;
pub const SEVERE_CUT_COOLDOWN_MS: u64 = 2_500;
pub const RAMP_MAX_JITTER_MS: u32 = 250;
pub const MODERATE_STREAK_THRESHOLD: u8 = 3;

use VideoQosState::{Clean, ModerateObserving, ModerateTrimmed, SevereCut};

fn cooldown_elapsed(m: &VideoQosMemory, now_ms: u64) -> bool {
    cmp::elapsed_ge(now_ms, m.last_change_ms, QOS_COOLDOWN_MS)
}

fn severe_cooldown_elapsed(m: &VideoQosMemory, now_ms: u64) -> bool {
    cmp::elapsed_ge(now_ms, m.last_change_ms, SEVERE_CUT_COOLDOWN_MS)
}

fn can_ramp(m: &VideoQosMemory, now_ms: u64) -> bool {
    cooldown_elapsed(m, now_ms)
}

fn can_ramp_sample(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    logic::and4(
        cooldown_elapsed(m, s.now_ms),
        logic::or(cmp::ne(m.state, Clean), s.below_ceiling),
        cmp::lt(s.jitter_ms, RAMP_MAX_JITTER_MS),
        logic::not(s.queue_overflow_recent),
    )
}

fn can_trim(m: &VideoQosMemory, now_ms: u64) -> bool {
    logic::and(
        cmp::ge(m.moderate_streak, MODERATE_STREAK_THRESHOLD),
        cooldown_elapsed(m, now_ms),
    )
}

fn trim_after_sample(m: &VideoQosMemory, sample: VideoQosSample) -> bool {
    can_trim(
        &VideoQosMemory {
            moderate_streak: m.moderate_streak.saturating_add(1),
            ..*m
        },
        sample.now_ms,
    )
}

const MODERATE_START: u8 = 3;
const MODERATE_END: u8 = 8;

fn severe_loss_ready(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    logic::and(
        cmp::ge(s.loss_pct, MODERATE_END),
        logic::or(
            cmp::ne(m.state, SevereCut),
            severe_cooldown_elapsed(m, s.now_ms),
        ),
    )
}
fn severe_loss_cooling(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    logic::and3(
        cmp::ge(s.loss_pct, MODERATE_END),
        cmp::eq(m.state, SevereCut),
        logic::not(severe_cooldown_elapsed(m, s.now_ms)),
    )
}
fn is_moderate_sample(s: VideoQosSample) -> bool {
    cmp::in_range_half_open(s.loss_pct, MODERATE_START, MODERATE_END)
}
fn confirmed_moderate(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    logic::and(is_moderate_sample(s), trim_after_sample(m, s))
}
fn observing_moderate(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    logic::and(is_moderate_sample(s), logic::not(trim_after_sample(m, s)))
}
fn clean_ramp(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    logic::and3(
        cmp::lt(s.loss_pct, MODERATE_START),
        logic::not(s.queue_overflow_recent),
        can_ramp_sample(m, s),
    )
}
fn steady_clean(m: &VideoQosMemory, s: VideoQosSample) -> bool {
    logic::and(
        cmp::lt(s.loss_pct, MODERATE_START),
        logic::not(can_ramp_sample(m, s)),
    )
}

use VideoQosTransitionSpecRow as Row;
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Streak {
    Reset,
    Moderate,
    Clean,
}
type Effect = (Option<VideoQosOp>, &'static str, Streak);
const CUT: Effect = (
    Some(VideoQosOp::CutSevere),
    "severe-loss-cut",
    Streak::Reset,
);
const SEVERE_HOLD: Effect = (None, "severe-loss-cooldown", Streak::Reset);
const TRIM: Effect = (
    Some(VideoQosOp::TrimModerate),
    "confirmed-moderate-loss",
    Streak::Reset,
);
const OBSERVE: Effect = (None, "observing-moderate-loss", Streak::Moderate);
const RAMP: Effect = (Some(VideoQosOp::RampUp), "clean-link-ramp", Streak::Clean);
const STEADY: Effect = (None, "steady-clean", Streak::Clean);

impl Row {
    const fn new(
        from: VideoQosState,
        effect: Effect,
        guard: fn(&VideoQosMemory, VideoQosSample) -> bool,
        to: VideoQosState,
    ) -> Self {
        Self {
            from,
            op: effect.0,
            guard,
            to,
            emit: effect.1,
            streak: effect.2,
        }
    }
}

// @table:transitions object=VideoQos module=zterm_network initial=Clean
pub const VIDEO_QOS_TRANSITION_SPEC: &[VideoQosTransitionSpecRow] = &[
    Row::new(Clean, CUT, severe_loss_ready, SevereCut),
    Row::new(Clean, TRIM, confirmed_moderate, ModerateTrimmed),
    Row::new(Clean, OBSERVE, observing_moderate, ModerateObserving),
    Row::new(Clean, RAMP, clean_ramp, Clean),
    Row::new(Clean, STEADY, steady_clean, Clean),
    Row::new(ModerateObserving, CUT, severe_loss_ready, SevereCut),
    Row::new(ModerateObserving, TRIM, confirmed_moderate, ModerateTrimmed),
    Row::new(
        ModerateObserving,
        OBSERVE,
        observing_moderate,
        ModerateObserving,
    ),
    Row::new(ModerateObserving, RAMP, clean_ramp, Clean),
    Row::new(ModerateObserving, STEADY, steady_clean, ModerateObserving),
    Row::new(ModerateTrimmed, CUT, severe_loss_ready, SevereCut),
    Row::new(ModerateTrimmed, TRIM, confirmed_moderate, ModerateTrimmed),
    Row::new(
        ModerateTrimmed,
        OBSERVE,
        observing_moderate,
        ModerateObserving,
    ),
    Row::new(ModerateTrimmed, RAMP, clean_ramp, Clean),
    Row::new(ModerateTrimmed, STEADY, steady_clean, ModerateTrimmed),
    Row::new(SevereCut, CUT, severe_loss_ready, SevereCut),
    Row::new(SevereCut, SEVERE_HOLD, severe_loss_cooling, SevereCut),
    Row::new(SevereCut, TRIM, confirmed_moderate, ModerateTrimmed),
    Row::new(SevereCut, OBSERVE, observing_moderate, ModerateObserving),
    Row::new(SevereCut, RAMP, clean_ramp, Clean),
    Row::new(SevereCut, STEADY, steady_clean, SevereCut),
];

struct Permission {
    op: VideoQosOp,
    allowed: fn(&VideoQosMemory, u64) -> bool,
    denied: &'static str,
}

fn severe_cut_allowed(m: &VideoQosMemory, now_ms: u64) -> bool {
    logic::or(cmp::ne(m.state, SevereCut), severe_cooldown_elapsed(m, now_ms))
}

const PERMISSIONS: [Permission; 3] = [
    Permission {
        op: VideoQosOp::RampUp,
        allowed: can_ramp,
        denied: "cooldown active or already Clean",
    },
    Permission {
        op: VideoQosOp::TrimModerate,
        allowed: can_trim,
        denied: "sustained moderate streak < 3 or cooldown active",
    },
    Permission {
        op: VideoQosOp::CutSevere,
        allowed: severe_cut_allowed,
        denied: "severe cut cooldown active",
    },
];

impl VideoQosMemory {
    pub fn initial(now_ms: u64) -> Self {
        Self {
            state: Clean,
            moderate_streak: 0,
            clean_streak: 0,
            last_change_ms: now_ms,
        }
    }
}

pub fn enabled_qos_operations(memory: VideoQosMemory, now_ms: u64) -> [EnabledVideoQosOp; 3] {
    PERMISSIONS.each_ref().map(|permission| {
        let reason = authorize(
            &PERMISSIONS,
            |row| cmp::eq(row.op, permission.op),
            |row| (row.allowed)(&memory, now_ms),
            permission.denied,
            |_| Ok(()),
        )
        .err();
        EnabledVideoQosOp {
            op: permission.op,
            enabled: cmp::is_none(&reason),
            reason,
        }
    })
}

pub fn evaluate_sample(
    rows: &[VideoQosTransitionSpecRow],
    memory: VideoQosMemory,
    sample: VideoQosSample,
) -> Result<VideoQosPlan, &'static str> {
    let row = find_rule(rows, |r| {
        logic::and(cmp::eq(r.from, memory.state), (r.guard)(&memory, sample))
    })?
    .ok_or("unhandled-qos-sample")?;
    let last_change_ms = mux::mux2(cmp::is_some(&row.op), sample.now_ms, memory.last_change_ms);
    let is_mod = cmp::eq(row.streak, Streak::Moderate);
    let is_clean = cmp::eq(row.streak, Streak::Clean);
    let moderate_streak = arith::streak_step(memory.moderate_streak, is_mod, logic::not(is_mod));
    let clean_streak = arith::streak_step(memory.clean_streak, is_clean, logic::not(is_clean));
    Ok(VideoQosPlan {
        next_memory: VideoQosMemory {
            state: row.to,
            moderate_streak,
            clean_streak,
            last_change_ms,
        },
        action: row.op,
        reason: row.emit,
    })
}

pub fn apply_qos_sample(memory: VideoQosMemory, sample: VideoQosSample) -> VideoQosPlan {
    let evaluation = evaluate_sample(VIDEO_QOS_TRANSITION_SPEC, memory, sample);
    let ok = evaluation.is_ok();
    let rejected_reason = evaluation.as_ref().err().cloned().unwrap_or_default();
    let plan = evaluation.ok();
    mux::mux2_owned(
        ok,
        plan.unwrap_or(VideoQosPlan {
            next_memory: memory,
            action: None,
            reason: rejected_reason.clone(),
        }),
        VideoQosPlan {
            next_memory: memory,
            action: None,
            reason: rejected_reason,
        },
    )
}
