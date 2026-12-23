# Network Policy Scenarios, FSM Selection, Lock Contract & Debug Protocol

Status: Active (locked baseline `2026-12-23.2`, SHA-256 `f441a4b44dec2d12263e9981c94716ed3ed9deeedf4b01c0f6fda57ca3e4b2ea`; prior baseline `2026-12-23.1` / `2304bb0da5ae`).
Owner: `rust/crates/zterm-network` (standalone, zero-IO, chip-compiled Rust crate).

## 1. Why This Exists

Earlier streaming regressions came from scattered, handwritten branching across `capture_vt.swift`, `zterm-capture-vt`, `zterm-webrtc`, and `zterm-media-rs`. Changing one parameter for one scenario silently broke another (for example, raising the Relay pacer floor to 1.5 Mbps crushed 500 kbps mobile streams; cutting `LatestFrameSlot` to 4 frames caused overflow/PLI death loops even on 35.95 Mbps / 0% loss Direct Tailscale).

All network connection and streaming policy selection now lives in `rust/crates/zterm-network`:
- Zero dependency on `webrtc`, `tokio`, OS APIs, or UI shells.
- Every discrete policy decision and scenario transition runs via `appsdk-table-engine` inside `#[compile_chips(typed)]` + `StaticChain::bind_chips`.
- Zero handwritten `if/match` policy selection in callers.

## 2. Canonical Scenarios (`S1`–`S6`) & FSM Transition Table

Scenario selection is a single wired composite operator `net.scenario.fsm_select` (`rust/crates/zterm-network/src/scenario.rs`):
`classify_network_path (L0)` -> `transition_scenario_fsm (@table:transitions)` -> `select_scenario_policy_bundle (@table:decisions)`.

| Scenario ID | Path / Topology | Policy Bundle | Key Behavior |
| --- | --- | --- | --- |
| `S1_LAN_SINGLE_FULLSCREEN` | Same-subnet RFC1918 LAN direct, unshared (or explicit LAN primary) | `bundle.s1.lan_low_latency` | Pacer bypass, startup 60 fps / 12–16 Mbps, LAN QP 28–38, `clean_ticks = 2` |
| `S2_WAN_DIRECT_FULLSCREEN` | Public P2P or Tailscale Direct, single fullscreen | `bundle.s2.wan_direct_short_vt` | 0.25s VT window, 0.20s compact IDR (`<= 85 KB`), pacer floor 1 Mbps / 32 KB burst / 3 ms quantum, `clean_ticks = 6` (+12%) |
| `S3_WAN_SHARED_WITH_LAN` | Shared encoder serving LAN + WAN concurrently | `bundle.s3.wan_leads_shared` | Conflict op: `WAN_LEADS_LAN_YIELDS` unless `explicit_lan_primary = true` (`EXPLICIT_LAN_PRIMARY_LEADS`) |
| `S4_WAN_MULTI_APP_ATLAS` | WAN direct multi-app composite atlas | `bundle.s4.wan_atlas_compact` | 0.25s VT window, atlas floor `44 KB`, compact IDR `<= 85 KB` |
| `S5_RELAY_MOBILE_ATLAS` | TURN Relay or mobile peer-relay (incl. non-Wi-Fi mobile) | `bundle.s5.relay_conservative` | Pacer floor `650 kbps` / `16 KB` burst, startup 24 fps / 1.5 Mbps, atlas floor `44 KB`, `clean_ticks = 8` (+10%) |
| `S6_DEGRADED_RECOVERY` | Any active scenario with sustained loss >= 20% | `bundle.s6.degraded_compact_idr` | Compact recovery IDR (`<= 2 Mbps`, 0.20s, `28–85 KB`, `max_qp = 51`), `MAX_QUEUED_FRAMES >= 16`, returns to target scenario on `RECOVERED_CLEAN` |

## 3. Declarative Chip-to-Chip Wiring (`NETWORK_CHIP_WIRING_TABLE`)

- `classify_network_path` -> `transition_scenario_fsm` (`scenario_path_classified`, circuit `net.scenario.fsm_select`)
- `transition_scenario_fsm` -> `select_scenario_policy_bundle` (`scenario_transitioned`, circuit `net.scenario.fsm_select`)
- `classify_network_path` -> `select_pacer_policy` (`pacer_path`, circuit `net.pacer.policy`)
- `select_pacer_policy` -> `compute_pacer_bps` (`pacer_policy`, circuit `net.pacer.policy`)
- `classify_ice_candidate` -> `schedule_ice_candidate` (`ice_candidate_kind`, circuit `net.ice.schedule`)
- `route_transition_request` -> `evaluate_route_transition` (`route_transition_decision`, circuit `net.route.transition`)
- `classify_network_path` -> `decide_initial_encode_cap` (`initial_cap_path`, circuit `net.qos.initial_encode_cap`)
- `classify_probe_facts` -> `decide_probe_streak` -> `decide_probe_axes` -> `compute_probed_ceiling` (circuit `net.qos.ceiling_probe`)
- `sense_pli_signals` -> `decide_pli_recovery_plan` (`pli_recovery_sensed`, circuit `net.qos.pli_recovery`)
- `qos_sense_signals` -> `qos_probe_ceiling` -> `qos_bounds_and_relax` -> `qos_fsm_step` -> `qos_compute_action` -> `qos_commit_register` (6-chip synchronous register-tick circuit `net.qos.tick`)

### Zero-Handwritten-Branch Gate & Global Base Operators (Wave 2 Sample Project)

All 7 pure policy circuit files in `rust/crates/zterm-network/src/` (`scenario.rs`, `route_fsm.rs`, `ice_policy.rs`, `pacer_policy.rs`, `qos_tables.rs`, `qos_fsm.rs`, `qos_circuit.rs`) compose ONLY:
- Global AppSDK L0 base operators from `pipeline_runtime::ontology::operators` (`logic`, `mux`, `cmp`, `arith`, `lut`, landed in `Jasonzhangf/appsdk#239`).
- Declarative `@table:decisions` and `@table:transitions` tables evaluated via `appsdk-table-engine`.
- Compiled `#[compile_chips(typed)]` circuits with compact `<= 128` byte wire ports.

`rust/crates/zterm-webrtc` is now a thin IO shell (`qos_controller.rs` maps `Instant` <-> `u64 ms` and delegates 100% of RTCP QoS ticks to `zterm_network::tick_video_qos`). Both `zterm-network`'s `zero_branch_tests` and `scripts/check-repo-appsdk-governance.mjs` machine-enforce zero handwritten `if` / `match` branches across all 7 circuit files.

## 4. Locked Baseline & Override Config Contract

- Locked baseline: `rust/crates/zterm-network/policy-baseline.lock.json` (`locked: true`, `baseline_commit: "59658b28"`).
- Startup and unit tests verify canonical SHA-256 (`lock_sha256`) and all 5 floor invariants:
  1. `queue.max_queued_frames >= 16`
  2. `vt_rate.window_divisor_wan >= 4` (<= 250 ms) and `min_floor_wan_atlas <= 64_000`
  3. `vt_rate.compact_idr_window_ms <= 250` and `compact_idr_max_bytes <= 90_000`
  4. `pacer.relay_floor_bps <= 900_000` and `pacer.min_sleep_ms >= 2`
  5. `probe.wan_clean_ticks_required <= 12`, `ice.public_p2p_delay_ms == 0`, `ice.tailscale_delay_ms <= 1200`, `ice.tailscale_delay_ms < ice.relay_delay_ms`, and `ice.public_p2p_priority > ice.tailscale_host_priority`
- Optional controlled override file: `~/.zterm/network-policy.json` (or `ZTERM_NETWORK_POLICY_PATH`).
  - Must provide non-empty `override_reason`, non-empty `scenario_scope`, and satisfy all floor invariants (unless `allow_floor_override: true` is explicitly set for a deliberate experiment).
  - Any invalid or floor-violating override fails closed back to the locked baseline and reports `lockStatus = "OVERRIDE_REJECTED_FALLBACK_TO_LOCKED"` plus `rejectedReason` in `/api/status#networkPolicy`.

## 5. Mandatory 5-Step Debug & Policy Change Protocol

Before changing ANY network, ICE, pacer, VideoToolbox, queue, or QoS rule:

1. Read live evidence first: inspect `~/.zterm/logs/launchd-stdout.log` and `http://127.0.0.1:3334/api/status` (`networkPolicy` section). Record `prev_scenario`, `scenario`, `conflict_op`, `matched_rule`, `path_class`, `policy_lock`, `loss_pct`, `jitter_ms`, `cached_idr_bytes`, and `encoded queue overflow` count.
2. Match the live evidence against `S1`–`S6` above. Check whether the FSM selected the expected scenario and rule.
3. Explicitly check for coupling or conflict with every other scenario (especially `S1 + S2 -> S3`, `S1 + S5`, and shared `claw` Relay bandwidth).
4. Classify the issue as one of:
   - Bug inside an existing scenario's operator implementation.
   - Cross-scenario conflict (missing or wrong guard in `SCENARIO_FSM_TRANSITIONS`).
   - Brand-new scenario (`S7+`).
   Discuss the policy change with the user BEFORE editing the locked policy.
5. Apply approved changes ONLY via table rows / `policy-baseline.lock.json`, recompute `lock_sha256`, add regression tests covering both the fixed scenario and non-regression of `S1`–`S6`, never introduce handwritten `if/match` policy patches outside `zterm-network`.
