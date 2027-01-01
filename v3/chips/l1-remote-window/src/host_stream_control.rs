// @chip:circuit-pure
//! Pure host stream control descriptor normalization, relay extraction, resolution,
//! and equality comparison chips mirroring `host-stream-control.ts`.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, IS, NOT},
    logic, mux,
};

use crate::virtual_controls::eval_rw_flag_decode;

pub const HOST_STREAM_CONTROL_CHIP_ID: &str = "l1.remote_window.host_stream_control";

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostStreamControlScope {
    Group = 0,
    Stream = 1,
    Host = 2,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostStreamControlKind {
    Enum = 0,
    Toggle = 1,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostStreamControlStatus {
    HostAuthoritative = 0,
    AwaitingHostSync = 1,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HostStreamControlSource {
    LiveStream = 0,
    RelayHeartbeat = 1,
    None = 2,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostStreamControlOption {
    pub value: String,
    pub label: String,
    pub description: Option<String>,
    pub disabled: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostStreamControlField {
    pub key: String,
    pub label: String,
    pub scope: HostStreamControlScope,
    pub kind: HostStreamControlKind,
    pub options: Vec<HostStreamControlOption>,
    pub current_value_json: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostVirtualDisplayPreset {
    pub label: String,
    pub width: i64,
    pub height: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostStreamControlDescriptor {
    pub schema_version: i64,
    pub revision: i64,
    pub digest: String,
    pub capabilities: Vec<String>,
    pub group_controls: Vec<HostStreamControlField>,
    pub stream_controls: Vec<HostStreamControlField>,
    pub virtual_display_presets: Vec<HostVirtualDisplayPreset>,
    pub active_groups_json: Option<String>,
    pub current_state_json: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HostStreamControlResolution {
    pub status: HostStreamControlStatus,
    pub source: HostStreamControlSource,
    pub descriptor: Option<HostStreamControlDescriptor>,
}

#[derive(Debug, Clone)]
pub struct RelayMediaAppCandidate<'a> {
    pub app_id: &'a str,
    pub status: &'a str,
    pub stream_control: Option<HostStreamControlDescriptor>,
}

// Facts: [has_live_control, has_relay_control]
// Output: 0=(host-authoritative, live-stream), 1=(host-authoritative, relay-heartbeat), 2=(awaiting-host-sync, none)
// @table:decisions id=zterm_v3_l1_remote_window.host_stream_control_source hit=unique
pub const HOST_STREAM_CONTROL_SOURCE_ROWS: &[FlagRow<u16, 2>] = &[
    FlagRow { when: [IS, IS], out: 0 },
    FlagRow { when: [IS, NOT], out: 0 },
    FlagRow { when: [NOT, IS], out: 1 },
    FlagRow { when: [NOT, NOT], out: 2 },
];

const SOURCE_DECODE: &[(u16, (HostStreamControlStatus, HostStreamControlSource))] = &[
    (0, (HostStreamControlStatus::HostAuthoritative, HostStreamControlSource::LiveStream)),
    (1, (HostStreamControlStatus::HostAuthoritative, HostStreamControlSource::RelayHeartbeat)),
    (2, (HostStreamControlStatus::AwaitingHostSync, HostStreamControlSource::None)),
];

#[derive(Debug, Clone, Copy)]
pub struct HostStreamControlPolicy<'a> {
    pub source_rows: &'a [FlagRow<u16, 2>],
    pub min_schema_version: i64,
    pub min_preset_width: i64,
    pub min_preset_height: i64,
}

pub const DEFAULT_HOST_STREAM_CONTROL_POLICY: HostStreamControlPolicy<'static> =
    HostStreamControlPolicy {
        source_rows: HOST_STREAM_CONTROL_SOURCE_ROWS,
        min_schema_version: 1,
        min_preset_width: 320,
        min_preset_height: 240,
    };

fn normalize_option(opt: HostStreamControlOption) -> Option<HostStreamControlOption> {
    let label = opt.label.trim().to_owned();
    let valid = logic::and(logic::not(opt.value.is_empty()), logic::not(label.is_empty()));
    let description = opt
        .description
        .map(|d| d.trim().to_owned())
        .filter(|d| logic::not(d.is_empty()));
    mux::gate_opt(
        valid,
        HostStreamControlOption {
            value: opt.value,
            label,
            description,
            disabled: opt.disabled,
        },
    )
}

fn normalize_field(field: HostStreamControlField) -> Option<HostStreamControlField> {
    let key = field.key.trim().to_owned();
    let label = field.label.trim().to_owned();
    let valid = logic::and(logic::not(key.is_empty()), logic::not(label.is_empty()));
    let options = field.options.into_iter().filter_map(normalize_option).collect();
    mux::gate_opt(
        valid,
        HostStreamControlField {
            key,
            label,
            scope: field.scope,
            kind: field.kind,
            options,
            current_value_json: field.current_value_json,
        },
    )
}

pub fn normalize_host_stream_control_descriptor(
    policy: &HostStreamControlPolicy<'_>,
    raw: HostStreamControlDescriptor,
) -> Option<HostStreamControlDescriptor> {
    let valid_ver = raw.schema_version >= policy.min_schema_version;
    let capabilities = raw
        .capabilities
        .into_iter()
        .map(|c| c.trim().to_owned())
        .filter(|c| logic::not(c.is_empty()))
        .collect();
    let group_controls = raw.group_controls.into_iter().filter_map(normalize_field).collect();
    let stream_controls = raw.stream_controls.into_iter().filter_map(normalize_field).collect();
    let virtual_display_presets = raw
        .virtual_display_presets
        .into_iter()
        .filter_map(|p| {
            let label = p.label.trim().to_owned();
            let ok = logic::and3(
                logic::not(label.is_empty()),
                p.width >= policy.min_preset_width,
                p.height >= policy.min_preset_height,
            );
            mux::gate_opt(ok, HostVirtualDisplayPreset { label, width: p.width, height: p.height })
        })
        .collect();
    mux::gate_opt(
        valid_ver,
        HostStreamControlDescriptor {
            schema_version: raw.schema_version,
            revision: raw.revision,
            digest: raw.digest.trim().to_owned(),
            capabilities,
            group_controls,
            stream_controls,
            virtual_display_presets,
            active_groups_json: raw.active_groups_json,
            current_state_json: raw.current_state_json,
        },
    )
}

pub fn extract_host_stream_control_from_relay_apps(
    policy: &HostStreamControlPolicy<'_>,
    apps: &[RelayMediaAppCandidate<'_>],
) -> Option<HostStreamControlDescriptor> {
    apps.iter()
        .find(|app| logic::and(app.app_id == "zterm-media", app.status != "offline"))
        .and_then(|app| app.stream_control.clone())
        .and_then(|desc| normalize_host_stream_control_descriptor(policy, desc))
}

pub fn resolve_host_stream_control_descriptor(
    policy: &HostStreamControlPolicy<'_>,
    live_control: Option<&HostStreamControlDescriptor>,
    relay_host_control: Option<&HostStreamControlDescriptor>,
) -> Result<HostStreamControlResolution, &'static str> {
    let has_live = live_control
        .map(|d| d.schema_version >= policy.min_schema_version)
        .unwrap_or(false);
    let has_relay = relay_host_control
        .map(|d| d.schema_version >= policy.min_schema_version)
        .unwrap_or(false);
    let (status, source) = eval_rw_flag_decode(
        policy.source_rows,
        [has_live, has_relay],
        SOURCE_DECODE,
        "HOST_STREAM_CONTROL_RULE_ERROR",
        "UNKNOWN_HOST_STREAM_CONTROL_SOURCE",
    )?;
    let descriptor = mux::mux2_owned(
        cmp::eq(source, HostStreamControlSource::LiveStream),
        live_control.cloned(),
        mux::mux2_owned(
            cmp::eq(source, HostStreamControlSource::RelayHeartbeat),
            relay_host_control.cloned(),
            None,
        ),
    );
    Ok(HostStreamControlResolution {
        status,
        source,
        descriptor,
    })
}

pub fn are_host_stream_controls_equal(
    a: Option<&HostStreamControlDescriptor>,
    b: Option<&HostStreamControlDescriptor>,
) -> bool {
    let both_none = logic::and(a.is_none(), b.is_none());
    let both_some = a.zip(b).map(|(left, right)| {
        let has_digests = logic::and(logic::not(left.digest.is_empty()), logic::not(right.digest.is_empty()));
        mux::mux2(
            has_digests,
            logic::and(left.digest == right.digest, cmp::eq(left.revision, right.revision)),
            left == right,
        )
    });
    mux::mux2(both_none, true, both_some.unwrap_or(false))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(rev: i64, digest: &str) -> HostStreamControlDescriptor {
        HostStreamControlDescriptor {
            schema_version: 1,
            revision: rev,
            digest: digest.to_owned(),
            capabilities: vec![" remote-window-stream ".to_owned(), "".to_owned()],
            group_controls: vec![HostStreamControlField {
                key: "atlasBandwidthStrategy".to_owned(),
                label: "策略".to_owned(),
                scope: HostStreamControlScope::Group,
                kind: HostStreamControlKind::Enum,
                options: vec![HostStreamControlOption {
                    value: "primary-high-fps".to_owned(),
                    label: "高帧".to_owned(),
                    description: None,
                    disabled: None,
                }],
                current_value_json: Some("\"primary-high-fps\"".to_owned()),
            }],
            stream_controls: Vec::new(),
            virtual_display_presets: vec![
                HostVirtualDisplayPreset { label: "600x800".to_owned(), width: 600, height: 800 },
                HostVirtualDisplayPreset { label: "tiny".to_owned(), width: 100, height: 100 },
            ],
            active_groups_json: None,
            current_state_json: None,
        }
    }

    #[test]
    fn extracts_resolves_and_compares_descriptors() {
        let p = &DEFAULT_HOST_STREAM_CONTROL_POLICY;
        let relay = extract_host_stream_control_from_relay_apps(
            p,
            &[RelayMediaAppCandidate { app_id: "zterm-media", status: "online", stream_control: Some(sample(3, "abc")) }],
        )
        .unwrap();
        assert_eq!(relay.capabilities, vec!["remote-window-stream"]);
        assert_eq!(relay.virtual_display_presets.len(), 1);

        assert!(extract_host_stream_control_from_relay_apps(
            p,
            &[RelayMediaAppCandidate { app_id: "zterm-media", status: "offline", stream_control: Some(sample(3, "abc")) }],
        )
        .is_none());
        assert!(normalize_host_stream_control_descriptor(p, sample(1, "")).is_some());
        assert!(normalize_host_stream_control_descriptor(
            p,
            HostStreamControlDescriptor { schema_version: 0, ..sample(1, "") },
        )
        .is_none());

        let live = sample(4, "def");
        assert_eq!(resolve_host_stream_control_descriptor(p, None, None).unwrap().status, HostStreamControlStatus::AwaitingHostSync);
        assert_eq!(resolve_host_stream_control_descriptor(p, None, Some(&relay)).unwrap().source, HostStreamControlSource::RelayHeartbeat);
        assert_eq!(resolve_host_stream_control_descriptor(p, Some(&live), Some(&relay)).unwrap().source, HostStreamControlSource::LiveStream);
        assert!(are_host_stream_controls_equal(Some(&relay), Some(&relay.clone())));
        assert!(!are_host_stream_controls_equal(Some(&relay), Some(&live)));
    }

    #[test]
    fn table_swap_mutates_source_resolution() {
        const ALT_ROWS: &[FlagRow<u16, 2>] = &[
            FlagRow { when: [IS, IS], out: 1 },
        ];
        let alt = HostStreamControlPolicy { source_rows: ALT_ROWS, ..DEFAULT_HOST_STREAM_CONTROL_POLICY };
        let a = sample(1, "a");
        let b = sample(2, "b");
        assert_eq!(resolve_host_stream_control_descriptor(&alt, Some(&a), Some(&b)).unwrap().source, HostStreamControlSource::RelayHeartbeat);
    }
}
