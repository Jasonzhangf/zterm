//! Pure host stream control option tables and OS capability lookup.

include!("generated/host_stream_control_policy_tables.rs");
#[derive(Debug, Clone, Copy)]
pub(crate) struct StaticOptionRow {
    pub(crate) value: &'static str,
    pub(crate) label: &'static str,
    pub(crate) description: Option<&'static str>,
}







#[derive(Debug, Clone, Copy)]
pub(crate) struct OsStreamCapabilityRow {
    pub(crate) os: &'static str,
    pub(crate) hevc_supported: bool,
    pub(crate) fps_values: &'static [u32],
}


#[derive(Debug, Clone, Copy)]
pub(crate) struct VirtualDisplayPresetRow {
    pub(crate) label: &'static str,
    pub(crate) width: u32,
    pub(crate) height: u32,
}


pub(crate) fn resolve_os_capability_row(os: &str) -> OsStreamCapabilityRow {
    OS_STREAM_CAPABILITY_RULES
        .iter()
        .copied()
        .find(|row| row.os == os)
        .unwrap_or(OsStreamCapabilityRow {
            os: "other",
            hevc_supported: false,
            fps_values: &[30, 60],
        })
}
