use super::*;
use crate::windows_capture_policy::*;

fn args_for(
    cold: &WindowsFfmpegArgsColdPolicy,
    backend: WindowsEncoderBackend,
    input: FfmpegInputSpec,
    final_wh: (u32, u32),
    fps: u32,
    bitrate_bps: u32,
    keyframe_interval_sec: u32,
    game_mode: bool,
) -> Vec<String> {
    windows_ffmpeg_args_chips()
        .run(
            cold,
            WindowsFfmpegArgsHotInput {
                backend,
                input,
                final_w: final_wh.0,
                final_h: final_wh.1,
                fps,
                bitrate_bps,
                keyframe_interval_sec,
                game_mode,
            },
        )
        .expect("ffmpeg args circuit")
}

fn default_args(
    backend: WindowsEncoderBackend,
    input: FfmpegInputSpec,
    final_wh: (u32, u32),
    fps: u32,
    bitrate_bps: u32,
    keyframe_interval_sec: u32,
    game_mode: bool,
) -> Vec<String> {
    args_for(&DEFAULT_WINDOWS_FFMPEG_ARGS_COLD_POLICY, backend, input, final_wh, fps, bitrate_bps, keyframe_interval_sec, game_mode)
}

fn has_pair(args: &[String], a: &str, b: &str) -> bool {
    args.windows(2).any(|w| w[0] == a && w[1] == b)
}

const GDI_1080: FfmpegInputSpec = FfmpegInputSpec::GdiGrab { cap_w: 1920, cap_h: 1080, x: 0, y: 0, shows_cursor: true };
const DDA_1080_CPU: FfmpegInputSpec = FfmpegInputSpec::DdaGrab {
    output_idx: 0,
    cap_w: 1920,
    cap_h: 1080,
    crop_rel_x: 0,
    crop_rel_y: 0,
    display_w: 1920,
    display_h: 1080,
    shows_cursor: true,
    gpu_zerocopy: false,
};
const DDA_1080_GPU: FfmpegInputSpec = FfmpegInputSpec::DdaGrab {
    output_idx: 0,
    cap_w: 1920,
    cap_h: 1080,
    crop_rel_x: 0,
    crop_rel_y: 0,
    display_w: 1920,
    display_h: 1080,
    shows_cursor: true,
    gpu_zerocopy: true,
};

// ---------------------------------------------------------------------------------------------
// Pinned ffmpeg args for the default tables (one per backend + each input kind).
// ---------------------------------------------------------------------------------------------

#[test]
fn default_table_pins_exact_ffmpeg_args_per_backend_and_input() {
    let s = |v: &[&str]| v.iter().map(|x| x.to_string()).collect::<Vec<_>>();
    const HEAD: &[&str] = &[
        "-loglevel", "error", "-probesize", "32", "-analyzeduration", "0", "-fflags", "+nobuffer+discardcorrupt",
        "-flags", "low_delay", "-sws_flags", "fast_bilinear",
    ];
    const TAIL: &[&str] = &[
        "-avioflags", "direct", "-flush_packets", "1", "-max_delay", "0", "-flvflags", "no_duration_filesize", "-f", "flv", "pipe:1",
    ];
    let pinned = |middle: &[&str]| [HEAD, middle, TAIL].concat().iter().map(|x| x.to_string()).collect::<Vec<_>>();

    // NVENC + ddagrab D3D11 zero-copy, game mode 144fps.
    assert_eq!(
        default_args(WindowsEncoderBackend::Nvenc, DDA_1080_GPU, (1920, 1080), 144, 36_000_000, 12, true),
        pinned(&[
            "-filter_complex", "ddagrab=output_idx=0:framerate=144:draw_mouse=1:allow_fallback=1,scale_d3d11=width=1920:height=1080:format=nv12",
            "-c:v", "h264_nvenc", "-preset", "p3", "-tune", "ull", "-profile:v", "high", "-rc", "cbr", "-multipass", "qres",
            "-strict_gop", "1", "-ldkfs", "1", "-zerolatency", "1", "-bf", "0", "-no-scenecut", "1", "-rc-lookahead", "0",
            "-spatial-aq", "1", "-aq-strength", "8", "-temporal-aq", "0", "-forced-idr", "1",
            "-g", "864", "-b:v", "36000k", "-maxrate", "36000k", "-bufsize", "800k", "-delay", "0",
        ])
    );
    // QSV + gdigrab with offset, desktop mode 60fps.
    assert_eq!(
        default_args(
            WindowsEncoderBackend::Qsv,
            FfmpegInputSpec::GdiGrab { cap_w: 1920, cap_h: 1080, x: 1920, y: 0, shows_cursor: false },
            (1920, 1080),
            60,
            12_000_000,
            4,
            false
        ),
        pinned(&[
            "-rtbufsize", "4M", "-f", "gdigrab", "-framerate", "60", "-draw_mouse", "0", "-offset_x", "1920", "-offset_y", "0",
            "-video_size", "1920x1080", "-i", "desktop", "-vf", "format=nv12",
            "-c:v", "h264_qsv", "-preset", "veryfast", "-async_depth", "1", "-extbrc", "0", "-bf", "0", "-look_ahead", "0",
            "-profile:v", "baseline", "-forced_idr", "1", "-idr_interval", "0", "-aud", "1",
            "-g", "360", "-b:v", "12000k", "-maxrate", "12000k", "-bufsize", "3000k",
        ])
    );
    // QSV + ddagrab hwdownload, game mode (mbbrc frame caps).
    assert_eq!(
        default_args(WindowsEncoderBackend::Qsv, DDA_1080_CPU, (1920, 1080), 144, 36_000_000, 12, true),
        pinned(&[
            "-filter_complex", "ddagrab=output_idx=0:framerate=144:draw_mouse=1:allow_fallback=1,hwdownload,format=bgra,format=nv12",
            "-c:v", "h264_qsv", "-preset", "veryfast", "-async_depth", "1", "-extbrc", "0", "-bf", "0", "-look_ahead", "0",
            "-profile:v", "high", "-forced_idr", "1", "-idr_interval", "0", "-aud", "1",
            "-mbbrc", "1", "-max_frame_size_p", "62500", "-max_frame_size_i", "93750",
            "-g", "864", "-b:v", "36000k", "-maxrate", "36000k", "-bufsize", "800k",
        ])
    );
    // AMF + raw pipe atlas with downscale.
    assert_eq!(
        default_args(
            WindowsEncoderBackend::Amf,
            FfmpegInputSpec::RawPipeBgra { cap_w: 1800, cap_h: 2000 },
            (1200, 1334),
            30,
            6_000_000,
            5,
            false
        ),
        pinned(&[
            "-f", "rawvideo", "-pix_fmt", "bgra", "-video_size", "1800x2000", "-framerate", "30", "-i", "pipe:0",
            "-vf", "scale=1200:1334",
            "-c:v", "h264_amf", "-usage", "ultralowlatency", "-quality", "speed", "-profile:v", "high", "-vbaq", "1",
            "-rc", "cbr", "-enforce_hrd", "1", "-filler_data", "0", "-bf", "0", "-pix_fmt", "yuv420p",
            "-g", "180", "-b:v", "6000k", "-maxrate", "6000k", "-bufsize", "1500k",
        ])
    );
    // Media Foundation + ddagrab hwdownload with crop and scale.
    assert_eq!(
        default_args(
            WindowsEncoderBackend::MediaFoundation,
            FfmpegInputSpec::DdaGrab {
                output_idx: 1,
                cap_w: 1280,
                cap_h: 720,
                crop_rel_x: 100,
                crop_rel_y: 50,
                display_w: 2560,
                display_h: 1440,
                shows_cursor: false,
                gpu_zerocopy: false,
            },
            (960, 540),
            90,
            8_000_000,
            3,
            false
        ),
        pinned(&[
            "-filter_complex",
            "ddagrab=output_idx=1:framerate=90:draw_mouse=0:allow_fallback=1,hwdownload,format=bgra,crop=1280:720:100:50,scale=960:540,format=nv12",
            "-c:v", "h264_mf", "-hw_encoding", "1", "-rate_control", "cbr", "-scenario", "display_remoting", "-quality", "70",
            "-g", "540", "-b:v", "8000k", "-maxrate", "8000k", "-bufsize", "2000k",
        ])
    );
    // libx264 + gdigrab at 4K game mode: fps capped to 30 by profile row.
    assert_eq!(
        default_args(
            WindowsEncoderBackend::Libx264,
            FfmpegInputSpec::GdiGrab { cap_w: 3840, cap_h: 2160, x: 0, y: 0, shows_cursor: true },
            (3840, 2160),
            144,
            36_000_000,
            12,
            true
        ),
        pinned(&[
            "-rtbufsize", "2M", "-f", "gdigrab", "-framerate", "30", "-draw_mouse", "1", "-offset_x", "0", "-offset_y", "0",
            "-video_size", "3840x2160", "-i", "desktop",
            "-c:v", "libx264", "-preset", "superfast", "-tune", "zerolatency", "-profile:v", "high", "-threads", "4",
            "-pix_fmt", "yuv420p", "-x264-params",
            "sliced-threads=0:slices=1:repeat-headers=1:rc-lookahead=0:sync-lookahead=0:bframes=0:scenecut=0:vbv-maxrate=36000:vbv-bufsize=2400:aq-mode=2:aq-strength=1.0:ratetol=0.1",
            "-g", "180", "-keyint_min", "180", "-b:v", "36000k", "-maxrate", "36000k", "-bufsize", "2400k",
        ])
    );
    // NVENC on CPU input keeps -pix_fmt yuv420p and desktop preset p4.
    let nvenc_cpu = default_args(WindowsEncoderBackend::Nvenc, GDI_1080, (1920, 1080), 30, 4_000_000, 2, false);
    assert!(has_pair(&nvenc_cpu, "-preset", "p4"));
    assert!(has_pair(&nvenc_cpu, "-pix_fmt", "yuv420p"));
    assert_eq!(s(&["-g", "180"]), nvenc_cpu.windows(2).find(|w| w[0] == "-g").unwrap().to_vec());
}

#[test]
fn legacy_spot_checks_still_hold() {
    // Ported from the Windows-only tests that previously lived in windows.rs.
    let qsv_4k = default_args(
        WindowsEncoderBackend::Qsv,
        FfmpegInputSpec::DdaGrab {
            output_idx: 0,
            cap_w: 3840,
            cap_h: 2160,
            crop_rel_x: 0,
            crop_rel_y: 0,
            display_w: 3840,
            display_h: 2160,
            shows_cursor: true,
            gpu_zerocopy: false,
        },
        (3840, 2160),
        144,
        36_000_000,
        12,
        true,
    );
    assert!(qsv_4k.windows(2).any(|w| w[0] == "-filter_complex" && w[1].contains("framerate=60")));
    let x264 = default_args(
        WindowsEncoderBackend::Libx264,
        FfmpegInputSpec::RawPipeBgra { cap_w: 1920, cap_h: 1080 },
        (1920, 1080),
        30,
        4_000_000,
        2,
        false,
    );
    let params = x264.windows(2).find(|w| w[0] == "-x264-params").map(|w| w[1].clone()).unwrap();
    assert!(!params.contains("nal-hrd=cbr"));
    assert!(params.contains("repeat-headers=1"));
    assert!(params.contains("bframes=0"));
}

// ---------------------------------------------------------------------------------------------
// Encoder selection circuit.
// ---------------------------------------------------------------------------------------------

fn select(cold: &WindowsEncoderSelectColdPolicy, force_software: bool, ov: Option<WindowsEncoderBackend>, probe: Option<WindowsEncoderBackend>) -> WindowsEncoderBackend {
    windows_encoder_select_chips()
        .run(cold, WindowsEncoderSelectHotInput { force_software, override_backend: ov, probe_hit: probe })
        .expect("encoder select")
        .backend
}

#[test]
fn encoder_select_default_table_prefers_software_force_then_override_then_probe() {
    use WindowsEncoderBackend::*;
    let cold = &DEFAULT_WINDOWS_ENCODER_SELECT_COLD_POLICY;
    assert_eq!(select(cold, true, Some(Nvenc), Some(Qsv)), Libx264);
    assert_eq!(select(cold, false, Some(Amf), Some(Qsv)), Amf);
    assert_eq!(select(cold, false, None, Some(Qsv)), Qsv);
    assert_eq!(select(cold, false, None, None), Libx264);
    let plan = windows_encoder_select_chips()
        .run(cold, WindowsEncoderSelectHotInput { force_software: false, override_backend: None, probe_hit: Some(Nvenc) })
        .unwrap();
    assert_eq!(plan.profile.codec_name, "h264_nvenc");
    assert!(plan.profile.d3d11_zerocopy);
    // Exhaustive: every fact combination resolves to exactly one row.
    for fs in [false, true] {
        for ov in [None, Some(Amf)] {
            for pr in [None, Some(Qsv)] {
                select(cold, fs, ov, pr);
            }
        }
    }
}

#[test]
fn encoder_select_row_override_changes_backend() {
    static NO_PROBE_FALLS_BACK_TO_MF: &[WindowsEncoderSelectRule] = &[
        WINDOWS_ENCODER_SELECT_RULES[0],
        WINDOWS_ENCODER_SELECT_RULES[1],
        WINDOWS_ENCODER_SELECT_RULES[2],
        WindowsEncoderSelectRule {
            force_software: Some(false),
            has_override: Some(false),
            has_probe_hit: Some(false),
            source: WindowsEncoderSource::Fixed(WindowsEncoderBackend::MediaFoundation),
        },
    ];
    let cold = WindowsEncoderSelectColdPolicy { rules: NO_PROBE_FALLS_BACK_TO_MF, ..DEFAULT_WINDOWS_ENCODER_SELECT_COLD_POLICY };
    assert_eq!(select(&DEFAULT_WINDOWS_ENCODER_SELECT_COLD_POLICY, false, None, None), WindowsEncoderBackend::Libx264);
    assert_eq!(select(&cold, false, None, None), WindowsEncoderBackend::MediaFoundation);
}

#[test]
fn encoder_override_parses_only_table_codec_names() {
    assert_eq!(
        parse_windows_encoder_override(WINDOWS_ENCODER_PROFILE_TABLE, " H264_QSV ").unwrap(),
        Some(WindowsEncoderBackend::Qsv)
    );
    assert_eq!(parse_windows_encoder_override(WINDOWS_ENCODER_PROFILE_TABLE, "hevc_nvenc").unwrap(), None);
}

// ---------------------------------------------------------------------------------------------
// Encoder profile table (drives fps cap / nv12 / arg emitter).
// ---------------------------------------------------------------------------------------------

#[test]
fn encoder_profile_row_override_changes_emitted_args() {
    static AMF_NEEDS_NV12_AND_4K_CAP_30: &[WindowsEncoderProfile] = &[
        WINDOWS_ENCODER_PROFILE_TABLE[0],
        WINDOWS_ENCODER_PROFILE_TABLE[1],
        WindowsEncoderProfile { input_needs_nv12: true, max_fps_at_4k: 30, ..WINDOWS_ENCODER_PROFILE_TABLE[2] },
        WINDOWS_ENCODER_PROFILE_TABLE[3],
        WINDOWS_ENCODER_PROFILE_TABLE[4],
    ];
    let cold = WindowsFfmpegArgsColdPolicy { profiles: AMF_NEEDS_NV12_AND_4K_CAP_30, ..DEFAULT_WINDOWS_FFMPEG_ARGS_COLD_POLICY };
    let input = FfmpegInputSpec::GdiGrab { cap_w: 3840, cap_h: 2160, x: 0, y: 0, shows_cursor: false };
    let before = default_args(WindowsEncoderBackend::Amf, input, (3840, 2160), 60, 20_000_000, 2, false);
    let after = args_for(&cold, WindowsEncoderBackend::Amf, input, (3840, 2160), 60, 20_000_000, 2, false);
    assert!(has_pair(&before, "-framerate", "60"));
    assert!(!before.iter().any(|a| a == "format=nv12"));
    assert!(has_pair(&after, "-framerate", "30"));
    assert!(has_pair(&after, "-vf", "format=nv12"));
}

// ---------------------------------------------------------------------------------------------
// NVENC preset table.
// ---------------------------------------------------------------------------------------------

#[test]
fn nvenc_preset_row_override_changes_emitted_preset() {
    static DESKTOP_NVENC_P1: &[WindowsNvencPresetRule] = &[
        WINDOWS_NVENC_PRESET_RULES[0],
        WINDOWS_NVENC_PRESET_RULES[1],
        WindowsNvencPresetRule { game_mode: Some(false), high_fps: None, preset: "p1" },
    ];
    let cold = WindowsFfmpegArgsColdPolicy { nvenc_preset_rules: DESKTOP_NVENC_P1, ..DEFAULT_WINDOWS_FFMPEG_ARGS_COLD_POLICY };
    assert!(has_pair(&default_args(WindowsEncoderBackend::Nvenc, GDI_1080, (1920, 1080), 60, 8_000_000, 2, true), "-preset", "p4"));
    assert!(has_pair(&default_args(WindowsEncoderBackend::Nvenc, GDI_1080, (1920, 1080), 120, 8_000_000, 2, true), "-preset", "p3"));
    assert!(has_pair(&default_args(WindowsEncoderBackend::Nvenc, GDI_1080, (1920, 1080), 120, 8_000_000, 2, false), "-preset", "p4"));
    assert!(has_pair(&args_for(&cold, WindowsEncoderBackend::Nvenc, GDI_1080, (1920, 1080), 120, 8_000_000, 2, false), "-preset", "p1"));
}

// ---------------------------------------------------------------------------------------------
// Capture input routing circuit.
// ---------------------------------------------------------------------------------------------

fn route(
    cold: &WindowsCaptureInputColdPolicy,
    has_tiles: bool,
    has_target_window: bool,
    game_mode: bool,
    fps: u32,
    wgc_failed: bool,
    dda_failed: bool,
) -> WindowsCaptureInputKind {
    windows_capture_input_chips()
        .run(
            cold,
            WindowsCaptureInputHotInput {
                has_tiles,
                has_target_window,
                game_mode,
                fps,
                wgc_failed,
                dda_failed,
            },
        )
        .expect("capture input")
}

#[test]
fn capture_input_default_table_routes_wgc_ddagrab_and_falls_back_cleanly() {
    use WindowsCaptureInputKind::*;
    let cold = &DEFAULT_WINDOWS_CAPTURE_INPUT_COLD_POLICY;
    // Desktop capture at 60 FPS prefers DdaGrab GPU zero-copy over GdiGrab.
    assert_eq!(route(cold, false, false, false, 60, false, false), DdaGrab);
    assert_eq!(route(cold, false, false, false, 59, false, false), GdiGrab);
    assert_eq!(route(cold, false, false, true, 60, false, false), DdaGrab);
    assert_eq!(route(cold, false, false, false, 120, false, false), DdaGrab);
    assert_eq!(route(cold, false, false, true, 60, false, true), GdiGrab);
    assert_eq!(route(cold, false, false, false, 30, false, false), GdiGrab);
    // Window and Atlas capture prefer in-process WGC D3D11 NV12, falling back on wgc_failed.
    assert_eq!(route(cold, true, true, true, 144, false, false), WgcD3d11Atlas);
    assert_eq!(route(cold, true, true, true, 144, true, false), RawPipeAtlas);
    assert_eq!(route(cold, false, true, true, 144, false, false), WgcD3d11Window);
    assert_eq!(route(cold, false, true, true, 144, true, false), RawPipeWindow);
    for t in [false, true] {
        for w in [false, true] {
            for g in [false, true] {
                for wgc in [false, true] {
                    for d in [false, true] {
                        route(cold, t, w, g, 30, wgc, d);
                    }
                }
            }
        }
    }
}

#[test]
fn capture_input_row_override_changes_backend() {
    static GAME_DESKTOP_USES_GDI: &[WindowsCaptureInputRule] = &[
        WINDOWS_CAPTURE_INPUT_RULES[0],
        WINDOWS_CAPTURE_INPUT_RULES[1],
        WINDOWS_CAPTURE_INPUT_RULES[2],
        WINDOWS_CAPTURE_INPUT_RULES[3],
        WindowsCaptureInputRule { kind: WindowsCaptureInputKind::GdiGrab, ..WINDOWS_CAPTURE_INPUT_RULES[4] },
        WINDOWS_CAPTURE_INPUT_RULES[5],
        WINDOWS_CAPTURE_INPUT_RULES[6],
    ];
    let cold = WindowsCaptureInputColdPolicy { rules: GAME_DESKTOP_USES_GDI, ..DEFAULT_WINDOWS_CAPTURE_INPUT_COLD_POLICY };
    assert_eq!(route(&DEFAULT_WINDOWS_CAPTURE_INPUT_COLD_POLICY, false, false, true, 144, false, false), WindowsCaptureInputKind::DdaGrab);
    assert_eq!(route(&cold, false, false, true, 144, false, false), WindowsCaptureInputKind::GdiGrab);
}

// ---------------------------------------------------------------------------------------------
// Display input pipeline circuit.
// ---------------------------------------------------------------------------------------------

const PRIMARY_1080: WindowsDdaDisplay = WindowsDdaDisplay { output_idx: 0, x: 0, y: 0, width: 1920, height: 1080 };

fn display_input(
    cold: &WindowsDisplayInputColdPolicy,
    dda_requested: bool,
    encoder_d3d11_zerocopy: bool,
    gpu_zerocopy_failed: bool,
    region: (u32, u32, i32, i32),
    display: Option<WindowsDdaDisplay>,
) -> FfmpegInputSpec {
    windows_display_input_chips()
        .run(
            cold,
            WindowsDisplayInputHotInput {
                dda_requested,
                encoder_d3d11_zerocopy,
                gpu_zerocopy_failed,
                shows_cursor: true,
                cap_w: region.0,
                cap_h: region.1,
                x: region.2,
                y: region.3,
                display,
            },
        )
        .expect("display input")
}

#[test]
fn display_input_default_table_picks_zero_copy_hwdownload_or_gdigrab() {
    let cold = &DEFAULT_WINDOWS_DISPLAY_INPUT_COLD_POLICY;
    let full = (1920, 1080, 0, 0);
    assert_eq!(display_input(cold, true, true, false, full, Some(PRIMARY_1080)), DDA_1080_GPU);
    assert_eq!(display_input(cold, true, true, true, full, Some(PRIMARY_1080)), DDA_1080_CPU);
    assert_eq!(display_input(cold, true, false, false, full, Some(PRIMARY_1080)), DDA_1080_CPU);
    // Crop forces hwdownload even on a zero-copy encoder.
    assert_eq!(
        display_input(cold, true, true, false, (1280, 720, 100, 50), Some(PRIMARY_1080)),
        FfmpegInputSpec::DdaGrab {
            output_idx: 0,
            cap_w: 1280,
            cap_h: 720,
            crop_rel_x: 100,
            crop_rel_y: 50,
            display_w: 1920,
            display_h: 1080,
            shows_cursor: true,
            gpu_zerocopy: false,
        }
    );
    // Not requested, or display missing -> gdigrab of the same region.
    assert_eq!(display_input(cold, false, true, false, full, Some(PRIMARY_1080)), GDI_1080);
    assert_eq!(display_input(cold, true, true, false, full, None), GDI_1080);
}

#[test]
fn display_input_row_override_changes_backend() {
    static CROP_STAYS_ZERO_COPY: &[WindowsDisplayInputRule] = &[
        WINDOWS_DISPLAY_INPUT_RULES[0],
        WINDOWS_DISPLAY_INPUT_RULES[1],
        WINDOWS_DISPLAY_INPUT_RULES[2],
        WINDOWS_DISPLAY_INPUT_RULES[3],
        WindowsDisplayInputRule { mode: WindowsDisplayInputMode::GdiGrab, ..WINDOWS_DISPLAY_INPUT_RULES[4] },
        WINDOWS_DISPLAY_INPUT_RULES[5],
    ];
    let cold = WindowsDisplayInputColdPolicy { rules: CROP_STAYS_ZERO_COPY };
    let cropped = (1280, 720, 100, 50);
    assert!(matches!(
        display_input(&DEFAULT_WINDOWS_DISPLAY_INPUT_COLD_POLICY, true, true, false, cropped, Some(PRIMARY_1080)),
        FfmpegInputSpec::DdaGrab { gpu_zerocopy: false, .. }
    ));
    assert!(matches!(
        display_input(&cold, true, true, false, cropped, Some(PRIMARY_1080)),
        FfmpegInputSpec::GdiGrab { cap_w: 1280, cap_h: 720, x: 100, y: 50, .. }
    ));
}

// ---------------------------------------------------------------------------------------------
// Failure recovery circuit.
// ---------------------------------------------------------------------------------------------

fn recover(
    cold: &WindowsCaptureRecoveryColdPolicy,
    used_dda: bool,
    used_dda_gpu_zerocopy: bool,
    backend: WindowsEncoderBackend,
    fallback: WindowsCaptureFallbackState,
) -> WindowsCaptureRecovery {
    windows_capture_recovery_chips()
        .run(
            cold,
            WindowsCaptureRecoveryHotInput {
                intentional_restart: false,
                emitted_any_frame: false,
                used_dda,
                used_dda_gpu_zerocopy,
                backend,
                fallback,
            },
        )
        .expect("capture recovery")
}

#[test]
fn capture_recovery_routes_gpu_zerocopy_to_cpu_then_gdigrab_then_software() {
    use WindowsCaptureFailureDecision::*;
    use WindowsEncoderBackend::*;
    let cold = &DEFAULT_WINDOWS_CAPTURE_RECOVERY_COLD_POLICY;
    let mut state = WindowsCaptureFallbackState::default();
    let r1 = recover(cold, true, true, Nvenc, state);
    assert_eq!(r1.decision, FallbackToCpuDownload);
    assert!(r1.next.force_cpu_download && r1.warn.is_some());
    state = r1.next;
    let r2 = recover(cold, true, false, Nvenc, state);
    assert_eq!(r2.decision, FallbackToGdiGrab);
    state = r2.next;
    let r3 = recover(cold, false, false, Nvenc, state);
    assert_eq!(r3.decision, FallbackToSoftwareEncoder);
    assert_eq!(r3.next, WindowsCaptureFallbackState { force_software: true, force_gdi: true, force_cpu_download: true, wgc_failed: false });
    let r4 = recover(cold, false, false, Libx264, r3.next);
    assert_eq!(r4.decision, NoFallback);
    assert_eq!(r4.next, r3.next);
    assert_eq!(r4.warn, None);
    // Intentional restart / emitted frames never fall back.
    let intentional = windows_capture_recovery_chips()
        .run(cold, WindowsCaptureRecoveryHotInput {
            intentional_restart: true,
            emitted_any_frame: false,
            used_dda: true,
            used_dda_gpu_zerocopy: true,
            backend: Nvenc,
            fallback: WindowsCaptureFallbackState::default(),
        })
        .unwrap();
    assert_eq!(intentional.decision, NoFallback);
    // Exhaustive over reachable facts (gpu_zerocopy implies dda).
    for b in [Nvenc, Libx264] {
        for (dda, zc) in [(false, false), (true, false), (true, true)] {
            for cpu in [false, true] {
                for gdi in [false, true] {
                    recover(cold, dda, zc, b, WindowsCaptureFallbackState { force_software: false, force_gdi: gdi, force_cpu_download: cpu, wgc_failed: false });
                }
            }
        }
    }
}

#[test]
fn capture_recovery_row_override_changes_decision() {
    // Rule row 7: plain gdigrab zero-frame exit on hardware encoder -> software. Override to NoFallback.
    static GDI_ZERO_FRAME_KEEPS_HW: &[WindowsCaptureFailureRule] = &[
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[0],
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[1],
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[2],
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[3],
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[4],
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[5],
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[6],
        WindowsCaptureFailureRule { decision: WindowsCaptureFailureDecision::NoFallback, ..WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[7] },
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[8],
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[9],
        WINDOWS_CAPTURE_FAILURE_RECOVERY_RULES[10],
    ];
    let cold = WindowsCaptureRecoveryColdPolicy { rules: GDI_ZERO_FRAME_KEEPS_HW, ..DEFAULT_WINDOWS_CAPTURE_RECOVERY_COLD_POLICY };
    let state = WindowsCaptureFallbackState::default();
    let before = recover(&DEFAULT_WINDOWS_CAPTURE_RECOVERY_COLD_POLICY, false, false, WindowsEncoderBackend::Qsv, state);
    let after = recover(&cold, false, false, WindowsEncoderBackend::Qsv, state);
    assert!(before.next.force_software);
    assert!(!after.next.force_software);
    assert_eq!(after.decision, WindowsCaptureFailureDecision::NoFallback);
}

#[test]
fn capture_fallback_action_row_override_changes_next_state() {
    static GDI_ALSO_FORCES_SOFTWARE: &[WindowsCaptureFallbackAction] = &[
        WINDOWS_CAPTURE_FALLBACK_ACTIONS[0],
        WINDOWS_CAPTURE_FALLBACK_ACTIONS[1],
        WindowsCaptureFallbackAction { set_force_software: true, ..WINDOWS_CAPTURE_FALLBACK_ACTIONS[2] },
        WINDOWS_CAPTURE_FALLBACK_ACTIONS[3],
    ];
    let cold = WindowsCaptureRecoveryColdPolicy { actions: GDI_ALSO_FORCES_SOFTWARE, ..DEFAULT_WINDOWS_CAPTURE_RECOVERY_COLD_POLICY };
    let state = WindowsCaptureFallbackState::default();
    let before = recover(&DEFAULT_WINDOWS_CAPTURE_RECOVERY_COLD_POLICY, true, false, WindowsEncoderBackend::Nvenc, state);
    let after = recover(&cold, true, false, WindowsEncoderBackend::Nvenc, state);
    assert_eq!(before.next, WindowsCaptureFallbackState { force_gdi: true, ..state });
    assert_eq!(after.next, WindowsCaptureFallbackState { force_gdi: true, force_software: true, ..state });
}

