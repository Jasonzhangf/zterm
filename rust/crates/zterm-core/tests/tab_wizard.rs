use zterm_core::workspace::{step_new_tab, NewTabAction as Action, NewTabStep as Step};

#[test]
fn a_terminal_target_commits_once_after_the_type_choice() {
    assert_eq!(step_new_tab(Step::Type, Action::HostCommitted), Step::Type);
    let host = step_new_tab(Step::Type, Action::ChooseTerminal);
    assert_eq!(host, Step::Host);
    let opened = step_new_tab(host, Action::HostCommitted);
    assert_eq!(opened, Step::Opened);
    assert_eq!(step_new_tab(opened, Action::HostCommitted), Step::Opened);
}

#[test]
fn back_and_cancel_never_open_a_tab() {
    assert_eq!(step_new_tab(Step::Host, Action::Back), Step::Type);
    let cancelled = step_new_tab(Step::Host, Action::Cancel);
    assert_eq!(cancelled, Step::Cancelled);
    assert_eq!(
        step_new_tab(cancelled, Action::HostCommitted),
        Step::Cancelled
    );
}

#[test]
fn a_stream_selection_has_its_own_host_step() {
    let step = step_new_tab(Step::Type, Action::ChooseStream);
    assert_eq!(step, Step::StreamHost);
    assert_eq!(step_new_tab(step, Action::HostCommitted), Step::Opened);
    assert_eq!(step_new_tab(step, Action::Back), Step::Type);
    assert_eq!(step_new_tab(step, Action::Cancel), Step::Cancelled);
}
