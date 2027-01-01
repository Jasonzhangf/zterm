// @chip:circuit-pure
//! Pure platform-neutral SuperHub drop route and drop-payload normalization policy chip.
//! Delegates external drop choices (`open-remote`, `paste-path-remote`, `send-hub`, `cancel`)
//! to `quick_transfer::decide_external_drop_outcome` so routing stays single-source-of-truth.
//! Zero I/O, zero platform names, zero handwritten control flow outside `#[cfg(test)]`.

use pipeline_runtime::operators::{
    cmp,
    flag_lut::{FlagRow, ANY, IS, NOT},
    logic, lut, mux,
};

use crate::quick_transfer::{
    decide_external_drop_outcome, eval_unique_flag_code, ExternalDropChoice, ExternalDropIn,
    ExternalDropOutcome, QuickTransferPolicy, DEFAULT_QUICK_TRANSFER_POLICY,
};

pub const SUPERHUB_DROP_CHIP_ID: &str = "l1.file_hub.superhub_drop";

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SuperHubDropRouteChoice {
    OpenRemote = 0,
    PastePathRemote = 1,
    SendHub = 2,
    DirectRemote = 3,
    FileHub = 4,
    Cancel = 5,
}

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SuperHubDropRouteOutcome {
    UploadAndOpenRemote = 0,
    UploadAndPastePath = 1,
    OpenHubTargetPicker = 2,
    DispatchRemotePaste = 3,
    StageFileHub = 4,
    Cancel = 5,
}

// Facts: [has_active_remote_window, is_direct_remote, is_file_hub]
// External choices (OpenRemote, PastePathRemote, SendHub, Cancel) delegate to `quick_transfer`.
// @table:decisions id=zterm_v3_l1_file_hub.superhub_drop_route hit=unique
pub const SUPERHUB_DROP_ROUTE_ROWS: &[FlagRow<u16, 3>] = &[
    FlagRow { when: [IS, IS, NOT], out: SuperHubDropRouteOutcome::DispatchRemotePaste as u16 },
    FlagRow { when: [NOT, IS, NOT], out: SuperHubDropRouteOutcome::StageFileHub as u16 },
    FlagRow { when: [ANY, NOT, IS], out: SuperHubDropRouteOutcome::StageFileHub as u16 },
    FlagRow { when: [ANY, NOT, NOT], out: SuperHubDropRouteOutcome::Cancel as u16 },
];

pub const SUPERHUB_DROP_OUTCOME_NAMES: &[(u16, &str)] = &[
    (SuperHubDropRouteOutcome::UploadAndOpenRemote as u16, "upload-and-open-remote"),
    (SuperHubDropRouteOutcome::UploadAndPastePath as u16, "upload-and-paste-path"),
    (SuperHubDropRouteOutcome::OpenHubTargetPicker as u16, "open-hub-target-picker"),
    (SuperHubDropRouteOutcome::DispatchRemotePaste as u16, "dispatch-remote-paste"),
    (SuperHubDropRouteOutcome::StageFileHub as u16, "stage-file-hub"),
    (SuperHubDropRouteOutcome::Cancel as u16, "cancel"),
];

const SUPERHUB_DROP_OUTCOME_DECODE: &[(u16, SuperHubDropRouteOutcome)] = &[
    (
        SuperHubDropRouteOutcome::UploadAndOpenRemote as u16,
        SuperHubDropRouteOutcome::UploadAndOpenRemote,
    ),
    (
        SuperHubDropRouteOutcome::UploadAndPastePath as u16,
        SuperHubDropRouteOutcome::UploadAndPastePath,
    ),
    (
        SuperHubDropRouteOutcome::OpenHubTargetPicker as u16,
        SuperHubDropRouteOutcome::OpenHubTargetPicker,
    ),
    (
        SuperHubDropRouteOutcome::DispatchRemotePaste as u16,
        SuperHubDropRouteOutcome::DispatchRemotePaste,
    ),
    (SuperHubDropRouteOutcome::StageFileHub as u16, SuperHubDropRouteOutcome::StageFileHub),
    (SuperHubDropRouteOutcome::Cancel as u16, SuperHubDropRouteOutcome::Cancel),
];

const EXTERNAL_CHOICE_MAP: &[(SuperHubDropRouteChoice, ExternalDropChoice)] = &[
    (SuperHubDropRouteChoice::OpenRemote, ExternalDropChoice::OpenRemote),
    (SuperHubDropRouteChoice::PastePathRemote, ExternalDropChoice::PastePathRemote),
    (SuperHubDropRouteChoice::SendHub, ExternalDropChoice::SendHub),
    (SuperHubDropRouteChoice::Cancel, ExternalDropChoice::Cancel),
];

const EXTERNAL_OUTCOME_MAP: &[(ExternalDropOutcome, SuperHubDropRouteOutcome)] = &[
    (ExternalDropOutcome::UploadAndOpenRemote, SuperHubDropRouteOutcome::UploadAndOpenRemote),
    (ExternalDropOutcome::UploadAndPastePath, SuperHubDropRouteOutcome::UploadAndPastePath),
    (ExternalDropOutcome::OpenHubTargetPicker, SuperHubDropRouteOutcome::OpenHubTargetPicker),
    (ExternalDropOutcome::Cancel, SuperHubDropRouteOutcome::Cancel),
];

// @table:protocols id=zterm_v3_l1_file_hub.drop_media_default_mimes direction=req_in
pub const DROP_MEDIA_DEFAULT_MIMES: &[(&str, &str)] = &[
    ("image", "image/png"),
    ("file", "application/octet-stream"),
];

pub const IMAGE_DROP_FILE_EXTENSIONS: &[&str] = &[
    "png", "jpg", "jpeg", "webp", "gif", "bmp", "heic", "heif",
];

#[repr(u16)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DropPayloadItemKind {
    Text = 0,
    Image = 1,
    File = 2,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RawDropItemIn<'a> {
    pub kind: &'a str,
    pub text: Option<&'a str>,
    pub id: Option<&'a str>,
    pub url: Option<&'a str>,
    pub name: Option<&'a str>,
    pub mime_type: Option<&'a str>,
    pub size: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum DropPayloadItem {
    Text { text: String },
    Media {
        kind: DropPayloadItemKind,
        id: String,
        url: String,
        name: String,
        mime_type: String,
        size: f64,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SuperHubDropRouteIn {
    pub has_active_remote_window: bool,
    pub choice: SuperHubDropRouteChoice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SuperHubDropRouteOut {
    pub outcome: SuperHubDropRouteOutcome,
}

#[derive(Debug, Clone, Copy)]
pub struct SuperHubDropPolicy<'a> {
    pub route_rows: &'a [FlagRow<u16, 3>],
    pub quick_transfer: &'a QuickTransferPolicy<'a>,
    pub default_mimes: &'a [(&'a str, &'a str)],
    pub image_extensions: &'a [&'a str],
}

pub const DEFAULT_SUPERHUB_DROP_POLICY: SuperHubDropPolicy<'static> = SuperHubDropPolicy {
    route_rows: SUPERHUB_DROP_ROUTE_ROWS,
    quick_transfer: &DEFAULT_QUICK_TRANSFER_POLICY,
    default_mimes: DROP_MEDIA_DEFAULT_MIMES,
    image_extensions: IMAGE_DROP_FILE_EXTENSIONS,
};

const _: () = assert!(core::mem::size_of::<SuperHubDropRouteIn>() <= 128);
const _: () = assert!(core::mem::size_of::<SuperHubDropRouteOut>() <= 128);

pub fn decide_super_hub_drop_route(
    policy: &SuperHubDropPolicy<'_>,
    input: SuperHubDropRouteIn,
) -> Result<SuperHubDropRouteOut, &'static str> {
    let external = lut::lookup_value(EXTERNAL_CHOICE_MAP, &input.choice)?;
    mux::mux_opt_lazy(
        external,
        |ext_choice| {
            let ext_out = decide_external_drop_outcome(
                policy.quick_transfer,
                ExternalDropIn {
                    has_active_remote_panel: input.has_active_remote_window,
                    choice: ext_choice,
                },
            )?;
            let mapped = lut::lookup_value(EXTERNAL_OUTCOME_MAP, &ext_out.outcome)?
                .ok_or("UNKNOWN_EXTERNAL_DROP_OUTCOME")?;
            Ok(SuperHubDropRouteOut { outcome: mapped })
        },
        || {
            let code = eval_unique_flag_code(
                policy.route_rows,
                [
                    input.has_active_remote_window,
                    cmp::eq(input.choice, SuperHubDropRouteChoice::DirectRemote),
                    cmp::eq(input.choice, SuperHubDropRouteChoice::FileHub),
                ],
                "SUPERHUB_DROP_ROUTE_RULE_ERROR",
            )?;
            let outcome = lut::lookup_value(SUPERHUB_DROP_OUTCOME_DECODE, &code)?
                .ok_or("UNKNOWN_SUPERHUB_DROP_OUTCOME")?;
            Ok(SuperHubDropRouteOut { outcome })
        },
    )
}

fn normalize_one_drop_item(
    policy: &SuperHubDropPolicy<'_>,
    raw: &RawDropItemIn<'_>,
) -> Option<DropPayloadItem> {
    let text_val = raw.text.filter(|t| !t.is_empty());
    let is_text = logic::and(cmp::eq(raw.kind, "text"), text_val.is_some());
    let id_val = raw.id.filter(|s| !s.is_empty());
    let url_val = raw.url.filter(|s| !s.is_empty());
    let is_image = cmp::eq(raw.kind, "image");
    let is_file = cmp::eq(raw.kind, "file");
    let is_media = logic::and(
        logic::or(is_image, is_file),
        logic::and(id_val.is_some(), url_val.is_some()),
    );
    let media_item = id_val.zip(url_val).map(|(id, url)| {
        let name = raw
            .name
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned)
            .unwrap_or_else(|| format!("{}-{id}", raw.kind));
        let default_mime = lut::lookup_value(policy.default_mimes, &raw.kind)
            .ok()
            .flatten()
            .unwrap_or("application/octet-stream");
        let mime_type = raw
            .mime_type
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_mime)
            .to_owned();
        let size = raw
            .size
            .filter(|v| logic::and(v.is_finite(), *v >= 0.0))
            .unwrap_or(0.0);
        let kind = mux::mux2(is_image, DropPayloadItemKind::Image, DropPayloadItemKind::File);
        DropPayloadItem::Media {
            kind,
            id: id.to_owned(),
            url: url.to_owned(),
            name,
            mime_type,
            size,
        }
    });
    mux::mux2_owned(
        is_text,
        text_val.map(|t| DropPayloadItem::Text { text: t.to_owned() }),
        mux::mux2_owned(is_media, media_item, None),
    )
}

pub fn parse_drop_payload_items(
    policy: &SuperHubDropPolicy<'_>,
    raw_items: &[RawDropItemIn<'_>],
) -> Vec<DropPayloadItem> {
    raw_items
        .iter()
        .filter_map(|entry| normalize_one_drop_item(policy, entry))
        .collect()
}

pub fn is_image_drop_file(
    policy: &SuperHubDropPolicy<'_>,
    mime_type: &str,
    file_name: &str,
) -> bool {
    let by_mime = mime_type.starts_with("image/");
    let ext = file_name
        .rsplit('.')
        .next()
        .filter(|_| file_name.contains('.'))
        .map(str::to_ascii_lowercase)
        .unwrap_or_default();
    let by_ext = policy.image_extensions.iter().any(|e| cmp::eq(*e, ext.as_str()));
    logic::or(by_mime, by_ext)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_delegates_external_and_handles_superhub_choices() {
        assert_eq!(
            decide_super_hub_drop_route(
                &DEFAULT_SUPERHUB_DROP_POLICY,
                SuperHubDropRouteIn {
                    has_active_remote_window: true,
                    choice: SuperHubDropRouteChoice::OpenRemote,
                },
            )
            .unwrap()
            .outcome,
            SuperHubDropRouteOutcome::UploadAndOpenRemote
        );
        assert_eq!(
            decide_super_hub_drop_route(
                &DEFAULT_SUPERHUB_DROP_POLICY,
                SuperHubDropRouteIn {
                    has_active_remote_window: false,
                    choice: SuperHubDropRouteChoice::OpenRemote,
                },
            )
            .unwrap()
            .outcome,
            SuperHubDropRouteOutcome::OpenHubTargetPicker
        );
        assert_eq!(
            decide_super_hub_drop_route(
                &DEFAULT_SUPERHUB_DROP_POLICY,
                SuperHubDropRouteIn {
                    has_active_remote_window: true,
                    choice: SuperHubDropRouteChoice::DirectRemote,
                },
            )
            .unwrap()
            .outcome,
            SuperHubDropRouteOutcome::DispatchRemotePaste
        );
        assert_eq!(
            decide_super_hub_drop_route(
                &DEFAULT_SUPERHUB_DROP_POLICY,
                SuperHubDropRouteIn {
                    has_active_remote_window: false,
                    choice: SuperHubDropRouteChoice::DirectRemote,
                },
            )
            .unwrap()
            .outcome,
            SuperHubDropRouteOutcome::StageFileHub
        );
        assert_eq!(
            decide_super_hub_drop_route(
                &DEFAULT_SUPERHUB_DROP_POLICY,
                SuperHubDropRouteIn {
                    has_active_remote_window: true,
                    choice: SuperHubDropRouteChoice::FileHub,
                },
            )
            .unwrap()
            .outcome,
            SuperHubDropRouteOutcome::StageFileHub
        );
        assert_eq!(
            decide_super_hub_drop_route(
                &DEFAULT_SUPERHUB_DROP_POLICY,
                SuperHubDropRouteIn {
                    has_active_remote_window: false,
                    choice: SuperHubDropRouteChoice::Cancel,
                },
            )
            .unwrap()
            .outcome,
            SuperHubDropRouteOutcome::Cancel
        );
    }

    #[test]
    fn route_table_swap_mutation() {
        const SWAPPED: &[FlagRow<u16, 3>] = &[
            FlagRow { when: [IS, IS, NOT], out: SuperHubDropRouteOutcome::StageFileHub as u16 },
            FlagRow { when: [NOT, IS, NOT], out: SuperHubDropRouteOutcome::StageFileHub as u16 },
            FlagRow { when: [ANY, NOT, IS], out: SuperHubDropRouteOutcome::StageFileHub as u16 },
            FlagRow { when: [ANY, NOT, NOT], out: SuperHubDropRouteOutcome::Cancel as u16 },
        ];
        let mut pol = DEFAULT_SUPERHUB_DROP_POLICY;
        pol.route_rows = SWAPPED;
        assert_eq!(
            decide_super_hub_drop_route(
                &pol,
                SuperHubDropRouteIn {
                    has_active_remote_window: true,
                    choice: SuperHubDropRouteChoice::DirectRemote,
                },
            )
            .unwrap()
            .outcome,
            SuperHubDropRouteOutcome::StageFileHub
        );
    }

    #[test]
    fn parse_drop_items_normalizes_and_drops_invalid() {
        let items = parse_drop_payload_items(
            &DEFAULT_SUPERHUB_DROP_POLICY,
            &[
                RawDropItemIn {
                    kind: "text",
                    text: Some("hello"),
                    id: None,
                    url: None,
                    name: None,
                    mime_type: None,
                    size: None,
                },
                RawDropItemIn {
                    kind: "text",
                    text: Some(""),
                    id: None,
                    url: None,
                    name: None,
                    mime_type: None,
                    size: None,
                },
                RawDropItemIn {
                    kind: "image",
                    text: None,
                    id: Some("img1"),
                    url: Some("https://local/1"),
                    name: Some("  "),
                    mime_type: None,
                    size: Some(-5.0),
                },
                RawDropItemIn {
                    kind: "file",
                    text: None,
                    id: Some("f1"),
                    url: Some("https://local/2"),
                    name: Some("report.pdf"),
                    mime_type: Some("application/pdf"),
                    size: Some(42.0),
                },
                RawDropItemIn {
                    kind: "file",
                    text: None,
                    id: Some(""),
                    url: Some("https://local/3"),
                    name: None,
                    mime_type: None,
                    size: None,
                },
            ],
        );
        assert_eq!(items.len(), 3);
        assert_eq!(items[0], DropPayloadItem::Text { text: "hello".to_owned() });
        assert_eq!(
            items[1],
            DropPayloadItem::Media {
                kind: DropPayloadItemKind::Image,
                id: "img1".to_owned(),
                url: "https://local/1".to_owned(),
                name: "image-img1".to_owned(),
                mime_type: "image/png".to_owned(),
                size: 0.0,
            }
        );
        assert_eq!(
            items[2],
            DropPayloadItem::Media {
                kind: DropPayloadItemKind::File,
                id: "f1".to_owned(),
                url: "https://local/2".to_owned(),
                name: "report.pdf".to_owned(),
                mime_type: "application/pdf".to_owned(),
                size: 42.0,
            }
        );
        assert!(is_image_drop_file(&DEFAULT_SUPERHUB_DROP_POLICY, "image/webp", "a.bin"));
        assert!(is_image_drop_file(&DEFAULT_SUPERHUB_DROP_POLICY, "", "photo.HEIC"));
        assert!(!is_image_drop_file(&DEFAULT_SUPERHUB_DROP_POLICY, "application/pdf", "doc.pdf"));
    }
}
