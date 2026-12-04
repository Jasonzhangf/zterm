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

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum NewTabStep {
    Type = 0,
    Host = 1,
    Opened = 2,
    Cancelled = 3,
    StreamHost = 4,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum NewTabAction {
    ChooseTerminal,
    HostCommitted,
    Back,
    Cancel,
    ChooseStream,
}

pub fn step_new_tab(step: NewTabStep, action: NewTabAction) -> NewTabStep {
    use NewTabAction as Action;
    use NewTabStep as Step;
    match (step, action) {
        (Step::Type, Action::ChooseTerminal) => Step::Host,
        (Step::Type, Action::ChooseStream) => Step::StreamHost,
        (Step::Host | Step::StreamHost, Action::HostCommitted) => Step::Opened,
        (Step::Host | Step::StreamHost, Action::Back) => Step::Type,
        (Step::Type | Step::Host | Step::StreamHost, Action::Cancel) => Step::Cancelled,
        _ => step,
    }
}
