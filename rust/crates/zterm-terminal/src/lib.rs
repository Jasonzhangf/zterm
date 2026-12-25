//! `zterm-terminal`: standalone, zero-IO, chip-compiled terminal buffer policy crate.
//!
//! Pure terminal buffer planning, gap repair, pull-state matching, head state
//! resolution and foreground resume decisions. Zero dependency on DOM, timers,
//! Android, WebRTC, or OS APIs; exported to TypeScript through the zero-import
//! `terminal_wasm` example (`wasm32-unknown-unknown`).

pub mod frame_assembly;
pub mod terminal_planner;
pub mod reliable_input;

#[derive(Debug, Clone, Copy)]
pub struct TerminalChipWiringEdge {
    pub from_chip: &'static str,
    pub to_chip: &'static str,
    pub circuit: &'static str,
}

pub const TERMINAL_CHIP_WIRING: &[TerminalChipWiringEdge] = &[
    TerminalChipWiringEdge {
        from_chip: "terminal.prepare_gap_ranges",
        to_chip: "terminal.merge_sorted_gap_ranges",
        circuit: "terminal.gap.merge_ranges",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.clip_intersecting_ranges",
        to_chip: "terminal.filter_intersecting_ranges",
        circuit: "terminal.gap.intersect_ranges",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.normalize_window_inputs",
        to_chip: "terminal.compute_requested_window",
        circuit: "terminal.gap.requested_window",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.derive_pull_follow_facts",
        to_chip: "terminal.decide_should_pull_follow",
        circuit: "terminal.sync.should_pull",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.derive_catch_up_facts",
        to_chip: "terminal.decide_should_catch_up",
        circuit: "terminal.sync.should_catch_up",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.collect_visible_repair_ranges",
        to_chip: "terminal.merge_visible_repair_ranges",
        circuit: "terminal.repair.visible_ranges",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.build_tail_refresh_candidates",
        to_chip: "terminal.select_tail_refresh_window",
        circuit: "terminal.request.tail_window",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.collect_reading_missing_parts",
        to_chip: "terminal.concat_reading_missing_ranges",
        circuit: "terminal.request.reading_missing",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.normalize_repair_signature_ranges",
        to_chip: "terminal.serialize_repair_signature",
        circuit: "terminal.pull.repair_signature",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.normalize_satisfy_payload",
        to_chip: "terminal.decide_satisfies_pull_state",
        circuit: "terminal.pull.satisfies",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.normalize_pull_cover_request",
        to_chip: "terminal.decide_pull_state_covers_request",
        circuit: "terminal.pull.covers_request",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.normalize_pull_exact_request",
        to_chip: "terminal.decide_pull_state_matches_exact",
        circuit: "terminal.pull.matches_exact",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.resolve_head_inspect_bounds",
        to_chip: "terminal.evaluate_head_impossible_window",
        circuit: "terminal.head.inspect",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.prepare_authoritative_end_inputs",
        to_chip: "terminal.select_authoritative_end",
        circuit: "terminal.head.authoritative_end",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.prepare_local_window_values",
        to_chip: "terminal.decide_has_local_window",
        circuit: "terminal.head.has_local_window",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.derive_foreground_resume_facts",
        to_chip: "terminal.decide_foreground_resume",
        circuit: "terminal.foreground.resume",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.resolve_foreground_state_action",
        to_chip: "terminal.apply_foreground_state_action",
        circuit: "terminal.foreground.state",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.prepare_frame_assemble_request",
        to_chip: "terminal.decide_frame_assemble_action",
        circuit: "terminal.frame.assemble",
    },
    TerminalChipWiringEdge {
        from_chip: "terminal.prepare_frame_expire_request",
        to_chip: "terminal.decide_frame_expire_action",
        circuit: "terminal.frame.expire",
    },
];

#[cfg(test)]
#[path = "lib_zero_branch_tests_test.rs"]
mod zero_branch_tests;
