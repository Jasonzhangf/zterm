//! In-process Windows Graphics Capture (WGC) + D3D11 NV12 dirty-tile atlas compositor
//! + MediaFoundation hardware H.264 encoder (Phase 3 zero-copy).
//!
//! Pure geometry, dirty-tile tracking, and Annex-B packetization helpers are always
//! compiled and unit-tested on every platform. The COM/WinRT/D3D11/MF pipeline compiles
//! under `#[cfg(windows)]` and falls back cleanly to `RawPipeWindow` / `RawPipeAtlas`
//! whenever init or first-frame capture fails.

use bytes::{Bytes, BytesMut};

/// Even-aligned destination rectangle (matching Win32 `RECT` semantics: right/bottom exclusive).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct EvenRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl EvenRect {
    pub fn width(self) -> i32 {
        self.right.saturating_sub(self.left)
    }

    pub fn height(self) -> i32 {
        self.bottom.saturating_sub(self.top)
    }

    pub fn is_valid(self) -> bool {
        self.width() >= 2 && self.height() >= 2
    }
}

/// Aligns a dimension down to an even integer with a minimum of 2 (required for NV12 4:2:0).
pub fn align_even_dim(dim: u32) -> u32 {
    dim.max(2) & !1
}

/// Computes an even-aligned aspect-fit destination rect centered inside `[slot_x..slot_x+slot_w,
/// slot_y..slot_y+slot_h)` so NV12 4:2:0 chroma planes stay aligned across adjacent Atlas tiles.
pub fn align_even_rect(
    src_w: u32,
    src_h: u32,
    slot_x: u32,
    slot_y: u32,
    slot_w: u32,
    slot_h: u32,
) -> Option<EvenRect> {
    if src_w == 0 || src_h == 0 || slot_w < 2 || slot_h < 2 {
        return None;
    }
    let sx = slot_x & !1;
    let sy = slot_y & !1;
    let sw = (slot_x.saturating_add(slot_w) & !1).saturating_sub(sx);
    let sh = (slot_y.saturating_add(slot_h) & !1).saturating_sub(sy);
    if sw < 2 || sh < 2 {
        return None;
    }
    let scale = (f64::from(sw) / f64::from(src_w)).min(f64::from(sh) / f64::from(src_h));
    if !(scale.is_finite() && scale > 0.0) {
        return None;
    }
    let fit_w = ((f64::from(src_w) * scale).round() as u32)
        .clamp(2, sw)
        & !1;
    let fit_h = ((f64::from(src_h) * scale).round() as u32)
        .clamp(2, sh)
        & !1;
    let offset_x = ((sw.saturating_sub(fit_w)) / 2) & !1;
    let offset_y = ((sh.saturating_sub(fit_h)) / 2) & !1;
    let left = sx.saturating_add(offset_x) as i32;
    let top = sy.saturating_add(offset_y) as i32;
    let right = left.saturating_add(fit_w as i32);
    let bottom = top.saturating_add(fit_h as i32);
    let rect = EvenRect { left, top, right, bottom };
    rect.is_valid().then_some(rect)
}

/// Dirty-tile signature for skipping redundant GPU `VideoProcessorBlt` calls on static tiles.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AtlasTileDirtyState {
    pub seq: u64,
    pub divisor: u32,
    pub src_w: u32,
    pub src_h: u32,
    pub dest: EvenRect,
    pub rendered_once: bool,
}

impl AtlasTileDirtyState {
    pub fn needs_blit(
        &self,
        seq: u64,
        divisor: u32,
        src_w: u32,
        src_h: u32,
        dest: EvenRect,
        force_all: bool,
    ) -> bool {
        if seq == 0 || !dest.is_valid() || src_w == 0 || src_h == 0 {
            return false;
        }
        force_all
            || !self.rendered_once
            || self.seq != seq
            || self.divisor != divisor
            || self.src_w != src_w
            || self.src_h != src_h
            || self.dest != dest
    }

    pub fn mark_rendered(&mut self, seq: u64, divisor: u32, src_w: u32, src_h: u32, dest: EvenRect) {
        self.seq = seq;
        self.divisor = divisor;
        self.src_w = src_w;
        self.src_h = src_h;
        self.dest = dest;
        self.rendered_once = true;
    }
}

/// Finds the next Annex-B start code (`00 00 01` or `00 00 00 01`) starting at `from`.
pub fn find_annexb_start_code(buf: &[u8], from: usize) -> Option<(usize, usize)> {
    let mut i = from;
    while i + 3 <= buf.len() {
        if buf[i] == 0 && buf[i + 1] == 0 {
            if buf[i + 2] == 1 {
                return Some((i, 3));
            }
            if i + 4 <= buf.len() && buf[i + 2] == 0 && buf[i + 3] == 1 {
                return Some((i, 4));
            }
        }
        i += 1;
    }
    None
}

/// Scans an Annex-B H.264 access unit, strips Filler Data (NAL type 12), caches SPS/PPS,
/// and prepends cached SPS/PPS on IDR frames missing an inline SPS into a single `BytesMut`.
#[derive(Debug, Default)]
pub struct AnnexBPacketizer {
    cached_sps_pps: Vec<u8>,
}

impl AnnexBPacketizer {
    pub fn new() -> Self {
        Self { cached_sps_pps: Vec::new() }
    }

    pub fn cached_sps_pps(&self) -> &[u8] {
        &self.cached_sps_pps
    }

    pub fn packetize(&mut self, raw: &[u8]) -> Option<(Bytes, bool)> {
        let mut nal_spans: Vec<(usize, usize)> = Vec::with_capacity(8);
        let mut search_from = 0usize;
        let mut prev_start: Option<usize> = None;
        while let Some((sc_pos, sc_len)) = find_annexb_start_code(raw, search_from) {
            if let Some(start) = prev_start {
                if sc_pos > start {
                    nal_spans.push((start, sc_pos));
                }
            }
            prev_start = Some(sc_pos + sc_len);
            search_from = sc_pos + sc_len;
        }
        if let Some(start) = prev_start {
            if raw.len() > start {
                nal_spans.push((start, raw.len()));
            }
        }
        if nal_spans.is_empty() {
            return None;
        }

        let mut has_sps = false;
        let mut has_idr = false;
        let mut has_vcl = false;
        let mut seen_sps_pps: Vec<u8> = Vec::new();
        let mut payload_len = 0usize;

        for &(s, e) in &nal_spans {
            let nal = &raw[s..e];
            let Some(&hdr) = nal.first() else {
                continue;
            };
            let nal_type = hdr & 0x1f;
            if nal_type == 12 {
                continue;
            }
            match nal_type {
                7 => {
                    has_sps = true;
                    seen_sps_pps.clear();
                    seen_sps_pps.extend_from_slice(&[0, 0, 0, 1]);
                    seen_sps_pps.extend_from_slice(nal);
                }
                8 if !seen_sps_pps.is_empty() => {
                    seen_sps_pps.extend_from_slice(&[0, 0, 0, 1]);
                    seen_sps_pps.extend_from_slice(nal);
                }
                5 => {
                    has_idr = true;
                    has_vcl = true;
                }
                1 => {
                    has_vcl = true;
                }
                _ => {}
            }
            payload_len = payload_len.saturating_add(4 + nal.len());
        }

        if !seen_sps_pps.is_empty() {
            self.cached_sps_pps = seen_sps_pps;
        }
        if !has_vcl || payload_len == 0 {
            return None;
        }

        let prepend_sps_pps = has_idr && !has_sps && !self.cached_sps_pps.is_empty();
        let total_cap = payload_len + if prepend_sps_pps { self.cached_sps_pps.len() } else { 0 };
        let mut out = BytesMut::with_capacity(total_cap);
        if prepend_sps_pps {
            out.extend_from_slice(&self.cached_sps_pps);
        }
        for &(s, e) in &nal_spans {
            let nal = &raw[s..e];
            let Some(&hdr) = nal.first() else {
                continue;
            };
            if (hdr & 0x1f) == 12 {
                continue;
            }
            out.extend_from_slice(&[0, 0, 0, 1]);
            out.extend_from_slice(nal);
        }
        Some((out.freeze(), has_idr))
    }
}

/// Outcome of one in-process WGC + D3D11 NV12 + MF H.264 capture attempt.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WgcSessionOutcome {
    /// Session emitted frames and exited cleanly (stop or intentional restart).
    Completed { emitted_frames: u64 },
    /// Init or first-frame failed; caller should set `fallback.wgc_failed = true`.
    FallbackRequired { reason: String },
}

#[cfg(windows)]
pub(crate) struct WgcSessionParams<'a> {
    pub out_w: u32,
    pub out_h: u32,
    pub fps: u32,
    pub bitrate_bps: u32,
    pub keyframe_interval_sec: u32,
    pub shows_cursor: bool,
    pub game_mode: bool,
    /// Layout in `[pid, window_id, dest_x, dest_y, dest_w, dest_h]` tuples.
    pub tiles: &'a [[u32; 6]],
    pub stop_flag: &'a std::sync::atomic::AtomicBool,
    pub restart_flag: &'a std::sync::atomic::AtomicBool,
    pub live_bitrate_bps: &'a std::sync::atomic::AtomicU32,
    pub live_force_keyframe: &'a std::sync::atomic::AtomicBool,
}

#[cfg(windows)]
mod win_impl {
    use super::{
        align_even_dim, align_even_rect, AnnexBPacketizer, AtlasTileDirtyState,
        WgcSessionOutcome, WgcSessionParams,
    };
    use crate::EncodedFrame;
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};
    use windows::core::{Interface, VARIANT};
    use windows::Graphics::Capture::{
        Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
    };
    use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
    use windows::Graphics::DirectX::DirectXPixelFormat;
    use windows::Graphics::SizeInt32;
    use windows::Win32::Foundation::{BOOL, HWND, RECT, RPC_E_CHANGED_MODE};
    use windows::Win32::Graphics::Direct3D::{
        D3D_DRIVER_TYPE_HARDWARE, D3D_FEATURE_LEVEL_11_0, D3D_FEATURE_LEVEL_11_1,
    };
    use windows::Win32::Graphics::Direct3D11::{
        D3D11CreateDevice, ID3D11Device, ID3D11DeviceContext, ID3D11Multithread, ID3D11Resource,
        ID3D11Texture2D, ID3D11VideoContext, ID3D11VideoDevice, ID3D11VideoProcessor,
        ID3D11VideoProcessorEnumerator, ID3D11VideoProcessorInputView,
        ID3D11VideoProcessorOutputView, D3D11_BIND_RENDER_TARGET, D3D11_BIND_SHADER_RESOURCE,
        D3D11_BIND_VIDEO_ENCODER, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        D3D11_CREATE_DEVICE_VIDEO_SUPPORT, D3D11_SDK_VERSION, D3D11_SUBRESOURCE_DATA,
        D3D11_TEX2D_VPIV, D3D11_TEX2D_VPOV, D3D11_TEXTURE2D_DESC, D3D11_USAGE_DEFAULT,
        D3D11_VIDEO_COLOR, D3D11_VIDEO_COLOR_0, D3D11_VIDEO_COLOR_YCbCrA,
        D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE, D3D11_VIDEO_PROCESSOR_COLOR_SPACE,
        D3D11_VIDEO_PROCESSOR_CONTENT_DESC, D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC,
        D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0, D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC,
        D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0, D3D11_VIDEO_PROCESSOR_STREAM,
        D3D11_VIDEO_USAGE_PLAYBACK_NORMAL, D3D11_VPIV_DIMENSION_TEXTURE2D,
        D3D11_VPOV_DIMENSION_TEXTURE2D,
    };
    use windows::Win32::Graphics::Dxgi::Common::{
        DXGI_FORMAT_B8G8R8A8_UNORM, DXGI_FORMAT_NV12, DXGI_RATIONAL, DXGI_SAMPLE_DESC,
    };
    use windows::Win32::Graphics::Dxgi::IDXGIDevice;
    use windows::Win32::Media::MediaFoundation::{
        eAVEncCommonRateControlMode_CBR, eAVEncH264VProfile_Main, ICodecAPI, IMFActivate,
        IMFDXGIDeviceManager, IMFMediaBuffer, IMFMediaEventGenerator, IMFMediaType, IMFSample,
        IMFTransform, METransformHaveOutput, METransformNeedInput, MFCreateDXGIDeviceManager,
        MFCreateDXGISurfaceBuffer, MFCreateMediaType, MFCreateMemoryBuffer, MFCreateSample,
        MFMediaType_Video, MFShutdown, MFStartup, MFTEnumEx, MFVideoFormat_H264,
        MFVideoFormat_NV12, MFVideoInterlace_Progressive, MFVideoPrimaries_BT709,
        MFVideoTransFunc_709, MFVideoTransferMatrix_BT709, CODECAPI_AVEncCommonMeanBitRate,
        CODECAPI_AVEncCommonRateControlMode, CODECAPI_AVEncMPVGOPSize,
        CODECAPI_AVEncVideoForceKeyFrame, CODECAPI_AVLowLatencyMode, MFSTARTUP_NOSOCKET,
        MFT_CATEGORY_VIDEO_ENCODER, MFT_ENUM_FLAG_HARDWARE, MFT_ENUM_FLAG_SORTANDFILTER,
        MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, MFT_MESSAGE_NOTIFY_END_OF_STREAM,
        MFT_MESSAGE_NOTIFY_END_STREAMING, MFT_MESSAGE_NOTIFY_START_OF_STREAM,
        MFT_MESSAGE_SET_D3D_MANAGER, MFT_OUTPUT_DATA_BUFFER, MFT_OUTPUT_STREAM_PROVIDES_SAMPLES,
        MFT_REGISTER_TYPE_INFO, MF_EVENT_FLAG_NO_WAIT, MF_E_NO_EVENTS_AVAILABLE,
        MF_E_TRANSFORM_NEED_MORE_INPUT, MF_E_TRANSFORM_STREAM_CHANGE, MF_MT_ALL_SAMPLES_INDEPENDENT,
        MF_MT_AVG_BITRATE, MF_MT_FRAME_RATE, MF_MT_FRAME_SIZE, MF_MT_INTERLACE_MODE,
        MF_MT_MAJOR_TYPE, MF_MT_MPEG2_PROFILE, MF_MT_PIXEL_ASPECT_RATIO, MF_MT_SUBTYPE,
        MF_MT_TRANSFER_FUNCTION, MF_MT_VIDEO_NOMINAL_RANGE, MF_MT_VIDEO_PRIMARIES,
        MF_MT_YUV_MATRIX, MF_TRANSFORM_ASYNC, MF_TRANSFORM_ASYNC_UNLOCK, MF_VERSION,
        MFNominalRange_16_235,
    };
    use windows::Win32::System::Com::CoTaskMemFree;
    use windows::Win32::System::WinRT::Direct3D11::{
        CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
    };
    use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
    use windows::Win32::System::WinRT::{RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED};

    const FIRST_FRAME_TIMEOUT: Duration = Duration::from_millis(2500);
    const IDLE_SLEEP: Duration = Duration::from_millis(2);
    const ENC_RING_SIZE: usize = 2;

    #[inline]
    fn pack_u64_pair(hi: u32, lo: u32) -> u64 {
        (u64::from(hi) << 32) | u64::from(lo)
    }

    struct RoApartmentGuard {
        uninit: bool,
    }

    impl RoApartmentGuard {
        fn init_mta() -> anyhow::Result<Self> {
            match unsafe { RoInitialize(RO_INIT_MULTITHREADED) } {
                Ok(()) => Ok(Self { uninit: true }),
                Err(err) if err.code() == RPC_E_CHANGED_MODE => Ok(Self { uninit: false }),
                Err(err) => anyhow::bail!("RoInitialize(RO_INIT_MULTITHREADED) failed: {err}"),
            }
        }
    }

    impl Drop for RoApartmentGuard {
        fn drop(&mut self) {
            if self.uninit {
                unsafe { RoUninitialize() };
            }
        }
    }

    struct MfRuntimeGuard;

    impl MfRuntimeGuard {
        fn startup() -> anyhow::Result<Self> {
            unsafe {
                MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET)
                    .map_err(|e| anyhow::anyhow!("MFStartup failed: {e}"))?;
            }
            Ok(Self)
        }
    }

    impl Drop for MfRuntimeGuard {
        fn drop(&mut self) {
            unsafe {
                let _ = MFShutdown();
            }
        }
    }

    struct MfActivateArrayGuard {
        ptr: *mut Option<IMFActivate>,
        count: u32,
    }

    impl MfActivateArrayGuard {
        fn as_slice(&self) -> &[Option<IMFActivate>] {
            if self.ptr.is_null() || self.count == 0 {
                &[]
            } else {
                unsafe { std::slice::from_raw_parts(self.ptr, self.count as usize) }
            }
        }
    }

    impl Drop for MfActivateArrayGuard {
        fn drop(&mut self) {
            if !self.ptr.is_null() {
                unsafe {
                    for i in 0..self.count as usize {
                        core::ptr::drop_in_place(self.ptr.add(i));
                    }
                    CoTaskMemFree(Some(self.ptr.cast()));
                }
            }
        }
    }

    struct D3d11Context {
        device: ID3D11Device,
        context: ID3D11DeviceContext,
        video_device: ID3D11VideoDevice,
        video_context: ID3D11VideoContext,
        winrt_device: IDirect3DDevice,
    }

    impl D3d11Context {
        fn new() -> anyhow::Result<Self> {
            let feature_levels = [D3D_FEATURE_LEVEL_11_1, D3D_FEATURE_LEVEL_11_0];
            let mut device_opt: Option<ID3D11Device> = None;
            let mut context_opt: Option<ID3D11DeviceContext> = None;
            unsafe {
                D3D11CreateDevice(
                    None,
                    D3D_DRIVER_TYPE_HARDWARE,
                    None,
                    D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_VIDEO_SUPPORT,
                    Some(&feature_levels),
                    D3D11_SDK_VERSION,
                    Some(&mut device_opt),
                    None,
                    Some(&mut context_opt),
                )
                .map_err(|e| anyhow::anyhow!("D3D11CreateDevice failed: {e}"))?;
            }
            let device = device_opt.ok_or_else(|| anyhow::anyhow!("D3D11 device missing"))?;
            let context = context_opt.ok_or_else(|| anyhow::anyhow!("D3D11 context missing"))?;

            let multithread: ID3D11Multithread = device
                .cast()
                .map_err(|e| anyhow::anyhow!("ID3D11Multithread unavailable: {e}"))?;
            unsafe {
                let _ = multithread.SetMultithreadProtected(true);
            }

            let video_device: ID3D11VideoDevice = device
                .cast()
                .map_err(|e| anyhow::anyhow!("ID3D11VideoDevice unavailable: {e}"))?;
            let video_context: ID3D11VideoContext = context
                .cast()
                .map_err(|e| anyhow::anyhow!("ID3D11VideoContext unavailable: {e}"))?;
            let dxgi_device: IDXGIDevice = device
                .cast()
                .map_err(|e| anyhow::anyhow!("IDXGIDevice unavailable: {e}"))?;
            let inspectable = unsafe {
                CreateDirect3D11DeviceFromDXGIDevice(&dxgi_device)
                    .map_err(|e| anyhow::anyhow!("CreateDirect3D11DeviceFromDXGIDevice failed: {e}"))?
            };
            let winrt_device: IDirect3DDevice = inspectable
                .cast()
                .map_err(|e| anyhow::anyhow!("IDirect3DDevice cast failed: {e}"))?;

            Ok(Self {
                device,
                context,
                video_device,
                video_context,
                winrt_device,
            })
        }
    }

    struct WgcTileCapture {
        slot_x: u32,
        slot_y: u32,
        slot_w: u32,
        slot_h: u32,
        item: GraphicsCaptureItem,
        pool: Direct3D11CaptureFramePool,
        session: GraphicsCaptureSession,
        pool_size: SizeInt32,
        latest_tex: Option<ID3D11Texture2D>,
        latest_size: (u32, u32),
        seq: u64,
        dirty: AtlasTileDirtyState,
    }

    impl WgcTileCapture {
        fn start(
            winrt_device: &IDirect3DDevice,
            tile: [u32; 6],
            shows_cursor: bool,
        ) -> anyhow::Result<Self> {
            let [_, wid, slot_x, slot_y, slot_w, slot_h] = tile;
            if wid == 0 {
                anyhow::bail!("WGC target window handle is zero");
            }
            let interop: IGraphicsCaptureItemInterop =
                windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
                    .map_err(|e| anyhow::anyhow!("IGraphicsCaptureItemInterop unavailable: {e}"))?;
            let hwnd = HWND(wid as isize as *mut core::ffi::c_void);
            let item: GraphicsCaptureItem = unsafe {
                interop
                    .CreateForWindow(hwnd)
                    .map_err(|e| anyhow::anyhow!("CreateForWindow({wid}) failed: {e}"))?
            };
            let item_size = item
                .Size()
                .map_err(|e| anyhow::anyhow!("GraphicsCaptureItem::Size failed: {e}"))?;
            let safe_size = SizeInt32 {
                Width: item_size.Width.max(2),
                Height: item_size.Height.max(2),
            };
            let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
                winrt_device,
                DirectXPixelFormat::B8G8R8A8UIntNormalized,
                2,
                safe_size,
            )
            .map_err(|e| anyhow::anyhow!("CreateFreeThreaded failed: {e}"))?;
            let session = pool
                .CreateCaptureSession(&item)
                .map_err(|e| anyhow::anyhow!("CreateCaptureSession failed: {e}"))?;
            // Best-effort border & cursor settings (older Windows 10 builds may reject border API).
            let _ = session.SetIsBorderRequired(false);
            let _ = session.SetIsCursorCaptureEnabled(shows_cursor);
            session
                .StartCapture()
                .map_err(|e| anyhow::anyhow!("StartCapture failed: {e}"))?;
            Ok(Self {
                slot_x,
                slot_y,
                slot_w,
                slot_h,
                item,
                pool,
                session,
                pool_size: safe_size,
                latest_tex: None,
                latest_size: (0, 0),
                seq: 0,
                dirty: AtlasTileDirtyState::default(),
            })
        }

        fn poll_latest(&mut self, winrt_device: &IDirect3DDevice) {
            let mut newest = None;
            loop {
                match self.pool.TryGetNextFrame() {
                    Ok(frame) => {
                        newest = Some(frame);
                    }
                    Err(_) => break,
                }
            }
            let Some(frame) = newest else {
                return;
            };
            let content_size = frame.ContentSize().unwrap_or(self.pool_size);
            let extracted = frame.Surface().ok().and_then(|surface| {
                let access = surface.cast::<IDirect3DDxgiInterfaceAccess>().ok()?;
                let tex: ID3D11Texture2D = unsafe { access.GetInterface().ok()? };
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                unsafe { tex.GetDesc(&mut desc) };
                (desc.Width >= 2 && desc.Height >= 2).then_some((tex, desc.Width, desc.Height))
            });
            // Drop the WGC frame before recreating the pool on resize.
            drop(frame);
            if content_size.Width >= 2
                && content_size.Height >= 2
                && (content_size.Width != self.pool_size.Width
                    || content_size.Height != self.pool_size.Height)
            {
                let _ = self.pool.Recreate(
                    winrt_device,
                    DirectXPixelFormat::B8G8R8A8UIntNormalized,
                    2,
                    content_size,
                );
                self.pool_size = content_size;
            }
            if let Some((tex, width, height)) = extracted {
                self.latest_tex = Some(tex);
                self.latest_size = (width, height);
                self.seq = self.seq.wrapping_add(1).max(1);
            }
        }

        fn set_cursor_enabled(&self, enabled: bool) {
            let _ = self.session.SetIsCursorCaptureEnabled(enabled);
        }

        fn _item_alive(&self) -> bool {
            self.item.Size().is_ok()
        }
    }

    impl Drop for WgcTileCapture {
        fn drop(&mut self) {
            let _ = self.session.Close();
            let _ = self.pool.Close();
        }
    }

    struct Nv12Compositor {
        out_w: u32,
        out_h: u32,
        enumerator: ID3D11VideoProcessorEnumerator,
        processor: ID3D11VideoProcessor,
        nv12_canvas: ID3D11Texture2D,
        output_view: ID3D11VideoProcessorOutputView,
        enc_ring: [ID3D11Texture2D; ENC_RING_SIZE],
        enc_idx: usize,
        black_bg_tex: ID3D11Texture2D,
        black_bg_view: ID3D11VideoProcessorInputView,
        needs_full_clear: bool,
    }

    impl Nv12Compositor {
        fn new(d3d: &D3d11Context, out_w: u32, out_h: u32, fps: u32) -> anyhow::Result<Self> {
            let out_w = align_even_dim(out_w);
            let out_h = align_even_dim(out_h);
            let content_desc = D3D11_VIDEO_PROCESSOR_CONTENT_DESC {
                InputFrameFormat: D3D11_VIDEO_FRAME_FORMAT_PROGRESSIVE,
                InputFrameRate: DXGI_RATIONAL { Numerator: fps.max(1), Denominator: 1 },
                InputWidth: out_w,
                InputHeight: out_h,
                OutputFrameRate: DXGI_RATIONAL { Numerator: fps.max(1), Denominator: 1 },
                OutputWidth: out_w,
                OutputHeight: out_h,
                Usage: D3D11_VIDEO_USAGE_PLAYBACK_NORMAL,
            };
            let enumerator = unsafe {
                d3d.video_device
                    .CreateVideoProcessorEnumerator(&content_desc)
                    .map_err(|e| anyhow::anyhow!("CreateVideoProcessorEnumerator failed: {e}"))?
            };
            let processor = unsafe {
                d3d.video_device
                    .CreateVideoProcessor(&enumerator, 0)
                    .map_err(|e| anyhow::anyhow!("CreateVideoProcessor failed: {e}"))?
            };
            // Input BGRA full range (0..255). Output NV12 BT.709 video range (16..235).
            let in_cs = D3D11_VIDEO_PROCESSOR_COLOR_SPACE {
                _bitfield: (1 << 2) | (2 << 4),
            };
            let out_cs = D3D11_VIDEO_PROCESSOR_COLOR_SPACE {
                _bitfield: (1 << 2) | (1 << 4),
            };
            let bg_color = D3D11_VIDEO_COLOR {
                Anonymous: D3D11_VIDEO_COLOR_0 {
                    YCbCr: D3D11_VIDEO_COLOR_YCbCrA {
                        Y: 16.0 / 255.0,
                        Cb: 128.0 / 255.0,
                        Cr: 128.0 / 255.0,
                        A: 1.0,
                    },
                },
            };
            unsafe {
                d3d.video_context
                    .VideoProcessorSetStreamColorSpace(&processor, 0, &in_cs);
                d3d.video_context
                    .VideoProcessorSetOutputColorSpace(&processor, &out_cs);
                d3d.video_context
                    .VideoProcessorSetOutputBackgroundColor(&processor, true, &bg_color);
            }

            let nv12_desc = D3D11_TEXTURE2D_DESC {
                Width: out_w,
                Height: out_h,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_NV12,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: (D3D11_BIND_RENDER_TARGET.0 | D3D11_BIND_VIDEO_ENCODER.0) as u32,
                CPUAccessFlags: 0,
                MiscFlags: 0,
            };
            let mut nv12_canvas_opt = None;
            unsafe {
                d3d.device
                    .CreateTexture2D(&nv12_desc, None, Some(&mut nv12_canvas_opt))
                    .map_err(|e| anyhow::anyhow!("CreateTexture2D(NV12 canvas) failed: {e}"))?;
            }
            let nv12_canvas =
                nv12_canvas_opt.ok_or_else(|| anyhow::anyhow!("NV12 canvas missing"))?;

            let mut ring_0 = None;
            let mut ring_1 = None;
            unsafe {
                d3d.device
                    .CreateTexture2D(&nv12_desc, None, Some(&mut ring_0))
                    .map_err(|e| anyhow::anyhow!("CreateTexture2D(NV12 enc 0) failed: {e}"))?;
                d3d.device
                    .CreateTexture2D(&nv12_desc, None, Some(&mut ring_1))
                    .map_err(|e| anyhow::anyhow!("CreateTexture2D(NV12 enc 1) failed: {e}"))?;
            }
            let enc_ring = [
                ring_0.ok_or_else(|| anyhow::anyhow!("NV12 enc 0 missing"))?,
                ring_1.ok_or_else(|| anyhow::anyhow!("NV12 enc 1 missing"))?,
            ];

            let pov_desc = D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC {
                ViewDimension: D3D11_VPOV_DIMENSION_TEXTURE2D,
                Anonymous: D3D11_VIDEO_PROCESSOR_OUTPUT_VIEW_DESC_0 {
                    Texture2D: D3D11_TEX2D_VPOV { MipSlice: 0 },
                },
            };
            let canvas_res: ID3D11Resource = nv12_canvas.cast()?;
            let mut output_view_opt = None;
            unsafe {
                d3d.video_device
                    .CreateVideoProcessorOutputView(
                        &canvas_res,
                        &enumerator,
                        &pov_desc,
                        Some(&mut output_view_opt),
                    )
                    .map_err(|e| anyhow::anyhow!("CreateVideoProcessorOutputView failed: {e}"))?;
            }
            let output_view =
                output_view_opt.ok_or_else(|| anyhow::anyhow!("VideoProcessorOutputView missing"))?;

            // Tiny 2x2 opaque black BGRA texture for driver-safe letterbox clears.
            let black_pixels: [u8; 16] = [
                0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255,
            ];
            let black_desc = D3D11_TEXTURE2D_DESC {
                Width: 2,
                Height: 2,
                MipLevels: 1,
                ArraySize: 1,
                Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                Usage: D3D11_USAGE_DEFAULT,
                BindFlags: D3D11_BIND_SHADER_RESOURCE.0 as u32,
                CPUAccessFlags: 0,
                MiscFlags: 0,
            };
            let init_data = D3D11_SUBRESOURCE_DATA {
                pSysMem: black_pixels.as_ptr().cast(),
                SysMemPitch: 8,
                SysMemSlicePitch: 0,
            };
            let mut black_bg_opt = None;
            unsafe {
                d3d.device
                    .CreateTexture2D(&black_desc, Some(&init_data), Some(&mut black_bg_opt))
                    .map_err(|e| anyhow::anyhow!("CreateTexture2D(black bg) failed: {e}"))?;
            }
            let black_bg_tex =
                black_bg_opt.ok_or_else(|| anyhow::anyhow!("black bg texture missing"))?;
            let black_bg_view = Self::create_input_view(d3d, &enumerator, &black_bg_tex)?;

            Ok(Self {
                out_w,
                out_h,
                enumerator,
                processor,
                nv12_canvas,
                output_view,
                enc_ring,
                enc_idx: 0,
                black_bg_tex,
                black_bg_view,
                needs_full_clear: true,
            })
        }

        fn create_input_view(
            d3d: &D3d11Context,
            enumerator: &ID3D11VideoProcessorEnumerator,
            tex: &ID3D11Texture2D,
        ) -> anyhow::Result<ID3D11VideoProcessorInputView> {
            let piv_desc = D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC {
                FourCC: 0,
                ViewDimension: D3D11_VPIV_DIMENSION_TEXTURE2D,
                Anonymous: D3D11_VIDEO_PROCESSOR_INPUT_VIEW_DESC_0 {
                    Texture2D: D3D11_TEX2D_VPIV { MipSlice: 0, ArraySlice: 0 },
                },
            };
            let res: ID3D11Resource = tex.cast()?;
            let mut view_opt = None;
            unsafe {
                d3d.video_device
                    .CreateVideoProcessorInputView(&res, enumerator, &piv_desc, Some(&mut view_opt))
                    .map_err(|e| anyhow::anyhow!("CreateVideoProcessorInputView failed: {e}"))?;
            }
            view_opt.ok_or_else(|| anyhow::anyhow!("VideoProcessorInputView missing"))
        }

        fn blit_rect(
            &self,
            d3d: &D3d11Context,
            input_view: &ID3D11VideoProcessorInputView,
            src_rect: RECT,
            dest_rect: RECT,
            output_target: RECT,
            frame_idx: u32,
        ) -> anyhow::Result<()> {
            let mut stream = D3D11_VIDEO_PROCESSOR_STREAM {
                Enable: BOOL(1),
                OutputIndex: 0,
                InputFrameOrField: 0,
                PastFrames: 0,
                FutureFrames: 0,
                ppPastSurfaces: core::ptr::null_mut(),
                pInputSurface: core::mem::ManuallyDrop::new(Some(input_view.clone())),
                ppFutureSurfaces: core::ptr::null_mut(),
                ppPastSurfacesRight: core::ptr::null_mut(),
                pInputSurfaceRight: core::mem::ManuallyDrop::new(None),
                ppFutureSurfacesRight: core::ptr::null_mut(),
            };
            let res = unsafe {
                d3d.video_context
                    .VideoProcessorSetOutputTargetRect(&self.processor, true, Some(&output_target));
                d3d.video_context
                    .VideoProcessorSetStreamSourceRect(&self.processor, 0, true, Some(&src_rect));
                d3d.video_context
                    .VideoProcessorSetStreamDestRect(&self.processor, 0, true, Some(&dest_rect));
                let blt = d3d.video_context.VideoProcessorBlt(
                    &self.processor,
                    &self.output_view,
                    frame_idx,
                    core::slice::from_ref(&stream),
                );
                core::mem::ManuallyDrop::drop(&mut stream.pInputSurface);
                core::mem::ManuallyDrop::drop(&mut stream.pInputSurfaceRight);
                blt
            };
            res.map_err(|e| anyhow::anyhow!("VideoProcessorBlt failed: {e}"))
        }

        fn composite_dirty_tiles(
            &mut self,
            d3d: &D3d11Context,
            tiles: &mut [WgcTileCapture],
            frame_idx: u32,
        ) -> anyhow::Result<bool> {
            let mut blitted_any = false;
            let force_all = self.needs_full_clear;
            if force_all {
                let full = RECT {
                    left: 0,
                    top: 0,
                    right: self.out_w as i32,
                    bottom: self.out_h as i32,
                };
                let src = RECT { left: 0, top: 0, right: 2, bottom: 2 };
                self.blit_rect(d3d, &self.black_bg_view, src, full, full, frame_idx)?;
                self.needs_full_clear = false;
            }
            for tile in tiles.iter_mut() {
                let (src_w, src_h) = tile.latest_size;
                let Some(dest) = align_even_rect(
                    src_w,
                    src_h,
                    tile.slot_x,
                    tile.slot_y,
                    tile.slot_w,
                    tile.slot_h,
                ) else {
                    continue;
                };
                if !tile.dirty.needs_blit(tile.seq, 1, src_w, src_h, dest, force_all) {
                    continue;
                }
                let Some(ref tex) = tile.latest_tex else {
                    continue;
                };
                if !force_all && tile.dirty.rendered_once && tile.dirty.dest != dest {
                    let slot_x = (tile.slot_x & !1) as i32;
                    let slot_y = (tile.slot_y & !1) as i32;
                    let slot_r = (tile.slot_x.saturating_add(tile.slot_w) & !1).min(self.out_w) as i32;
                    let slot_b = (tile.slot_y.saturating_add(tile.slot_h) & !1).min(self.out_h) as i32;
                    if slot_r.saturating_sub(slot_x) >= 2 && slot_b.saturating_sub(slot_y) >= 2 {
                        let slot_rect = RECT {
                            left: slot_x,
                            top: slot_y,
                            right: slot_r,
                            bottom: slot_b,
                        };
                        let src_bg = RECT { left: 0, top: 0, right: 2, bottom: 2 };
                        self.blit_rect(d3d, &self.black_bg_view, src_bg, slot_rect, slot_rect, frame_idx)?;
                    }
                }
                let input_view = Self::create_input_view(d3d, &self.enumerator, tex)?;
                let src_rect = RECT {
                    left: 0,
                    top: 0,
                    right: src_w as i32,
                    bottom: src_h as i32,
                };
                let dest_rect = RECT {
                    left: dest.left,
                    top: dest.top,
                    right: dest.right,
                    bottom: dest.bottom,
                };
                self.blit_rect(d3d, &input_view, src_rect, dest_rect, dest_rect, frame_idx)?;
                tile.dirty.mark_rendered(tile.seq, 1, src_w, src_h, dest);
                blitted_any = true;
            }
            let _ = &self.black_bg_tex;
            Ok(blitted_any)
        }

        /// Snapshots the persistent NV12 canvas into the next GPU encoder ring surface
        /// so async hardware MFT reads cannot race with subsequent dirty-tile blits.
        fn snapshot_for_encode(&mut self, d3d: &D3d11Context) -> ID3D11Texture2D {
            let dst = self.enc_ring[self.enc_idx].clone();
            self.enc_idx = (self.enc_idx + 1) % ENC_RING_SIZE;
            unsafe {
                let src_res: ID3D11Resource = self.nv12_canvas.cast().expect("canvas resource");
                let dst_res: ID3D11Resource = dst.cast().expect("enc ring resource");
                d3d.context.CopyResource(&dst_res, &src_res);
            }
            dst
        }
    }

    struct MfH264Encoder {
        mft: IMFTransform,
        codec_api: Option<ICodecAPI>,
        _device_mgr: IMFDXGIDeviceManager,
        event_gen: Option<IMFMediaEventGenerator>,
        async_mode: bool,
        need_input_tokens: u32,
        mft_provides_samples: bool,
        output_buf_size: u32,
        packetizer: AnnexBPacketizer,
        out_w: u32,
        out_h: u32,
        fps: u32,
        bitrate_bps: u32,
        gop: u32,
    }

    impl MfH264Encoder {
        fn new(
            d3d: &D3d11Context,
            out_w: u32,
            out_h: u32,
            fps: u32,
            bitrate_bps: u32,
            gop: u32,
        ) -> anyhow::Result<Self> {
            let in_info = MFT_REGISTER_TYPE_INFO {
                guidMajorType: MFMediaType_Video,
                guidSubtype: MFVideoFormat_NV12,
            };
            let out_info = MFT_REGISTER_TYPE_INFO {
                guidMajorType: MFMediaType_Video,
                guidSubtype: MFVideoFormat_H264,
            };
            let mut raw_activates: *mut Option<IMFActivate> = core::ptr::null_mut();
            let mut count: u32 = 0;
            unsafe {
                MFTEnumEx(
                    MFT_CATEGORY_VIDEO_ENCODER,
                    MFT_ENUM_FLAG_HARDWARE | MFT_ENUM_FLAG_SORTANDFILTER,
                    Some(&in_info),
                    Some(&out_info),
                    &mut raw_activates,
                    &mut count,
                )
                .map_err(|e| anyhow::anyhow!("MFTEnumEx hardware H.264 failed: {e}"))?;
            }
            let activates = MfActivateArrayGuard { ptr: raw_activates, count };
            if activates.as_slice().is_empty() {
                anyhow::bail!("No hardware H.264 MediaFoundation encoder available");
            }

            let mut last_err = anyhow::anyhow!("All hardware H.264 MFT candidates failed");
            for act_opt in activates.as_slice() {
                let Some(ref act) = act_opt else {
                    continue;
                };
                match Self::try_init_candidate(d3d, act, out_w, out_h, fps, bitrate_bps, gop) {
                    Ok(enc) => return Ok(enc),
                    Err(err) => {
                        tracing::debug!(%err, "skipping hardware H.264 MFT candidate");
                        last_err = err;
                    }
                }
            }
            Err(last_err)
        }

        fn try_init_candidate(
            d3d: &D3d11Context,
            activate: &IMFActivate,
            out_w: u32,
            out_h: u32,
            fps: u32,
            bitrate_bps: u32,
            gop: u32,
        ) -> anyhow::Result<Self> {
            let mft: IMFTransform = unsafe {
                activate
                    .ActivateObject()
                    .map_err(|e| anyhow::anyhow!("ActivateObject failed: {e}"))?
            };

            let mut async_mode = false;
            let mut event_gen: Option<IMFMediaEventGenerator> = None;
            if let Ok(attrs) = unsafe { mft.GetAttributes() } {
                let is_async = unsafe { attrs.GetUINT32(&MF_TRANSFORM_ASYNC).unwrap_or(0) } != 0;
                if is_async {
                    unsafe {
                        attrs
                            .SetUINT32(&MF_TRANSFORM_ASYNC_UNLOCK, 1)
                            .map_err(|e| anyhow::anyhow!("MF_TRANSFORM_ASYNC_UNLOCK failed: {e}"))?;
                    }
                    event_gen = Some(
                        mft.cast()
                            .map_err(|e| anyhow::anyhow!("IMFMediaEventGenerator cast failed: {e}"))?,
                    );
                    async_mode = true;
                }
            }

            let mut reset_token: u32 = 0;
            let mut mgr_opt: Option<IMFDXGIDeviceManager> = None;
            unsafe {
                MFCreateDXGIDeviceManager(&mut reset_token, &mut mgr_opt)
                    .map_err(|e| anyhow::anyhow!("MFCreateDXGIDeviceManager failed: {e}"))?;
            }
            let device_mgr =
                mgr_opt.ok_or_else(|| anyhow::anyhow!("IMFDXGIDeviceManager missing"))?;
            unsafe {
                device_mgr
                    .ResetDevice(&d3d.device, reset_token)
                    .map_err(|e| anyhow::anyhow!("IMFDXGIDeviceManager::ResetDevice failed: {e}"))?;
                let mgr_raw = device_mgr.as_raw() as usize;
                mft.ProcessMessage(MFT_MESSAGE_SET_D3D_MANAGER, mgr_raw)
                    .map_err(|e| anyhow::anyhow!("MFT_MESSAGE_SET_D3D_MANAGER failed: {e}"))?;
            }

            let codec_api: Option<ICodecAPI> = mft.cast().ok();
            if let Some(ref api) = codec_api {
                unsafe {
                    let _ = api.SetValue(&CODECAPI_AVLowLatencyMode, &VARIANT::from(true));
                    let _ = api.SetValue(
                        &CODECAPI_AVEncCommonRateControlMode,
                        &VARIANT::from(eAVEncCommonRateControlMode_CBR.0 as u32),
                    );
                    let _ = api.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &VARIANT::from(bitrate_bps));
                    let _ = api.SetValue(&CODECAPI_AVEncMPVGOPSize, &VARIANT::from(gop.max(fps)));
                }
            }

            Self::configure_output_type(&mft, out_w, out_h, fps, bitrate_bps)?;
            Self::configure_input_type(&mft, out_w, out_h, fps)?;

            let out_stream_info = unsafe {
                mft.GetOutputStreamInfo(0)
                    .map_err(|e| anyhow::anyhow!("GetOutputStreamInfo failed: {e}"))?
            };
            let mft_provides_samples =
                (out_stream_info.dwFlags & MFT_OUTPUT_STREAM_PROVIDES_SAMPLES.0 as u32) != 0;
            let output_buf_size = out_stream_info
                .cbSize
                .max(out_w.saturating_mul(out_h).saturating_mul(2))
                .max(256 * 1024);

            unsafe {
                mft.ProcessMessage(MFT_MESSAGE_NOTIFY_BEGIN_STREAMING, 0)
                    .map_err(|e| anyhow::anyhow!("MFT_MESSAGE_NOTIFY_BEGIN_STREAMING failed: {e}"))?;
                mft.ProcessMessage(MFT_MESSAGE_NOTIFY_START_OF_STREAM, 0)
                    .map_err(|e| anyhow::anyhow!("MFT_MESSAGE_NOTIFY_START_OF_STREAM failed: {e}"))?;
            }

            Ok(Self {
                mft,
                codec_api,
                _device_mgr: device_mgr,
                event_gen,
                async_mode,
                need_input_tokens: if async_mode { 0 } else { 1 },
                mft_provides_samples,
                output_buf_size,
                packetizer: AnnexBPacketizer::new(),
                out_w,
                out_h,
                fps,
                bitrate_bps,
                gop,
            })
        }

        fn configure_output_type(
            mft: &IMFTransform,
            out_w: u32,
            out_h: u32,
            fps: u32,
            bitrate_bps: u32,
        ) -> anyhow::Result<()> {
            let out_type: IMFMediaType = unsafe { MFCreateMediaType()? };
            unsafe {
                out_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                out_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)?;
                out_type.SetUINT32(&MF_MT_AVG_BITRATE, bitrate_bps)?;
                out_type.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                out_type.SetUINT64(&MF_MT_FRAME_SIZE, pack_u64_pair(out_w, out_h))?;
                out_type.SetUINT64(&MF_MT_FRAME_RATE, pack_u64_pair(fps.max(1), 1))?;
                out_type.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack_u64_pair(1, 1))?;
                let _ = out_type.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_Main.0 as u32);
                mft.SetOutputType(0, &out_type, 0)
                    .map_err(|e| anyhow::anyhow!("MFT SetOutputType(H264) failed: {e}"))?;
            }
            Ok(())
        }

        fn configure_input_type(
            mft: &IMFTransform,
            out_w: u32,
            out_h: u32,
            fps: u32,
        ) -> anyhow::Result<()> {
            let in_type: IMFMediaType = unsafe { MFCreateMediaType()? };
            unsafe {
                in_type.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                in_type.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)?;
                in_type.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                in_type.SetUINT32(&MF_MT_ALL_SAMPLES_INDEPENDENT, 1)?;
                in_type.SetUINT64(&MF_MT_FRAME_SIZE, pack_u64_pair(out_w, out_h))?;
                in_type.SetUINT64(&MF_MT_FRAME_RATE, pack_u64_pair(fps.max(1), 1))?;
                in_type.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pack_u64_pair(1, 1))?;
                let _ = in_type.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32);
                let _ = in_type.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32);
                let _ = in_type.SetUINT32(&MF_MT_YUV_MATRIX, MFVideoTransferMatrix_BT709.0 as u32);
                let _ = in_type.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32);
                mft.SetInputType(0, &in_type, 0)
                    .map_err(|e| anyhow::anyhow!("MFT SetInputType(NV12) failed: {e}"))?;
            }
            Ok(())
        }

        fn set_bitrate(&mut self, bps: u32) {
            if bps == self.bitrate_bps || bps < 200_000 {
                return;
            }
            if let Some(ref api) = self.codec_api {
                unsafe {
                    if api.SetValue(&CODECAPI_AVEncCommonMeanBitRate, &VARIANT::from(bps)).is_ok() {
                        self.bitrate_bps = bps;
                    }
                }
            }
        }

        fn force_keyframe(&self) {
            if let Some(ref api) = self.codec_api {
                unsafe {
                    let _ = api.SetValue(&CODECAPI_AVEncVideoForceKeyFrame, &VARIANT::from(1u32));
                }
            }
        }

        fn poll_async_events(&mut self, on_frame: &mut impl FnMut(bytes::Bytes, bool)) -> anyhow::Result<()> {
            let Some(eg) = self.event_gen.clone() else {
                return Ok(());
            };
            loop {
                let ev = unsafe { eg.GetEvent(MF_EVENT_FLAG_NO_WAIT) };
                let event = match ev {
                    Ok(e) => e,
                    Err(err) if err.code() == MF_E_NO_EVENTS_AVAILABLE => break,
                    Err(err) => return Err(anyhow::anyhow!("GetEvent failed: {err}")),
                };
                let ty = unsafe { event.GetType()? };
                if ty == METransformNeedInput.0 as u32 {
                    self.need_input_tokens = self.need_input_tokens.saturating_add(1);
                } else if ty == METransformHaveOutput.0 as u32 {
                    self.drain_output(on_frame, true)?;
                }
            }
            Ok(())
        }

        fn encode_texture(
            &mut self,
            tex: &ID3D11Texture2D,
            sample_time_100ns: i64,
            sample_duration_100ns: i64,
            on_frame: &mut impl FnMut(bytes::Bytes, bool),
        ) -> anyhow::Result<bool> {
            if self.async_mode {
                self.poll_async_events(on_frame)?;
                if self.need_input_tokens == 0 {
                    return Ok(false);
                }
            }

            let media_buf: IMFMediaBuffer = unsafe {
                MFCreateDXGISurfaceBuffer(&ID3D11Texture2D::IID, tex, 0, false)
                    .map_err(|e| anyhow::anyhow!("MFCreateDXGISurfaceBuffer failed: {e}"))?
            };
            let sample: IMFSample = unsafe {
                MFCreateSample().map_err(|e| anyhow::anyhow!("MFCreateSample failed: {e}"))?
            };
            unsafe {
                sample.AddBuffer(&media_buf)?;
                sample.SetSampleTime(sample_time_100ns)?;
                sample.SetSampleDuration(sample_duration_100ns)?;
                self.mft
                    .ProcessInput(0, &sample, 0)
                    .map_err(|e| anyhow::anyhow!("MFT ProcessInput failed: {e}"))?;
            }
            if self.async_mode {
                self.need_input_tokens = self.need_input_tokens.saturating_sub(1);
                self.poll_async_events(on_frame)?;
            } else {
                self.drain_output(on_frame, false)?;
            }
            Ok(true)
        }

        fn drain_output(
            &mut self,
            on_frame: &mut impl FnMut(bytes::Bytes, bool),
            single_shot: bool,
        ) -> anyhow::Result<()> {
            loop {
                let sample_opt = if self.mft_provides_samples {
                    None
                } else {
                    let s = unsafe { MFCreateSample()? };
                    let b = unsafe { MFCreateMemoryBuffer(self.output_buf_size)? };
                    unsafe { s.AddBuffer(&b)? };
                    Some(s)
                };
                let mut out_buf = MFT_OUTPUT_DATA_BUFFER {
                    dwStreamID: 0,
                    pSample: core::mem::ManuallyDrop::new(sample_opt),
                    dwStatus: 0,
                    pEvents: core::mem::ManuallyDrop::new(None),
                };
                let mut status: u32 = 0;
                let res = unsafe {
                    self.mft.ProcessOutput(0, core::slice::from_mut(&mut out_buf), &mut status)
                };
                let produced_sample = unsafe { core::mem::ManuallyDrop::take(&mut out_buf.pSample) };
                let _events = unsafe { core::mem::ManuallyDrop::take(&mut out_buf.pEvents) };
                match res {
                    Ok(()) => {
                        if let Some(sample) = produced_sample {
                            if let Ok(contiguous) = unsafe { sample.ConvertToContiguousBuffer() } {
                                let mut ptr: *mut u8 = core::ptr::null_mut();
                                let mut cur_len: u32 = 0;
                                if unsafe { contiguous.Lock(&mut ptr, None, Some(&mut cur_len)) }
                                    .is_ok()
                                {
                                    if !ptr.is_null() && cur_len > 0 {
                                        let slice = unsafe {
                                            std::slice::from_raw_parts(ptr, cur_len as usize)
                                        };
                                        if let Some((data, is_kf)) = self.packetizer.packetize(slice)
                                        {
                                            on_frame(data, is_kf);
                                        }
                                    }
                                    unsafe {
                                        let _ = contiguous.Unlock();
                                    }
                                }
                            }
                        }
                        if single_shot {
                            break;
                        }
                    }
                    Err(err) if err.code() == MF_E_TRANSFORM_NEED_MORE_INPUT => break,
                    Err(err) if err.code() == MF_E_TRANSFORM_STREAM_CHANGE => {
                        let _ = Self::configure_output_type(
                            &self.mft,
                            self.out_w,
                            self.out_h,
                            self.fps,
                            self.bitrate_bps,
                        );
                        if single_shot {
                            break;
                        }
                    }
                    Err(err) => return Err(anyhow::anyhow!("MFT ProcessOutput failed: {err}")),
                }
            }
            let _ = self.gop;
            Ok(())
        }
    }

    impl Drop for MfH264Encoder {
        fn drop(&mut self) {
            unsafe {
                let _ = self.mft.ProcessMessage(MFT_MESSAGE_NOTIFY_END_OF_STREAM, 0);
                let _ = self.mft.ProcessMessage(MFT_MESSAGE_NOTIFY_END_STREAMING, 0);
            }
        }
    }

    pub(crate) fn run_wgc_d3d11_session(
        params: WgcSessionParams<'_>,
        mut on_frame: impl FnMut(EncodedFrame),
    ) -> WgcSessionOutcome {
        let out_w = align_even_dim(params.out_w);
        let out_h = align_even_dim(params.out_h);
        let fps = params.fps.clamp(5, 144);
        let gop_sec = if params.game_mode || params.bitrate_bps < 4_000_000 {
            6
        } else {
            params.keyframe_interval_sec.clamp(4, 12)
        };
        let gop = (fps * gop_sec).max(fps * 2);

        let _ro = match RoApartmentGuard::init_mta() {
            Ok(g) => g,
            Err(e) => return WgcSessionOutcome::FallbackRequired { reason: e.to_string() },
        };
        let _mf = match MfRuntimeGuard::startup() {
            Ok(g) => g,
            Err(e) => return WgcSessionOutcome::FallbackRequired { reason: e.to_string() },
        };
        let d3d = match D3d11Context::new() {
            Ok(c) => c,
            Err(e) => return WgcSessionOutcome::FallbackRequired { reason: e.to_string() },
        };
        let mut compositor = match Nv12Compositor::new(&d3d, out_w, out_h, fps) {
            Ok(c) => c,
            Err(e) => return WgcSessionOutcome::FallbackRequired { reason: e.to_string() },
        };
        let mut encoder = match MfH264Encoder::new(&d3d, out_w, out_h, fps, params.bitrate_bps, gop) {
            Ok(e) => e,
            Err(e) => return WgcSessionOutcome::FallbackRequired { reason: e.to_string() },
        };

        if params.tiles.is_empty() {
            return WgcSessionOutcome::FallbackRequired {
                reason: "WGC_NO_TILES".to_string(),
            };
        }

        let mut captures: Vec<WgcTileCapture> = Vec::with_capacity(params.tiles.len());
        for &tile in params.tiles {
            match WgcTileCapture::start(&d3d.winrt_device, tile, params.shows_cursor) {
                Ok(cap) => captures.push(cap),
                Err(e) => {
                    return WgcSessionOutcome::FallbackRequired {
                        reason: format!("WGC tile start failed: {e}"),
                    };
                }
            }
        }

        let frame_period = Duration::from_micros(1_000_000 / u64::from(fps));
        let sample_duration_100ns = (10_000_000i64 / i64::from(fps)).max(1);
        let started_at = Instant::now();
        let mut emitted_frames = 0u64;
        let mut frame_idx = 0u32;
        let mut last_cursor = params.shows_cursor;
        let mut has_composited_once = false;

        tracing::info!(
            out_w,
            out_h,
            fps,
            bitrate_bps = params.bitrate_bps,
            tiles = captures.len(),
            async_mft = encoder.async_mode,
            "started in-process WGC + D3D11 NV12 + MediaFoundation H.264 session"
        );

        while !params.stop_flag.load(Ordering::Relaxed)
            && !params.restart_flag.load(Ordering::Relaxed)
        {
            let tick_start = Instant::now();

            // Check live bitrate / force-keyframe signals from CaptureVtSession.
            let target_bps = params.live_bitrate_bps.load(Ordering::Acquire);
            if target_bps >= 200_000 {
                encoder.set_bitrate(target_bps);
            }
            if params.live_force_keyframe.swap(false, Ordering::AcqRel) {
                encoder.force_keyframe();
            }
            if last_cursor != params.shows_cursor {
                last_cursor = params.shows_cursor;
                for cap in &captures {
                    cap.set_cursor_enabled(last_cursor);
                }
            }

            for cap in &mut captures {
                cap.poll_latest(&d3d.winrt_device);
            }
            let any_frame = captures.iter().any(|c| c.latest_tex.is_some());
            if !any_frame {
                if emitted_frames == 0 && started_at.elapsed() >= FIRST_FRAME_TIMEOUT {
                    return WgcSessionOutcome::FallbackRequired {
                        reason: "WGC produced 0 frames within 2500ms".to_string(),
                    };
                }
                std::thread::sleep(IDLE_SLEEP);
                continue;
            }

            match compositor.composite_dirty_tiles(&d3d, &mut captures, frame_idx) {
                Ok(blitted) => {
                    if blitted {
                        has_composited_once = true;
                    }
                }
                Err(e) => {
                    let reason = format!("D3D11 VideoProcessorBlt failed: {e}");
                    if emitted_frames == 0 {
                        return WgcSessionOutcome::FallbackRequired { reason };
                    }
                    tracing::warn!("{reason}");
                    break;
                }
            }

            if !has_composited_once {
                if emitted_frames == 0 && started_at.elapsed() >= FIRST_FRAME_TIMEOUT {
                    return WgcSessionOutcome::FallbackRequired {
                        reason: "WGC compositor produced 0 frames within 2500ms".to_string(),
                    };
                }
                std::thread::sleep(IDLE_SLEEP);
                continue;
            }

            let enc_tex = compositor.snapshot_for_encode(&d3d);
            let pts_us = started_at.elapsed().as_micros() as i64;
            let sample_time_100ns = pts_us.saturating_mul(10);
            let enc_res = encoder.encode_texture(
                &enc_tex,
                sample_time_100ns,
                sample_duration_100ns,
                &mut |data, is_keyframe| {
                    emitted_frames = emitted_frames.saturating_add(1);
                    on_frame(EncodedFrame {
                        data,
                        pts_us,
                        is_keyframe,
                        width: out_w,
                        height: out_h,
                    });
                },
            );
            if let Err(e) = enc_res {
                let reason = format!("MediaFoundation H.264 encode failed: {e}");
                if emitted_frames == 0 {
                    return WgcSessionOutcome::FallbackRequired { reason };
                }
                tracing::warn!("{reason}");
                break;
            }

            if emitted_frames == 0 && started_at.elapsed() >= FIRST_FRAME_TIMEOUT {
                return WgcSessionOutcome::FallbackRequired {
                    reason: "MediaFoundation encoder produced 0 frames within 2500ms".to_string(),
                };
            }

            frame_idx = frame_idx.wrapping_add(1);
            let elapsed = tick_start.elapsed();
            if elapsed < frame_period {
                std::thread::sleep(frame_period - elapsed);
            }
        }

        if emitted_frames == 0 && !params.stop_flag.load(Ordering::Relaxed) {
            return WgcSessionOutcome::FallbackRequired {
                reason: "WGC session exited before emitting any frame".to_string(),
            };
        }
        WgcSessionOutcome::Completed { emitted_frames }
    }
}

#[cfg(windows)]
pub(crate) use win_impl::run_wgc_d3d11_session;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn align_even_rect_centers_aspect_fit_on_even_nv12_boundaries() {
        // 16:9 inside a 1000x1000 slot -> 1000x562 centered vertically (y offset = 218 even).
        let r = align_even_rect(1920, 1080, 10, 20, 1000, 1000).expect("valid rect");
        assert_eq!(r.left % 2, 0);
        assert_eq!(r.top % 2, 0);
        assert_eq!(r.right % 2, 0);
        assert_eq!(r.bottom % 2, 0);
        assert_eq!(r.width(), 1000);
        assert_eq!(r.height(), 562);
        assert_eq!(r.left, 10);
        assert_eq!(r.top, 20 + 218);

        // Odd slot origin/size snaps safely down to even boundaries.
        let r2 = align_even_rect(800, 600, 11, 13, 401, 301).expect("odd slot aligned");
        assert_eq!(r2.left % 2, 0);
        assert_eq!(r2.top % 2, 0);
        assert_eq!(r2.width() % 2, 0);
        assert_eq!(r2.height() % 2, 0);

        // Degenerate dimensions return None.
        assert_eq!(align_even_rect(0, 100, 0, 0, 100, 100), None);
        assert_eq!(align_even_rect(100, 100, 0, 0, 1, 100), None);
    }

    #[test]
    fn atlas_tile_dirty_state_skips_unchanged_and_tracks_layout_or_seq() {
        let mut st = AtlasTileDirtyState::default();
        let rect = align_even_rect(1280, 720, 0, 0, 1280, 720).unwrap();
        assert!(!st.needs_blit(0, 1, 1280, 720, rect, false));
        assert!(st.needs_blit(1, 1, 1280, 720, rect, false));

        st.mark_rendered(1, 1, 1280, 720, rect);
        assert!(!st.needs_blit(1, 1, 1280, 720, rect, false));
        assert!(st.needs_blit(1, 1, 1280, 720, rect, true));
        assert!(st.needs_blit(2, 1, 1280, 720, rect, false));
        assert!(st.needs_blit(1, 2, 1280, 720, rect, false));
        assert!(st.needs_blit(1, 1, 1920, 1080, rect, false));
        let shifted = EvenRect { left: 2, top: 0, right: 1282, bottom: 720 };
        assert!(st.needs_blit(1, 1, 1280, 720, shifted, false));
    }

    #[test]
    fn annexb_packetizer_caches_sps_pps_prepends_on_idr_and_strips_filler() {
        let mut pkt = AnnexBPacketizer::new();

        // First access unit carries 3-byte start codes: SPS + PPS + Filler + IDR.
        let idr_with_headers = [
            0, 0, 1, 0x67, 0x42, 0x00, 0x1f,
            0, 0, 1, 0x68, 0xce, 0x38, 0x80,
            0, 0, 0, 1, 0x0c, 0xff, 0xff,
            0, 0, 0, 1, 0x65, 0xaa, 0xbb,
        ];
        let (frame1, kf1) = pkt.packetize(&idr_with_headers).expect("first IDR");
        assert!(kf1);
        assert_eq!(
            pkt.cached_sps_pps(),
            &[0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f, 0, 0, 0, 1, 0x68, 0xce, 0x38, 0x80]
        );
        assert_eq!(
            &frame1[..],
            &[
                0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f,
                0, 0, 0, 1, 0x68, 0xce, 0x38, 0x80,
                0, 0, 0, 1, 0x65, 0xaa, 0xbb,
            ]
        );

        // Standalone IDR without inline SPS/PPS gets cached SPS/PPS prepended in one BytesMut.
        let idr_bare = [0, 0, 0, 1, 0x65, 0x11, 0x22];
        let (frame2, kf2) = pkt.packetize(&idr_bare).expect("bare IDR");
        assert!(kf2);
        assert_eq!(
            &frame2[..],
            &[
                0, 0, 0, 1, 0x67, 0x42, 0x00, 0x1f,
                0, 0, 0, 1, 0x68, 0xce, 0x38, 0x80,
                0, 0, 0, 1, 0x65, 0x11, 0x22,
            ]
        );

        // P-frame does not get SPS/PPS prepended and reports is_keyframe = false.
        let pframe = [0, 0, 0, 1, 0x41, 0x33, 0x44];
        let (frame3, kf3) = pkt.packetize(&pframe).expect("P-frame");
        assert!(!kf3);
        assert_eq!(&frame3[..], &[0, 0, 0, 1, 0x41, 0x33, 0x44]);

        // Filler-only packet emits nothing.
        assert!(pkt.packetize(&[0, 0, 0, 1, 0x0c, 0xff]).is_none());
    }
}
