#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum FocusIntent {
    Activate,
    Restore,
}

/// Resolve a position in the candidate order supplied by the workbench.
pub fn resolve_focus(
    candidate_count: usize,
    requested: Option<usize>,
    intent: FocusIntent,
) -> Option<usize> {
    if let Some(index) = requested.filter(|index| *index < candidate_count) {
        return Some(index);
    }

    (intent == FocusIntent::Restore && candidate_count > 0).then_some(0)
}
