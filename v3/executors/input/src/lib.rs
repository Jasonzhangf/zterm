//! Pure native pointer/touch/IME input injection executor shell (`zterm-v3-exec-input`).
//!
//! Enforces:
//! - Exclusive target lease & monotonic fencing token validation via `guard_input_target_lease`.
//! - Normalized touch mapping from visible media DOM rect onto LIVE host window bounds
//!   (never cached/stale `windowBoundsTopLeftPx`) plus net IME delta `panY` and stable outer
//!   `paddingBottom` via `map_viewport_touch`.

use pipeline_runtime::operators::geometry::RectI32;
use serde::{Deserialize, Serialize};
use thiserror::Error;
use zterm_v3_l1_remote_window::{
    guard_input_target_lease, map_viewport_touch, InputLeasePolicy, InputTargetLeaseIn,
    ViewportGeometryPolicy, ViewportTouchIn, DEFAULT_INPUT_LEASE_POLICY,
    DEFAULT_VIEWPORT_GEOMETRY_POLICY,
};

#[derive(Debug, Error, Clone, PartialEq, Eq)]
pub enum InputExecError {
    #[error("input target lease denied (effective_gen={effective_generation}, bounds_fresh={bounds_fresh}, expired={expired})")]
    LeaseDenied {
        effective_generation: u64,
        bounds_fresh: bool,
        expired: bool,
    },
    #[error("viewport geometry rejected: {0}")]
    GeometryRejected(&'static str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostPointerInjection {
    pub target_window_id: u64,
    pub generation: u64,
    pub host_x_px: i32,
    pub host_y_px: i32,
    pub norm_x_bp: u32,
    pub norm_y_bp: u32,
    pub stable_padding_bottom_px: u32,
    pub next_pan_y_px: i32,
    pub net_ime_delta_px: i32,
}

#[derive(Debug, Clone, Copy)]
pub struct TouchDispatchParams {
    pub visible_media_rect: RectI32,
    pub live_window_bounds: RectI32,
    pub source_w: u32,
    pub source_h: u32,
    pub touch_x_px: i32,
    pub touch_y_px: i32,
    pub base_pan_y_px: i32,
    pub prev_ime_inset_px: u32,
    pub next_ime_inset_px: u32,
    pub outer_padding_bottom_px: u32,
    pub ime_visible: bool,
    pub live_bounds_fresh: bool,
}

/// Dumb PEP input injection executor fencing every OS event on live lease + bounds.
pub struct PointerInjectionShell {
    lease_policy: InputLeasePolicy,
    geometry_policy: ViewportGeometryPolicy,
    active_generation: u64,
    target_window_id: u64,
    granted_at_ms: u64,
    last_beat_ms: u64,
    miss_streak: u8,
}

impl PointerInjectionShell {
    pub fn new(target_window_id: u64, initial_generation: u64, now_mono_ms: u64) -> Self {
        Self {
            lease_policy: DEFAULT_INPUT_LEASE_POLICY,
            geometry_policy: DEFAULT_VIEWPORT_GEOMETRY_POLICY,
            active_generation: initial_generation,
            target_window_id,
            granted_at_ms: now_mono_ms,
            last_beat_ms: now_mono_ms,
            miss_streak: 0,
        }
    }

    pub fn renew_heartbeat(&mut self, caller_generation: u64, now_mono_ms: u64) -> bool {
        let check = guard_input_target_lease(
            &self.lease_policy,
            InputTargetLeaseIn {
                now_mono_ms,
                granted_at_ms: self.granted_at_ms,
                last_beat_ms: self.last_beat_ms,
                active_generation: self.active_generation,
                caller_generation,
                target_window_id: self.target_window_id,
                miss_streak: self.miss_streak,
                active: true,
                has_live_bounds: true,
            },
        );
        if check.admitted {
            self.last_beat_ms = now_mono_ms;
            self.miss_streak = 0;
        }
        check.admitted
    }

    pub fn advance_generation(&mut self, new_window_id: u64, next_generation: u64, now_mono_ms: u64) {
        if next_generation > self.active_generation {
            self.active_generation = next_generation;
            self.target_window_id = new_window_id;
            self.granted_at_ms = now_mono_ms;
            self.last_beat_ms = now_mono_ms;
            self.miss_streak = 0;
        }
    }

    pub fn dispatch_touch(
        &self,
        caller_generation: u64,
        now_mono_ms: u64,
        params: TouchDispatchParams,
    ) -> Result<HostPointerInjection, InputExecError> {
        let lease = guard_input_target_lease(
            &self.lease_policy,
            InputTargetLeaseIn {
                now_mono_ms,
                granted_at_ms: self.granted_at_ms,
                last_beat_ms: self.last_beat_ms,
                active_generation: self.active_generation,
                caller_generation,
                target_window_id: self.target_window_id,
                miss_streak: self.miss_streak,
                active: true,
                has_live_bounds: params.live_bounds_fresh,
            },
        );
        if !lease.admitted {
            return Err(InputExecError::LeaseDenied {
                effective_generation: lease.effective_generation,
                bounds_fresh: lease.bounds_fresh,
                expired: lease.expired,
            });
        }

        let mapped = map_viewport_touch(
            &self.geometry_policy,
            ViewportTouchIn {
                visible_media_rect: params.visible_media_rect,
                live_window_bounds: params.live_window_bounds,
                source_w: params.source_w,
                source_h: params.source_h,
                touch_x_px: params.touch_x_px,
                touch_y_px: params.touch_y_px,
                base_pan_y_px: params.base_pan_y_px,
                prev_ime_inset_px: params.prev_ime_inset_px,
                next_ime_inset_px: params.next_ime_inset_px,
                outer_padding_bottom_px: params.outer_padding_bottom_px,
                ime_visible: params.ime_visible,
                live_bounds_fresh: params.live_bounds_fresh,
            },
        )
        .map_err(InputExecError::GeometryRejected)?;

        Ok(HostPointerInjection {
            target_window_id: lease.target_window_id,
            generation: lease.effective_generation,
            host_x_px: mapped.host_x_px,
            host_y_px: mapped.host_y_px,
            norm_x_bp: mapped.norm_x_bp,
            norm_y_bp: mapped.norm_y_bp,
            stable_padding_bottom_px: mapped.stable_padding_bottom_px,
            next_pan_y_px: mapped.next_pan_y_px,
            net_ime_delta_px: mapped.net_ime_delta_px,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_normalized_touch_against_live_bounds_and_blocks_stale_lease() {
        let mut shell = PointerInjectionShell::new(9001, 4, 1_000);
        let base = TouchDispatchParams {
            visible_media_rect: RectI32 { x: 0, y: 0, w: 400, h: 200 },
            live_window_bounds: RectI32 { x: 100, y: 50, w: 800, h: 400 },
            source_w: 1_600,
            source_h: 800,
            touch_x_px: 200,
            touch_y_px: 100,
            base_pan_y_px: -10,
            prev_ime_inset_px: 100,
            next_ime_inset_px: 250,
            outer_padding_bottom_px: 24,
            ime_visible: true,
            live_bounds_fresh: true,
        };

        let injected = shell.dispatch_touch(4, 1_500, base).unwrap();
        assert_eq!((injected.host_x_px, injected.host_y_px), (499, 249));
        assert_eq!(injected.stable_padding_bottom_px, 24);
        assert_eq!((injected.net_ime_delta_px, injected.next_pan_y_px), (150, 140));

        // Moved window updates live bounds immediately without reusing cached origin.
        let moved = shell
            .dispatch_touch(
                4,
                1_600,
                TouchDispatchParams {
                    live_window_bounds: RectI32 { x: 300, y: 150, w: 800, h: 400 },
                    ..base
                },
            )
            .unwrap();
        assert_eq!((moved.host_x_px, moved.host_y_px), (699, 349));

        // Stale bounds or fenced generation fails closed.
        let stale_bounds = shell.dispatch_touch(
            4,
            1_700,
            TouchDispatchParams {
                live_bounds_fresh: false,
                ..base
            },
        );
        assert!(matches!(
            stale_bounds,
            Err(InputExecError::LeaseDenied { bounds_fresh: false, .. })
        ));

        shell.advance_generation(9002, 5, 1_800);
        let stale_gen = shell.dispatch_touch(4, 1_850, base);
        assert!(matches!(
            stale_gen,
            Err(InputExecError::LeaseDenied { effective_generation: 5, .. })
        ));
    }
}
