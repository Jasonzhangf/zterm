use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub(crate) const MAX_PROFILE_BYTES: usize = 256 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Profile {
    kind: ProfileKind,
    schema_version: u32,
    active_pane_id: String,
    layout: Layout,
    panes: Vec<Pane>,
    #[serde(skip_serializing_if = "Option::is_none")]
    grid_layout: Option<GridLayout>,
}

#[derive(Deserialize, Serialize)]
enum ProfileKind {
    #[serde(rename = "zterm.workspace-profile")]
    Workspace,
}

#[derive(Deserialize, Serialize)]
enum GridLayout {
    #[serde(rename = "1x1")]
    Single,
    #[serde(rename = "1x2")]
    TwoRows,
    #[serde(rename = "2x1")]
    TwoColumns,
    #[serde(rename = "1+2")]
    PrimaryAndTwo,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Layout {
    Pane {
        pane_id: String,
    },
    Split {
        direction: Direction,
        ratio: f64,
        first: Box<Layout>,
        second: Box<Layout>,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum Direction {
    Row,
    Column,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pane {
    id: String,
    tabs: Vec<Tab>,
    active_tab_id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Tab {
    id: String,
    title: String,
    target: Target,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Target {
    Empty,
    LocalTmux {
        session_name: String,
    },
    RemoteTui {
        host_id: String,
        session_name: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        backend: Option<TerminalBackend>,
    },
    RemoteStream {
        host_id: String,
        session_name: String,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
enum TerminalBackend {
    Tmux,
    Herdr,
}

pub fn canonicalize(input: &[u8]) -> Result<Vec<u8>, String> {
    if input.len() > MAX_PROFILE_BYTES {
        return Err("Workspace profile is too large.".into());
    }
    let profile: Profile = serde_json::from_slice(input).map_err(|e| e.to_string())?;
    validate(&profile).map_err(str::to_owned)?;
    serde_json::to_vec(&profile).map_err(|e| e.to_string())
}

fn validate(profile: &Profile) -> Result<(), &'static str> {
    if profile.schema_version != 2 {
        return Err("Unsupported workspace profile version.");
    }

    let mut pane_ids = HashSet::new();
    let mut tab_ids = HashSet::new();
    for pane in &profile.panes {
        if pane.id.trim().is_empty() || !pane_ids.insert(pane.id.as_str()) {
            return Err("Workspace pane IDs must be nonempty and unique.");
        }
        if !pane.tabs.iter().any(|tab| tab.id == pane.active_tab_id) {
            return Err("An active tab must belong to its pane.");
        }
        for tab in &pane.tabs {
            if tab.id.trim().is_empty() || !tab_ids.insert(tab.id.as_str()) {
                return Err("Workspace tab IDs must be nonempty and unique.");
            }
            if tab.title.trim().is_empty() || !tab.target.has_target_reference() {
                return Err("Each workspace tab needs a title and a valid target reference.");
            }
        }
    }

    if !pane_ids.contains(profile.active_pane_id.as_str()) {
        return Err("The active pane must belong to the workspace.");
    }
    profile.layout.consume_panes(&mut pane_ids)?;
    if !pane_ids.is_empty() {
        return Err("The layout must reference every workspace pane.");
    }
    Ok(())
}

impl Target {
    fn has_target_reference(&self) -> bool {
        match self {
            Self::Empty => true,
            Self::LocalTmux { session_name } => !session_name.trim().is_empty(),
            Self::RemoteTui {
                host_id,
                session_name,
                ..
            }
            | Self::RemoteStream {
                host_id,
                session_name,
            } => !host_id.trim().is_empty() && !session_name.trim().is_empty(),
        }
    }
}

impl Layout {
    fn consume_panes<'a>(&'a self, panes: &mut HashSet<&'a str>) -> Result<(), &'static str> {
        match self {
            Self::Pane { pane_id } => {
                if !panes.remove(pane_id.as_str()) {
                    return Err("A layout pane must reference a unique workspace pane.");
                }
            }
            Self::Split {
                ratio,
                first,
                second,
                ..
            } => {
                if !(0.0 < *ratio && *ratio < 1.0) {
                    return Err("A workspace split ratio must be between zero and one.");
                }
                first.consume_panes(panes)?;
                second.consume_panes(panes)?;
            }
        }
        Ok(())
    }
}
