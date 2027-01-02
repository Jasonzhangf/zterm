import AppKit
import AudioToolbox
import CoreAudio
import Foundation
import CoreImage
import CoreGraphics
import CoreMedia
import CoreVideo
import IOKit.pwr_mgt
import Metal
import ScreenCaptureKit
import VideoToolbox

public typealias ZtermVtNaluCallback = @convention(c) (
    UnsafeMutableRawPointer?,
    UnsafePointer<UInt8>?,
    Int,
    Int64,
    Bool,
    UInt32,
    UInt32
) -> Void

public typealias ZtermVtErrorCallback = @convention(c) (
    UnsafeMutableRawPointer?,
    UnsafePointer<CChar>?,
    Bool
) -> Void

public typealias ZtermVtHostAudioF32Callback = @convention(c) (
    UnsafeMutableRawPointer?,
    UnsafePointer<Float32>?,
    Int,
    UInt32,
    UInt16
) -> Void

private let annexBStartCode: [UInt8] = [0, 0, 0, 1]

private final class ZtermMacPowerState {
    static let shared = ZtermMacPowerState()
    private let lock = NSLock()
    private var userActivityAssertionId: IOPMAssertionID = IOPMAssertionID(kIOPMNullAssertionID)

    func declareUserActivity() -> UInt32 {
        lock.lock()
        defer { lock.unlock() }
        let rc = IOPMAssertionDeclareUserActivity(
            "ZTerm Remote Wake Up Display" as CFString,
            kIOPMUserActiveLocal,
            &userActivityAssertionId
        )
        if rc != kIOReturnSuccess {
            fputs("[zterm-capture-vt] WARN: IOPMAssertionDeclareUserActivity returned \(rc)\n", stderr)
            return 0
        }
        return userActivityAssertionId
    }
}

@_cdecl("zterm_power_prevent_idle_system_sleep")
public func zterm_power_prevent_idle_system_sleep() -> UInt32 {
    var assertionId: IOPMAssertionID = IOPMAssertionID(kIOPMNullAssertionID)
    let rc = IOPMAssertionCreateWithName(
        kIOPMAssertionTypePreventUserIdleSystemSleep as CFString,
        IOPMAssertionLevel(kIOPMAssertionLevelOn),
        "ZTerm Prevent User Idle System Sleep" as CFString,
        &assertionId
    )
    if rc != kIOReturnSuccess {
        fputs("[zterm-capture-vt] WARN: PreventUserIdleSystemSleep failed: \(rc)\n", stderr)
        return 0
    }
    return assertionId
}

@_cdecl("zterm_power_prevent_idle_display_sleep")
public func zterm_power_prevent_idle_display_sleep() -> UInt32 {
    var assertionId: IOPMAssertionID = IOPMAssertionID(kIOPMNullAssertionID)
    let rc = IOPMAssertionCreateWithName(
        kIOPMAssertionTypePreventUserIdleDisplaySleep as CFString,
        IOPMAssertionLevel(kIOPMAssertionLevelOn),
        "ZTerm Active Remote Stream" as CFString,
        &assertionId
    )
    if rc != kIOReturnSuccess {
        fputs("[zterm-capture-vt] WARN: PreventUserIdleDisplaySleep failed: \(rc)\n", stderr)
        return 0
    }
    return assertionId
}

@_cdecl("zterm_power_release_assertion")
public func zterm_power_release_assertion(_ assertionId: UInt32) {
    guard assertionId != UInt32(kIOPMNullAssertionID) else { return }
    _ = IOPMAssertionRelease(IOPMAssertionID(assertionId))
}

@_cdecl("zterm_power_wake_display_user_activity")
public func zterm_power_wake_display_user_activity() -> UInt32 {
    return ZtermMacPowerState.shared.declareUserActivity()
}

@_cdecl("zterm_power_is_display_asleep")
public func zterm_power_is_display_asleep(_ displayId: UInt32) -> Bool {
    let online = ztermCatalogOnlineDisplays()
    if displayId != 0 {
        guard online.contains(displayId) else { return true }
        return CGDisplayIsAsleep(displayId) != 0
    }
    if online.isEmpty {
        return true
    }
    let mainId = CGMainDisplayID()
    if mainId != 0 && CGDisplayIsAsleep(mainId) != 0 {
        return true
    }
    return online.allSatisfy { CGDisplayIsAsleep($0) != 0 }
}

private struct AtlasTile {
    let pid: Int32
    let windowID: UInt32
    let rect: CGRect
}

private struct AtlasQuality: Equatable {
    let maximumFPS: UInt32
    let divisor: UInt32
}

private struct WindowCaptureBinding {
    let filter: SCContentFilter
    let mode: ZtermWindowFilterMode
    let displayId: CGDirectDisplayID
    let displayFrame: CGRect
    let windowFrame: CGRect
    let sourceRect: CGRect

    static func clampedSourceRect(windowFrame: CGRect, displayFrame: CGRect) -> CGRect? {
        guard windowFrame.width >= 2.0, windowFrame.height >= 2.0 else { return nil }
        let relative = CGRect(
            x: windowFrame.minX - displayFrame.minX,
            y: windowFrame.minY - displayFrame.minY,
            width: windowFrame.width,
            height: windowFrame.height
        )
        let localBounds = CGRect(origin: .zero, size: displayFrame.size)
        let clamped = relative.intersection(localBounds)
        guard !clamped.isNull, clamped.width >= 2.0, clamped.height >= 2.0 else { return nil }
        return clamped
    }

    func updatedForMovedFrame(_ newFrame: CGRect) -> WindowCaptureBinding? {
        guard mode == ZtermDisplayIncludingWindow,
              displayFrame.insetBy(dx: -1.0, dy: -1.0).contains(newFrame),
              let nextSourceRect = Self.clampedSourceRect(windowFrame: newFrame, displayFrame: displayFrame) else {
            return nil
        }
        return WindowCaptureBinding(
            filter: filter,
            mode: mode,
            displayId: displayId,
            displayFrame: displayFrame,
            windowFrame: newFrame,
            sourceRect: nextSourceRect
        )
    }
}

private func frameChangedSignificantly(_ a: CGRect, _ b: CGRect) -> Bool {
    return abs(a.minX - b.minX) > 0.5
        || abs(a.minY - b.minY) > 0.5
        || abs(a.width - b.width) > 0.5
        || abs(a.height - b.height) > 0.5
}

private func resolveWindowCaptureBinding(
    window: SCWindow,
    displays: [SCDisplay],
    allowDisplayFilter: Bool = true
) -> WindowCaptureBinding {
    let frame = window.frame
    let containingDisplay: SCDisplay? = (allowDisplayFilter && frame.width >= 2.0 && frame.height >= 2.0)
        ? displays.first(where: { $0.frame.insetBy(dx: -1.0, dy: -1.0).contains(frame) })
        : nil
    let displayAwake = containingDisplay.map { !zterm_power_is_display_asleep($0.displayID) } ?? false
    let mode = zterm_window_capture_filter_mode(
        window.isOnScreen,
        containingDisplay != nil,
        containingDisplay != nil,
        displayAwake
    )
    if mode == ZtermDisplayIncludingWindow,
       let disp = containingDisplay,
       let sourceRect = WindowCaptureBinding.clampedSourceRect(windowFrame: frame, displayFrame: disp.frame) {
        return WindowCaptureBinding(
            filter: SCContentFilter(display: disp, including: [window]),
            mode: ZtermDisplayIncludingWindow,
            displayId: disp.displayID,
            displayFrame: disp.frame,
            windowFrame: frame,
            sourceRect: sourceRect
        )
    }
    return WindowCaptureBinding(
        filter: SCContentFilter(desktopIndependentWindow: window),
        mode: ZtermDesktopIndependentWindow,
        displayId: 0,
        displayFrame: .zero,
        windowFrame: frame,
        sourceRect: .zero
    )
}

private struct SingleStreamConfigKey: Equatable {
    let width: UInt32
    let height: UInt32
    let fps: UInt32
    let showsCursor: Bool
    let gameMode: Bool
    let sourceRect: CGRect
    let bindingMode: UInt32
    let switchEpoch: UInt64
}

private struct TileBlitParams {
    var tileX: UInt32
    var tileY: UInt32
    var tileW: UInt32
    var tileH: UInt32
    var fitX: UInt32
    var fitY: UInt32
    var fitW: UInt32
    var fitH: UInt32
    var srcW: UInt32
    var srcH: UInt32
    var divisor: UInt32
    var copyMode: UInt32
}

private final class MetalNv12AtlasCompositor {
    private struct TileRenderSignature: Equatable {
        let seq: UInt64
        let divisor: UInt32
        let srcWidth: Int
        let srcHeight: Int
        let tileX: Int
        let tileY: Int
        let tileW: Int
        let tileH: Int
    }

    private static let shaderSource = """
    #include <metal_stdlib>
    using namespace metal;

    struct TileBlitParams {
        uint tileX;
        uint tileY;
        uint tileW;
        uint tileH;
        uint fitX;
        uint fitY;
        uint fitW;
        uint fitH;
        uint srcW;
        uint srcH;
        uint divisor;
        uint copyMode;
    };

    constant float kVideoBlackY = 16.0 / 255.0;
    constant float2 kVideoNeutralUV = float2(128.0 / 255.0, 128.0 / 255.0);

    kernel void nv12_clear_y(
        texture2d<float, access::write> dstY [[texture(0)]],
        uint2 gid [[thread_position_in_grid]]
    ) {
        if (gid.x >= dstY.get_width() || gid.y >= dstY.get_height()) { return; }
        dstY.write(float4(kVideoBlackY, 0.0, 0.0, 1.0), gid);
    }

    kernel void nv12_clear_uv(
        texture2d<float, access::write> dstUV [[texture(0)]],
        uint2 gid [[thread_position_in_grid]]
    ) {
        if (gid.x >= dstUV.get_width() || gid.y >= dstUV.get_height()) { return; }
        dstUV.write(float4(kVideoNeutralUV.x, kVideoNeutralUV.y, 0.0, 1.0), gid);
    }

    kernel void nv12_blit_tile_y(
        texture2d<float, access::sample> srcY [[texture(0)]],
        texture2d<float, access::write> dstY [[texture(1)]],
        constant TileBlitParams &p [[buffer(0)]],
        uint2 gid [[thread_position_in_grid]]
    ) {
        if (gid.x >= p.tileW || gid.y >= p.tileH) { return; }
        uint dstX = p.tileX + gid.x;
        uint dstYCoord = p.tileY + gid.y;
        if (dstX >= dstY.get_width() || dstYCoord >= dstY.get_height()) { return; }

        if (dstX < p.fitX || dstX >= p.fitX + p.fitW || dstYCoord < p.fitY || dstYCoord >= p.fitY + p.fitH) {
            dstY.write(float4(kVideoBlackY, 0.0, 0.0, 1.0), uint2(dstX, dstYCoord));
            return;
        }

        uint localX = dstX - p.fitX;
        uint localY = dstYCoord - p.fitY;
        float yVal = kVideoBlackY;

        if (p.copyMode == 1u && p.divisor <= 1u) {
            uint sx = min(localX, p.srcW > 0u ? p.srcW - 1u : 0u);
            uint sy = min(localY, p.srcH > 0u ? p.srcH - 1u : 0u);
            yVal = srcY.read(uint2(sx, sy)).r;
        } else {
            constexpr sampler linearSampler(coord::normalized, filter::linear, address::clamp_to_edge);
            float2 normUV = (float2(localX, localY) + 0.5) / float2(max(1u, p.fitW), max(1u, p.fitH));
            if (p.divisor > 1u) {
                float2 lowResSize = max(float2(1.0), floor(float2(max(1u, p.srcW), max(1u, p.srcH)) / float(p.divisor)));
                float2 cell = floor(normUV * lowResSize);
                float2 cellMin = cell / lowResSize;
                float2 cellMax = (cell + 1.0) / lowResSize;
                float y0 = srcY.sample(linearSampler, float2(mix(cellMin.x, cellMax.x, 0.25), mix(cellMin.y, cellMax.y, 0.25))).r;
                float y1 = srcY.sample(linearSampler, float2(mix(cellMin.x, cellMax.x, 0.75), mix(cellMin.y, cellMax.y, 0.25))).r;
                float y2 = srcY.sample(linearSampler, float2(mix(cellMin.x, cellMax.x, 0.25), mix(cellMin.y, cellMax.y, 0.75))).r;
                float y3 = srcY.sample(linearSampler, float2(mix(cellMin.x, cellMax.x, 0.75), mix(cellMin.y, cellMax.y, 0.75))).r;
                yVal = (y0 + y1 + y2 + y3) * 0.25;
            } else {
                yVal = srcY.sample(linearSampler, normUV).r;
            }
        }
        dstY.write(float4(yVal, 0.0, 0.0, 1.0), uint2(dstX, dstYCoord));
    }

    kernel void nv12_blit_tile_uv(
        texture2d<float, access::sample> srcUV [[texture(0)]],
        texture2d<float, access::write> dstUV [[texture(1)]],
        constant TileBlitParams &p [[buffer(0)]],
        uint2 gid [[thread_position_in_grid]]
    ) {
        if (gid.x >= p.tileW || gid.y >= p.tileH) { return; }
        uint dstX = p.tileX + gid.x;
        uint dstYCoord = p.tileY + gid.y;
        if (dstX >= dstUV.get_width() || dstYCoord >= dstUV.get_height()) { return; }

        if (dstX < p.fitX || dstX >= p.fitX + p.fitW || dstYCoord < p.fitY || dstYCoord >= p.fitY + p.fitH) {
            dstUV.write(float4(kVideoNeutralUV.x, kVideoNeutralUV.y, 0.0, 1.0), uint2(dstX, dstYCoord));
            return;
        }

        uint localX = dstX - p.fitX;
        uint localY = dstYCoord - p.fitY;
        float2 uvVal = kVideoNeutralUV;

        if (p.copyMode == 1u && p.divisor <= 1u) {
            uint sx = min(localX, p.srcW > 0u ? p.srcW - 1u : 0u);
            uint sy = min(localY, p.srcH > 0u ? p.srcH - 1u : 0u);
            uvVal = srcUV.read(uint2(sx, sy)).rg;
        } else {
            constexpr sampler linearSampler(coord::normalized, filter::linear, address::clamp_to_edge);
            float2 normUV = (float2(localX, localY) + 0.5) / float2(max(1u, p.fitW), max(1u, p.fitH));
            if (p.divisor > 1u) {
                float2 lowResSize = max(float2(1.0), floor(float2(max(1u, p.srcW), max(1u, p.srcH)) / float(p.divisor)));
                float2 cell = floor(normUV * lowResSize);
                float2 cellMin = cell / lowResSize;
                float2 cellMax = (cell + 1.0) / lowResSize;
                float2 u0 = srcUV.sample(linearSampler, float2(mix(cellMin.x, cellMax.x, 0.25), mix(cellMin.y, cellMax.y, 0.25))).rg;
                float2 u1 = srcUV.sample(linearSampler, float2(mix(cellMin.x, cellMax.x, 0.75), mix(cellMin.y, cellMax.y, 0.25))).rg;
                float2 u2 = srcUV.sample(linearSampler, float2(mix(cellMin.x, cellMax.x, 0.25), mix(cellMin.y, cellMax.y, 0.75))).rg;
                float2 u3 = srcUV.sample(linearSampler, float2(mix(cellMin.x, cellMax.x, 0.75), mix(cellMin.y, cellMax.y, 0.75))).rg;
                uvVal = (u0 + u1 + u2 + u3) * 0.25;
            } else {
                uvVal = srcUV.sample(linearSampler, normUV).rg;
            }
        }
        dstUV.write(float4(uvVal.x, uvVal.y, 0.0, 1.0), uint2(dstX, dstYCoord));
    }
    """

    let device: MTLDevice
    let width: Int
    let height: Int
    private let commandQueue: MTLCommandQueue
    private let pipelineClearY: MTLComputePipelineState
    private let pipelineClearUV: MTLComputePipelineState
    private let pipelineBlitY: MTLComputePipelineState
    private let pipelineBlitUV: MTLComputePipelineState
    private var textureCache: CVMetalTextureCache?
    private var backingY: MTLTexture?
    private var backingUV: MTLTexture?
    private var backingInitialized = false
    private var lastTileCount = 0
    private var lastTileStates = [Int: TileRenderSignature]()
    private var renderCount: UInt64 = 0

    init?(device: MTLDevice, width: Int, height: Int) {
        guard width >= 2, height >= 2, width.isMultiple(of: 2), height.isMultiple(of: 2) else {
            return nil
        }
        guard let queue = device.makeCommandQueue() else {
            fputs("[zterm-capture-vt] WARN: Metal command queue unavailable, falling back to CIContext\n", stderr)
            return nil
        }
        let library: MTLLibrary
        do {
            library = try device.makeLibrary(source: Self.shaderSource, options: nil)
        } catch {
            fputs("[zterm-capture-vt] WARN: Metal NV12 shader compile failed: \(error.localizedDescription)\n", stderr)
            return nil
        }
        guard let fnClearY = library.makeFunction(name: "nv12_clear_y"),
              let fnClearUV = library.makeFunction(name: "nv12_clear_uv"),
              let fnBlitY = library.makeFunction(name: "nv12_blit_tile_y"),
              let fnBlitUV = library.makeFunction(name: "nv12_blit_tile_uv") else {
            fputs("[zterm-capture-vt] WARN: Metal NV12 kernel functions missing\n", stderr)
            return nil
        }
        do {
            self.pipelineClearY = try device.makeComputePipelineState(function: fnClearY)
            self.pipelineClearUV = try device.makeComputePipelineState(function: fnClearUV)
            self.pipelineBlitY = try device.makeComputePipelineState(function: fnBlitY)
            self.pipelineBlitUV = try device.makeComputePipelineState(function: fnBlitUV)
        } catch {
            fputs("[zterm-capture-vt] WARN: Metal NV12 pipeline creation failed: \(error.localizedDescription)\n", stderr)
            return nil
        }

        var cache: CVMetalTextureCache?
        guard CVMetalTextureCacheCreate(kCFAllocatorDefault, nil, device, nil, &cache) == kCVReturnSuccess,
              let createdCache = cache else {
            fputs("[zterm-capture-vt] WARN: CVMetalTextureCacheCreate failed\n", stderr)
            return nil
        }

        let descY = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .r8Unorm,
            width: width,
            height: height,
            mipmapped: false
        )
        descY.storageMode = .private
        descY.usage = [.shaderRead, .shaderWrite]

        let descUV = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rg8Unorm,
            width: width / 2,
            height: height / 2,
            mipmapped: false
        )
        descUV.storageMode = .private
        descUV.usage = [.shaderRead, .shaderWrite]

        guard let texY = device.makeTexture(descriptor: descY),
              let texUV = device.makeTexture(descriptor: descUV) else {
            CVMetalTextureCacheFlush(createdCache, 0)
            fputs("[zterm-capture-vt] WARN: Metal NV12 backing texture allocation failed\n", stderr)
            return nil
        }

        self.device = device
        self.width = width
        self.height = height
        self.commandQueue = queue
        self.textureCache = createdCache
        self.backingY = texY
        self.backingUV = texUV
    }

    private func dispatch2D(
        encoder: MTLComputeCommandEncoder,
        pipeline: MTLComputePipelineState,
        width: Int,
        height: Int
    ) {
        guard width > 0, height > 0 else { return }
        let tgW = min(16, max(1, pipeline.threadExecutionWidth))
        let tgH = max(1, min(16, pipeline.maxTotalThreadsPerThreadgroup / tgW))
        let threadsPerThreadgroup = MTLSize(width: tgW, height: tgH, depth: 1)
        let threadsPerGrid = MTLSize(width: width, height: height, depth: 1)
        encoder.dispatchThreads(threadsPerGrid, threadsPerThreadgroup: threadsPerThreadgroup)
    }

    func invalidateLayout() {
        backingInitialized = false
        lastTileStates.removeAll()
    }

    func compose(
        tiles: [AtlasTile],
        frames: [Int: CVPixelBuffer],
        frameSeq: [Int: UInt64],
        quality: [UInt32: AtlasQuality],
        output: CVPixelBuffer
    ) -> Bool {
        guard let cache = textureCache,
              let backingY = backingY,
              let backingUV = backingUV,
              CVPixelBufferGetPlaneCount(output) >= 2 else {
            return false
        }

        if lastTileCount != tiles.count {
            backingInitialized = false
            lastTileStates.removeAll()
            lastTileCount = tiles.count
        }

        var retainedCvTextures = [CVMetalTexture]()
        retainedCvTextures.reserveCapacity(tiles.count * 2 + 2)

        guard let cmdBuf = commandQueue.makeCommandBuffer() else { return false }

        let needClear = !backingInitialized
        var dirtyUpdates = [(index: Int, sig: TileRenderSignature, srcY: MTLTexture, srcUV: MTLTexture, paramsY: TileBlitParams, paramsUV: TileBlitParams)]()

        for (i, tile) in tiles.enumerated() {
            guard let frame = frames[i] else { continue }
            guard CVPixelBufferGetPlaneCount(frame) >= 2 else { return false }
            let pixFmt = CVPixelBufferGetPixelFormatType(frame)
            guard pixFmt == kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
                || pixFmt == kCVPixelFormatType_420YpCbCr8BiPlanarFullRange else {
                return false
            }

            let srcW = CVPixelBufferGetWidthOfPlane(frame, 0)
            let srcH = CVPixelBufferGetHeightOfPlane(frame, 0)
            let srcUVW = CVPixelBufferGetWidthOfPlane(frame, 1)
            let srcUVH = CVPixelBufferGetHeightOfPlane(frame, 1)
            guard srcW > 0, srcH > 0, srcUVW > 0, srcUVH > 0 else { return false }

            let r = tile.rect
            let tileX = max(0, min(width, Int(r.minX.rounded()))) & ~1
            let tileY = max(0, min(height, height - Int(r.maxY.rounded()))) & ~1
            let tileMaxX = max(tileX, min(width, Int(r.maxX.rounded()))) & ~1
            let tileMaxY = max(tileY, min(height, height - Int(r.minY.rounded()))) & ~1
            let tileW = tileMaxX - tileX
            let tileH = tileMaxY - tileY
            guard tileW >= 2, tileH >= 2 else { continue }

            let seq = frameSeq[i] ?? 0
            let divisor = max(1, quality[tile.windowID]?.divisor ?? 1)
            let sig = TileRenderSignature(
                seq: seq,
                divisor: divisor,
                srcWidth: srcW,
                srcHeight: srcH,
                tileX: tileX,
                tileY: tileY,
                tileW: tileW,
                tileH: tileH
            )
            if backingInitialized && lastTileStates[i] == sig {
                continue
            }

            var cvTexY: CVMetalTexture?
            var cvTexUV: CVMetalTexture?
            let rcY = CVMetalTextureCacheCreateTextureFromImage(
                kCFAllocatorDefault, cache, frame, nil, .r8Unorm, srcW, srcH, 0, &cvTexY
            )
            let rcUV = CVMetalTextureCacheCreateTextureFromImage(
                kCFAllocatorDefault, cache, frame, nil, .rg8Unorm, srcUVW, srcUVH, 1, &cvTexUV
            )
            guard rcY == kCVReturnSuccess, rcUV == kCVReturnSuccess,
                  let texYObj = cvTexY, let texUVObj = cvTexUV,
                  let srcTexY = CVMetalTextureGetTexture(texYObj),
                  let srcTexUV = CVMetalTextureGetTexture(texUVObj) else {
                return false
            }
            retainedCvTextures.append(texYObj)
            retainedCvTextures.append(texUVObj)

            let fitX: Int
            let fitY: Int
            let fitW: Int
            let fitH: Int
            let copyMode: UInt32
            if abs(srcW - tileW) <= 1 && abs(srcH - tileH) <= 1 && divisor <= 1 {
                fitX = tileX
                fitY = tileY
                fitW = min(srcW, tileW) & ~1
                fitH = min(srcH, tileH) & ~1
                copyMode = 1
            } else {
                let s = min(Double(tileW) / Double(srcW), Double(tileH) / Double(srcH))
                let rawFitW = max(2, min(tileW, Int((Double(srcW) * s).rounded()) & ~1))
                let rawFitH = max(2, min(tileH, Int((Double(srcH) * s).rounded()) & ~1))
                fitW = rawFitW
                fitH = rawFitH
                fitX = tileX + (((tileW - fitW) / 2) & ~1)
                fitY = tileY + (((tileH - fitH) / 2) & ~1)
                copyMode = 0
            }

            let paramsY = TileBlitParams(
                tileX: UInt32(tileX),
                tileY: UInt32(tileY),
                tileW: UInt32(tileW),
                tileH: UInt32(tileH),
                fitX: UInt32(fitX),
                fitY: UInt32(fitY),
                fitW: UInt32(fitW),
                fitH: UInt32(fitH),
                srcW: UInt32(srcW),
                srcH: UInt32(srcH),
                divisor: divisor,
                copyMode: copyMode
            )
            let paramsUV = TileBlitParams(
                tileX: UInt32(tileX / 2),
                tileY: UInt32(tileY / 2),
                tileW: UInt32(tileW / 2),
                tileH: UInt32(tileH / 2),
                fitX: UInt32(fitX / 2),
                fitY: UInt32(fitY / 2),
                fitW: UInt32(fitW / 2),
                fitH: UInt32(fitH / 2),
                srcW: UInt32(srcUVW),
                srcH: UInt32(srcUVH),
                divisor: divisor,
                copyMode: copyMode
            )
            dirtyUpdates.append((i, sig, srcTexY, srcTexUV, paramsY, paramsUV))
        }

        if needClear || !dirtyUpdates.isEmpty {
            guard let compute = cmdBuf.makeComputeCommandEncoder() else { return false }
            if needClear {
                compute.setComputePipelineState(pipelineClearY)
                compute.setTexture(backingY, index: 0)
                dispatch2D(encoder: compute, pipeline: pipelineClearY, width: width, height: height)

                compute.setComputePipelineState(pipelineClearUV)
                compute.setTexture(backingUV, index: 0)
                dispatch2D(encoder: compute, pipeline: pipelineClearUV, width: width / 2, height: height / 2)
            }
            for item in dirtyUpdates {
                var py = item.paramsY
                compute.setComputePipelineState(pipelineBlitY)
                compute.setTexture(item.srcY, index: 0)
                compute.setTexture(backingY, index: 1)
                compute.setBytes(&py, length: MemoryLayout<TileBlitParams>.stride, index: 0)
                dispatch2D(encoder: compute, pipeline: pipelineBlitY, width: Int(py.tileW), height: Int(py.tileH))

                var puv = item.paramsUV
                compute.setComputePipelineState(pipelineBlitUV)
                compute.setTexture(item.srcUV, index: 0)
                compute.setTexture(backingUV, index: 1)
                compute.setBytes(&puv, length: MemoryLayout<TileBlitParams>.stride, index: 0)
                dispatch2D(encoder: compute, pipeline: pipelineBlitUV, width: Int(puv.tileW), height: Int(puv.tileH))
            }
            compute.endEncoding()
        }

        var outCvTexY: CVMetalTexture?
        var outCvTexUV: CVMetalTexture?
        let outRcY = CVMetalTextureCacheCreateTextureFromImage(
            kCFAllocatorDefault, cache, output, nil, .r8Unorm, width, height, 0, &outCvTexY
        )
        let outRcUV = CVMetalTextureCacheCreateTextureFromImage(
            kCFAllocatorDefault, cache, output, nil, .rg8Unorm, width / 2, height / 2, 1, &outCvTexUV
        )
        guard outRcY == kCVReturnSuccess, outRcUV == kCVReturnSuccess,
              let outYObj = outCvTexY, let outUVObj = outCvTexUV,
              let dstTexY = CVMetalTextureGetTexture(outYObj),
              let dstTexUV = CVMetalTextureGetTexture(outUVObj) else {
            return false
        }
        retainedCvTextures.append(outYObj)
        retainedCvTextures.append(outUVObj)

        guard let blit = cmdBuf.makeBlitCommandEncoder() else { return false }
        blit.copy(
            from: backingY,
            sourceSlice: 0,
            sourceLevel: 0,
            sourceOrigin: MTLOrigin(x: 0, y: 0, z: 0),
            sourceSize: MTLSize(width: width, height: height, depth: 1),
            to: dstTexY,
            destinationSlice: 0,
            destinationLevel: 0,
            destinationOrigin: MTLOrigin(x: 0, y: 0, z: 0)
        )
        blit.copy(
            from: backingUV,
            sourceSlice: 0,
            sourceLevel: 0,
            sourceOrigin: MTLOrigin(x: 0, y: 0, z: 0),
            sourceSize: MTLSize(width: width / 2, height: height / 2, depth: 1),
            to: dstTexUV,
            destinationSlice: 0,
            destinationLevel: 0,
            destinationOrigin: MTLOrigin(x: 0, y: 0, z: 0)
        )
        blit.endEncoding()

        cmdBuf.commit()
        cmdBuf.waitUntilCompleted()
        _ = retainedCvTextures.count

        guard cmdBuf.status == .completed else {
            fputs("[zterm-capture-vt] WARN: Metal NV12 atlas command buffer failed: \(cmdBuf.error?.localizedDescription ?? "unknown")\n", stderr)
            return false
        }

        backingInitialized = true
        for item in dirtyUpdates {
            lastTileStates[item.index] = item.sig
        }
        renderCount &+= 1
        if renderCount.isMultiple(of: 120) {
            CVMetalTextureCacheFlush(cache, 0)
        }
        return true
    }

    func releaseResources() {
        lastTileStates.removeAll()
        backingInitialized = false
        lastTileCount = 0
        backingY = nil
        backingUV = nil
        if let cache = textureCache {
            CVMetalTextureCacheFlush(cache, 0)
            textureCache = nil
        }
    }

    deinit {
        releaseResources()
    }
}

private final class CaptureVtContext: NSObject, SCStreamOutput, SCStreamDelegate {
    var tiles = [AtlasTile]()
    private var tileBindings = [UInt32: WindowCaptureBinding]()
    private var sources = [SCStream]()
    private var atlasFocus: UInt32?
    private struct AppliedTileConfig: Equatable {
        let width: Int
        let height: Int
        let rate: UInt32
        let showsCursor: Bool
    }
    private var atlasQuality = [UInt32: AtlasQuality]()
    private var lastAppliedTileConfigs = [UInt32: AppliedTileConfig]()
    private var pool: CVPixelBufferPool?
    private let metalDevice: MTLDevice? = MTLCreateSystemDefaultDevice()
    private var metalAtlasCompositor: MetalNv12AtlasCompositor?
    private var atlasUsesNv12 = false
    private lazy var compositor: CIContext = {
        var opts: [CIContextOption: Any] = [
            .cacheIntermediates: false,
            .workingFormat: CIFormat.RGBA8,
            .useSoftwareRenderer: false,
        ]
        if let srgb = CGColorSpace(name: CGColorSpace.sRGB) {
            opts[.workingColorSpace] = srgb
        }
        if let device = metalDevice {
            return CIContext(mtlDevice: device, options: opts)
        }
        return CIContext(options: opts)
    }()
    // Only sampleQueue touches the latest frames, render count, and the coalescing timer.
    private var frames = [Int: CVPixelBuffer]()
    private var frameSeq = [Int: UInt64]()
    private var lastSingleFrame: CVPixelBuffer?
    // Raw frames remain available for instant promotion, even for a quiet
    // window. Only a new sample invalidates its materialized small preview.
    private var previews = [Int: (divisor: UInt32, seq: UInt64, image: CIImage)]()
    private var atlasRenderCount: UInt64 = 0
    private var pendingFrame = false
    private var lastAtlasRenderTime: CFAbsoluteTime = 0
    private var waitingForAtlas = false
    private var allowPartialAtlas = false

    // A successful SCStream start alone does not mean that all tiles produced video.
    func finishAtlasStartup() {
        lock.lock()
        let pending = waitingForAtlas
        waitingForAtlas = false
        lock.unlock()
        if pending { startup.leave() }
    }

    private func tileConfig(_ tile: AtlasTile, binding: WindowCaptureBinding?) -> SCStreamConfiguration {
        let cfg = SCStreamConfiguration()
        cfg.width = Int(tile.rect.width)
        cfg.height = Int(tile.rect.height)
        cfg.queueDepth = 3
        cfg.pixelFormat = atlasUsesNv12
            ? kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
            : kCVPixelFormatType_32BGRA
        cfg.showsCursor = showsCursor
        if let binding, binding.mode == ZtermDisplayIncludingWindow {
            cfg.sourceRect = binding.sourceRect
            cfg.scalesToFit = true
            if #available(macOS 14.0, *) {
                cfg.ignoreShadowsDisplay = true
                cfg.captureResolution = .best
            }
        } else {
            cfg.scalesToFit = true
            if #available(macOS 14.0, *) {
                cfg.ignoreShadowsSingleWindow = true
                cfg.captureResolution = .best
            }
        }
        let rate = min(fps, atlasQuality[tile.windowID]?.maximumFPS ?? fps)
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(rate, 1)))
        return cfg
    }

    func setAtlasFocus(_ window: UInt32, quality: [UInt32: AtlasQuality]) -> Bool {
        lock.lock()
        guard !stopped, !tiles.isEmpty, quality.count == tiles.count, quality[window] != nil else {
            lock.unlock()
            return false
        }
        let changed = quality != atlasQuality
        guard changed || window != atlasFocus else { lock.unlock(); return true }
        atlasFocus = window
        atlasQuality = quality
        forceNextKeyframe = true
        if changed { enqueueConfigurationLocked() }
        lock.unlock()
        sampleQueue.async { [weak self] in self?.renderAtlas() }
        return true
    }

    func updateAtlasTiles(_ newTiles: [AtlasTile]) -> Bool {
        lock.lock()
        guard !stopped, !tiles.isEmpty, newTiles.count == tiles.count else {
            lock.unlock()
            return false
        }
        var reordered = [AtlasTile]()
        reordered.reserveCapacity(tiles.count)
        for existing in tiles {
            guard let updated = newTiles.first(where: { $0.pid == existing.pid && $0.windowID == existing.windowID }) else {
                lock.unlock()
                return false
            }
            reordered.append(updated)
        }
        tiles = reordered
        forceNextKeyframe = true
        enqueueConfigurationLocked()
        lock.unlock()
        sampleQueue.async { [weak self] in
            self?.metalAtlasCompositor?.invalidateLayout()
            self?.previews.removeAll()
            self?.renderAtlas()
        }
        return true
    }

    private func createAtlasPool() throws {
        let outW = Int(width)
        let outH = Int(height)
        if let device = metalDevice, outW >= 2, outH >= 2, outW.isMultiple(of: 2), outH.isMultiple(of: 2) {
            if let existing = metalAtlasCompositor, existing.width == outW, existing.height == outH {
                // Reuse existing GPU compositor for matching dimensions.
            } else {
                metalAtlasCompositor?.releaseResources()
                metalAtlasCompositor = MetalNv12AtlasCompositor(device: device, width: outW, height: outH)
            }
            if metalAtlasCompositor != nil {
                let attrs: [CFString: Any] = [
                    kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
                    kCVPixelBufferWidthKey: outW,
                    kCVPixelBufferHeightKey: outH,
                    kCVPixelBufferMetalCompatibilityKey: true,
                    kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any],
                ]
                guard CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &pool) == kCVReturnSuccess else {
                    metalAtlasCompositor?.releaseResources()
                    metalAtlasCompositor = nil
                    atlasUsesNv12 = false
                    throw NSError(domain: "AtlasPixelBufferPool", code: 1)
                }
                atlasUsesNv12 = true
                return
            }
        }
        atlasUsesNv12 = false
        let attrs: [CFString: Any] = [
            kCVPixelBufferPixelFormatTypeKey: kCVPixelFormatType_32BGRA,
            kCVPixelBufferWidthKey: width, kCVPixelBufferHeightKey: height,
            kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]
        ]
        guard CVPixelBufferPoolCreate(nil, nil, attrs as CFDictionary, &pool) == kCVReturnSuccess else {
            throw NSError(domain: "AtlasPixelBufferPool", code: 1)
        }
    }

    private func startAtlas(_ content: SCShareableContent) async throws {
        try createAtlasPool()
        lock.lock()
        if stopped { lock.unlock(); return }
        startup.enter()
        waitingForAtlas = true
        lock.unlock()
        do {
            var prepared: [(tile: AtlasTile, binding: WindowCaptureBinding, source: SCStream, wantAudio: Bool)] = []
            prepared.reserveCapacity(tiles.count)
            for (index, tile) in tiles.enumerated() {
                guard let window = content.windows.first(where: {
                    $0.windowID == tile.windowID && $0.owningApplication?.processID == tile.pid
                }) else { throw NSError(domain: "AtlasWindowUnavailable", code: Int(tile.windowID)) }
                let binding = resolveWindowCaptureBinding(window: window, displays: content.displays)
                let modeLabel = binding.mode == ZtermDisplayIncludingWindow ? "display-including" : "desktop-independent"
                fputs("[zterm-capture-vt] atlas tile pid=\(tile.pid) win=\(tile.windowID) filter=\(modeLabel) srcRect=\(binding.sourceRect)\n", stderr)
                let source = SCStream(filter: binding.filter, configuration: tileConfig(tile, binding: binding), delegate: self)
                try source.addStreamOutput(self, type: .screen, sampleHandlerQueue: sampleQueue)
                prepared.append((tile, binding, source, false))
            }
            lock.lock()
            if stopped { lock.unlock(); return }
            for item in prepared {
                tileBindings[item.tile.windowID] = item.binding
                sources.append(item.source)
            }
            lock.unlock()
            try await withThrowingTaskGroup(of: Void.self) { group in
                for item in prepared {
                    let source = item.source
                    group.addTask {
                        try await source.startCapture()
                    }
                }
                try await group.waitForAll()
            }
            lock.lock()
            let cancelled = stopped
            lock.unlock()
            if cancelled {
                await withTaskGroup(of: Void.self) { group in
                    for item in prepared {
                        let source = item.source
                        group.addTask { try? await source.stopCapture() }
                    }
                }
                return
            }
        } catch {
            lock.lock()
            let started = sources
            sources.removeAll()
            tileBindings.removeAll()
            let stalePool = pool
            pool = nil
            lock.unlock()
            if !started.isEmpty {
                await withTaskGroup(of: Void.self) { group in
                    for source in started {
                        group.addTask { try? await source.stopCapture() }
                    }
                }
            }
            if let stalePool {
                CVPixelBufferPoolFlush(stalePool, .excessBuffers)
            }
            sampleQueue.async { [weak self] in
                self?.frames.removeAll()
                self?.frameSeq.removeAll()
                self?.previews.removeAll()
                self?.lastAtlasRenderTime = 0
                self?.allowPartialAtlas = false
                self?.metalAtlasCompositor?.releaseResources()
                self?.metalAtlasCompositor = nil
                self?.atlasUsesNv12 = false
            }
            throw error
        }
        sampleQueue.asyncAfter(deadline: .now() + .milliseconds(900)) { [weak self] in
            guard let self = self else { return }
            self.lock.lock()
            let stillWaiting = !self.stopped && self.waitingForAtlas
            self.lock.unlock()
            guard stillWaiting else { return }
            self.allowPartialAtlas = true
            if !self.frames.isEmpty {
                self.renderAtlas()
            }
        }
        startGeometrySyncIfNeeded()
    }

    private func scheduleAtlas() {
        guard !pendingFrame, frames.count == tiles.count || (allowPartialAtlas && !frames.isEmpty) else { return }
        lock.lock()
        let interval = 1.0 / Double(max(fps, 1))
        lock.unlock()
        let elapsed = CFAbsoluteTimeGetCurrent() - lastAtlasRenderTime
        let remaining = interval - elapsed
        if remaining <= 0.001 {
            renderAtlas()
            return
        }
        pendingFrame = true
        sampleQueue.asyncAfter(deadline: .now() + remaining) { [weak self] in
            guard let self = self else { return }
            self.pendingFrame = false
            self.renderAtlas()
        }
    }

    private func renderAtlas() {
        autoreleasepool {
            lock.lock()
            let ready = !stopped && sources.count == tiles.count
            lock.unlock()
            guard ready else { return }
            lastAtlasRenderTime = CFAbsoluteTimeGetCurrent()
            guard let output = composeAtlas() else { return }
            encode(output, pts: CMClockGetTime(CMClockGetHostTimeClock()), dur: .invalid)
        }
    }

    private func composeAtlas() -> CVPixelBuffer? {
        lock.lock()
        let quality = atlasQuality
        lock.unlock()
        guard let pool = pool else { return nil }
        var buffer: CVPixelBuffer?
        let limit = [kCVPixelBufferPoolAllocationThresholdKey: 3] as CFDictionary
        guard CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(nil, pool, limit, &buffer) == kCVReturnSuccess,
              let output = buffer else { return nil }
        if atlasUsesNv12, let metalCompositor = metalAtlasCompositor {
            guard metalCompositor.compose(
                tiles: tiles,
                frames: frames,
                frameSeq: frameSeq,
                quality: quality,
                output: output
            ) else { return nil }
            atlasRenderCount &+= 1
            CVBufferSetAttachment(output, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
            CVBufferSetAttachment(output, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, .shouldPropagate)
            CVBufferSetAttachment(output, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate)
            return output
        }
        let bounds = CGRect(x: 0, y: 0, width: Int(width), height: Int(height))
        var image = CIImage(color: .black).cropped(to: bounds)
        for (i, tile) in tiles.enumerated() {
            guard let frame = frames[i] else { continue }
            let seq = frameSeq[i] ?? 0
            let r = tile.rect
            let source = CIImage(cvPixelBuffer: frame)
            let divisor = quality[tile.windowID]?.divisor ?? 1
            let layer: CIImage
            if divisor > 1 {
                if previews[i]?.divisor != divisor || previews[i]?.seq != seq {
                    let small = source.transformed(by: CGAffineTransform(
                        scaleX: 1 / CGFloat(divisor), y: 1 / CGFloat(divisor)))
                    guard let pixels = compositor.createCGImage(small, from: small.extent.integral) else { return nil }
                    let low = CIImage(cgImage: pixels).transformed(by: CGAffineTransform(
                        scaleX: CGFloat(divisor), y: CGFloat(divisor)))
                    previews[i] = (divisor, seq, low)
                }
                guard let preview = previews[i] else { return nil }
                layer = preview.image
            } else {
                previews.removeValue(forKey: i)
                layer = source
            }
            let srcExtent = layer.extent
            let fitLayer: CIImage
            if srcExtent.width > 0 && srcExtent.height > 0 &&
               (abs(srcExtent.width - r.width) > 1 || abs(srcExtent.height - r.height) > 1) {
                let s = min(r.width / srcExtent.width, r.height / srcExtent.height)
                let scaledW = srcExtent.width * s
                let scaledH = srcExtent.height * s
                let dx = r.minX + (r.width - scaledW) * 0.5 - srcExtent.minX * s
                let dy = r.minY + (r.height - scaledH) * 0.5 - srcExtent.minY * s
                fitLayer = layer.transformed(by: CGAffineTransform(scaleX: s, y: s).translatedBy(x: dx / s, y: dy / s))
            } else {
                fitLayer = layer.transformed(by: CGAffineTransform(translationX: r.minX - srcExtent.minX, y: r.minY - srcExtent.minY))
            }
            let tileBg = CIImage(color: .black).cropped(to: r)
            image = fitLayer.cropped(to: r).composited(over: tileBg).composited(over: image)
        }
        compositor.render(image, to: output)
        atlasRenderCount &+= 1
        if atlasRenderCount.isMultiple(of: 120) {
            compositor.clearCaches()
        }
        CVBufferSetAttachment(output, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(output, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_ITU_R_709_2, .shouldPropagate)
        CVBufferSetAttachment(output, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_709_2, .shouldPropagate)
        return output
    }
    let ctx: UnsafeMutableRawPointer?
    let onNalu: ZtermVtNaluCallback
    let onError: ZtermVtErrorCallback?
    let sampleQueue = DispatchQueue(label: "com.zterm.capture-vt.samples", qos: .userInteractive)
    let startup = DispatchGroup()
    let lock = NSLock()
    private let errorCallbackLock = NSLock()
    private var errorCallbacksEnabled = true
    private var configurationUpdate: Task<Void, Never>?
    private var atlasConfigLoopRunning = false
    private var atlasConfigDirty = false
    private var geometrySyncTask: Task<Void, Never>?
    private var singleWindowBinding: WindowCaptureBinding?

    var useHevc: Bool
    var width: UInt32
    var height: UInt32
    var fps: UInt32
    var bitrateBps: UInt32
    var keyframeIntervalSec: UInt32
    var targetPid: Int32
    var targetWindowId: UInt32
    var targetDisplayId: UInt32 = 0
    var cropX: Double = 0
    var cropY: Double = 0
    var cropW: Double = 0
    var cropH: Double = 0
    var showsCursor: Bool = false
    var gameMode: Bool = false
    private var lastSingleStreamConfigKey: SingleStreamConfigKey?
    var samplingScalePct: UInt32 = 100
    var forceNextKeyframe = true
    private var pendingCompactRecoveryBps: UInt32? = nil
    private var restoreNormalRateAfterIdr = false
    private var rateUpdateScheduled = false
    private var lastAppliedVtBitrate: UInt32 = 0
    private var lastAppliedVtFps: UInt32 = 0
    private var lastAppliedVtGop: UInt32 = 0
    private var lastAppliedVtLanDirect: Bool = true
    private var captureCeilingFps: UInt32 = 60
    private var lastEncodedPtsSec: Double = -1.0
    var isLanDirect: Bool = true
    var stopped = false

    var stream: SCStream?
    var session: VTCompressionSession?
    var sessionWidth: UInt32 = 0
    var sessionHeight: UInt32 = 0
    var activeFilter: SCContentFilter?
    var switchEpoch: UInt64 = 0
    var displaySleepAssertionId: UInt32 = 0

    init(
        ctx: UnsafeMutableRawPointer?,
        onNalu: ZtermVtNaluCallback,
        onError: ZtermVtErrorCallback?,
        useHevc: Bool,
        width: UInt32,
        height: UInt32,
        fps: UInt32,
        bitrateBps: UInt32,
        keyframeIntervalSec: UInt32,
        targetPid: Int32,
        targetWindowId: UInt32
    ) {
        self.ctx = ctx
        self.onNalu = onNalu
        self.onError = onError
        self.useHevc = useHevc
        self.width = width
        self.height = height
        self.fps = max(1, min(144, fps))
        self.captureCeilingFps = max(15, self.fps)
        self.bitrateBps = max(500_000, bitrateBps)
        self.keyframeIntervalSec = max(1, min(30, keyframeIntervalSec))
        self.targetPid = targetPid
        self.targetWindowId = targetWindowId
    }

    func reportError(_ message: String, sourceStopped: Bool = false) {
        fputs("[zterm-capture-vt] ERROR: \(message)\n", stderr)
        errorCallbackLock.lock()
        defer { errorCallbackLock.unlock() }
        guard errorCallbacksEnabled, let cb = onError else { return }
        message.withCString { cstr in
            cb(ctx, cstr, sourceStopped)
        }
    }

    // Caller must hold self.lock and execute on sampleQueue; returns with self.lock held.
    func ensureCompressionSession(width: UInt32, height: UInt32) -> VTCompressionSession? {
        if let existing = session, self.sessionWidth == width, self.sessionHeight == height {
            return existing
        }
        let oldSession = session
        session = nil
        self.sessionWidth = 0
        self.sessionHeight = 0
        self.lastAppliedVtBitrate = 0
        self.lastAppliedVtFps = 0
        self.lastAppliedVtGop = 0
        let b = self.bitrateBps
        let actualFps = self.fps
        let f = self.captureCeilingFps
        let g = self.keyframeIntervalSec
        let codecType: CMVideoCodecType = useHevc ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264
        lock.unlock()

        if let old = oldSession {
            VTCompressionSessionCompleteFrames(old, untilPresentationTimeStamp: .invalid)
            VTCompressionSessionInvalidate(old)
        }

        var encoderSpec: [CFString: Any] = [
            kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true,
        ]
        var lowLatencyEnabled = false
        if #available(macOS 11.3, *) {
            encoderSpec[kVTVideoEncoderSpecification_EnableLowLatencyRateControl] = true
            lowLatencyEnabled = true
        }
        var newSession: VTCompressionSession?
        var status = VTCompressionSessionCreate(
            allocator: kCFAllocatorDefault,
            width: Int32(width),
            height: Int32(height),
            codecType: codecType,
            encoderSpecification: encoderSpec as CFDictionary,
            imageBufferAttributes: nil,
            compressedDataAllocator: nil,
            outputCallback: vtOutputCallback,
            refcon: Unmanaged.passUnretained(self).toOpaque(),
            compressionSessionOut: &newSession
        )
        if status != noErr && lowLatencyEnabled {
            if #available(macOS 11.3, *) {
                encoderSpec.removeValue(forKey: kVTVideoEncoderSpecification_EnableLowLatencyRateControl)
            }
            newSession = nil
            status = VTCompressionSessionCreate(
                allocator: kCFAllocatorDefault,
                width: Int32(width),
                height: Int32(height),
                codecType: codecType,
                encoderSpecification: encoderSpec as CFDictionary,
                imageBufferAttributes: nil,
                compressedDataAllocator: nil,
                outputCallback: vtOutputCallback,
                refcon: Unmanaged.passUnretained(self).toOpaque(),
                compressionSessionOut: &newSession
            )
        }
        guard status == noErr, let vt = newSession else {
            reportError("VTCompressionSessionCreate failed: \(status)")
            lock.lock()
            return nil
        }
        applyInitialSessionProperties(vt)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: f))
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: Double(g)))
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: f * g))
        applyDynamicRateProperties(vt, bitrateBps: b, fps: actualFps, keyframeIntervalSec: g, forceApply: true)
        let prepared = VTCompressionSessionPrepareToEncodeFrames(vt)
        if prepared != noErr {
            VTCompressionSessionInvalidate(vt)
            reportError("VTCompressionSessionPrepareToEncodeFrames failed: \(prepared)")
            lock.lock()
            return nil
        }

        lock.lock()
        if self.stopped {
            lock.unlock()
            VTCompressionSessionInvalidate(vt)
            lock.lock()
            return nil
        }
        session = vt
        self.sessionWidth = width
        self.sessionHeight = height
        forceNextKeyframe = true
        return vt
    }

    func applyInitialSessionProperties(_ vt: VTCompressionSession) {
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_AllowTemporalCompression, value: kCFBooleanTrue)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_MaxFrameDelayCount, value: NSNumber(value: 1))
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_PrioritizeEncodingSpeedOverQuality, value: kCFBooleanTrue)
        VTSessionSetProperty(
            vt,
            key: kVTCompressionPropertyKey_ProfileLevel,
            value: useHevc ? kVTProfileLevel_HEVC_Main_AutoLevel : kVTProfileLevel_H264_High_AutoLevel
        )
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_ColorPrimaries, value: kCVImageBufferColorPrimaries_ITU_R_709_2)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_TransferFunction, value: kCVImageBufferTransferFunction_ITU_R_709_2)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_YCbCrMatrix, value: kCVImageBufferYCbCrMatrix_ITU_R_709_2)
        if !useHevc {
            VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_H264EntropyMode, value: kVTH264EntropyMode_CABAC)
        }
    }

    func applyDynamicRateProperties(
        _ vt: VTCompressionSession,
        bitrateBps: UInt32,
        fps: UInt32,
        keyframeIntervalSec: UInt32,
        forceApply: Bool = false
    ) {
        let isLan = self.isLanDirect
        if !forceApply
            && bitrateBps == lastAppliedVtBitrate
            && fps == lastAppliedVtFps
            && isLan == lastAppliedVtLanDirect
        {
            return
        }
        lastAppliedVtBitrate = bitrateBps
        lastAppliedVtFps = fps
        lastAppliedVtGop = keyframeIntervalSec
        lastAppliedVtLanDirect = isLan
        let windowSec = Double(max(1, zterm_vt_window_ms(isLan))) / 1000.0
        let effectiveAvgBitrate = zterm_vt_effective_average_bitrate_bps(bitrateBps, fps, self.captureCeilingFps)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: max(1, fps)))
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: effectiveAvgBitrate))
        var burstBytes: UInt32 = 0
        var maxQp: UInt32 = isLan ? 36 : 51
        zterm_vt_rate_control_plan(bitrateBps, !tiles.isEmpty, self.gameMode, isLan, &burstBytes, &maxQp)
        let maxBytesPerWindow = NSNumber(value: burstBytes)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_DataRateLimits, value: [maxBytesPerWindow, NSNumber(value: windowSec)] as CFArray)
        // Keep MaxKeyFrameInterval* frozen at session creation to avoid unsolicited IDR bursts,
        // while ExpectedFrameRate tracks active QoS fps so VideoToolbox's bit reservoir stays accurate.
        if #available(macOS 12.0, *) {
            VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_MaxAllowedFrameQP, value: NSNumber(value: Int(min(51, maxQp))))
        }
    }

    private func releaseDisplaySleepAssertion() {
        lock.lock()
        let prev = displaySleepAssertionId
        displaySleepAssertionId = 0
        lock.unlock()
        if prev != 0 {
            zterm_power_release_assertion(prev)
        }
    }

    private func captureSource(_ content: SCShareableContent, attempt: UInt32)
        -> (plan: ZtermWakeAction, display: SCDisplay?, window: SCWindow?) {
        let explicit = targetDisplayId > 0
        let crop = cropW > 0 && cropH > 0
        let displayId = explicit ? targetDisplayId : CGMainDisplayID()
        let display = (explicit || crop)
            ? content.displays.first(where: { $0.displayID == displayId }) ?? (explicit ? nil : content.displays.first)
            : content.displays.first
        let requested = targetPid > 0 && targetWindowId > 0
        let window = requested ? content.windows.first(where: {
            $0.windowID == targetWindowId && $0.owningApplication?.processID == targetPid
        }) : nil
        let awake = !zterm_power_is_display_asleep(targetDisplayId)
        let plan = zterm_capture_wake_plan(explicit, crop, requested, display != nil && awake,
            window != nil, !content.displays.isEmpty || awake, attempt)
        return (plan, display, window)
    }

    func start() async {
        fputs("[zterm-capture-vt] start() enter pid=\(targetPid) win=\(targetWindowId) disp=\(targetDisplayId)\n", stderr)
        let acquiredDispAssert = zterm_power_prevent_idle_display_sleep()
        lock.lock()
        if stopped {
            lock.unlock()
            if acquiredDispAssert != 0 {
                zterm_power_release_assertion(acquiredDispAssert)
            }
            return
        }
        displaySleepAssertionId = acquiredDispAssert
        lock.unlock()

        var startedStream = false
        defer {
            if !startedStream {
                releaseDisplaySleepAssertion()
            }
        }

        if zterm_power_is_display_asleep(targetDisplayId) {
            _ = zterm_power_wake_display_user_activity()
        }

        do {
            var content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            if !tiles.isEmpty {
                try await startAtlas(content)
                startedStream = true
                return
            }
            var attempt: UInt32 = 0
            var source = captureSource(content, attempt: attempt)
            while source.plan == ZtermWakeAndRetry {
                lock.lock()
                let wasStopped = stopped
                lock.unlock()
                if wasStopped { return }
                _ = zterm_power_wake_display_user_activity()
                try await Task.sleep(nanoseconds: 250_000_000)
                content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                attempt += 1
                source = captureSource(content, attempt: attempt)
            }
            fputs("[zterm-capture-vt] SCShareableContent displays=\(content.displays.count) windows=\(content.windows.count) wakeAttempts=\(attempt)\n", stderr)
            let filter: SCContentFilter
            var windowBinding: WindowCaptureBinding? = nil
            var outW = width
            var outH = height
            var effectiveCropW = cropW
            var effectiveCropH = cropH
            switch source.plan {
            case ZtermOpenDisplay:
                guard let display = source.display else {
                    reportError("Capture display unavailable")
                    return
                }
                filter = SCContentFilter(display: display, excludingWindows: ztermPrivacyExcludedWindows(content.windows))
                if outW == 0 || outH == 0 {
                    let scale = displayScaleFactor(displayId: display.displayID)
                    let crop = cropW > 0 && cropH > 0
                    outW = UInt32(max(320, ((crop ? cropW : Double(display.width)) * scale).rounded()))
                    outH = UInt32(max(240, ((crop ? cropH : Double(display.height)) * scale).rounded()))
                }
            case ZtermOpenWindow, ZtermOpenHeadlessWindow:
                guard let win = source.window else {
                    reportError("Capture window unavailable")
                    return
                }
                let binding = resolveWindowCaptureBinding(
                    window: win,
                    displays: content.displays,
                    allowDisplayFilter: source.plan == ZtermOpenWindow
                )
                let modeLabel = binding.mode == ZtermDisplayIncludingWindow ? "display-including" : "desktop-independent"
                fputs("[zterm-capture-vt] single win pid=\(targetPid) win=\(targetWindowId) filter=\(modeLabel) srcRect=\(binding.sourceRect)\n", stderr)
                filter = binding.filter
                windowBinding = binding
                effectiveCropW = 0
                effectiveCropH = 0
                if outW == 0 || outH == 0 {
                    let scale = displayScaleFactor(displayId: CGMainDisplayID())
                    outW = UInt32(max(320.0, Double(win.frame.width) * scale).rounded())
                    outH = UInt32(max(240.0, Double(win.frame.height) * scale).rounded())
                }
            case ZtermRejectSource:
                reportError("No available capture source for display \(targetDisplayId), window \(targetWindowId), process \(targetPid)")
                return
            default:
                reportError("Invalid capture wake plan")
                return
            }

            // Ensure even dimensions for YUV420 hardware encoder
            outW = outW & ~1
            outH = outH & ~1

            let cfg = buildSingleStreamConfig(
                width: outW,
                height: outH,
                fps: fps,
                showsCursor: showsCursor,
                cropRect: (effectiveCropW > 0 && effectiveCropH > 0)
                    ? CGRect(x: cropX, y: cropY, width: effectiveCropW, height: effectiveCropH)
                    : nil,
                binding: windowBinding
            )

            let scStream = SCStream(filter: filter, configuration: cfg, delegate: self)
            try scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: sampleQueue)
            try await scStream.startCapture()
            fputs("[zterm-capture-vt] SCStream started \(outW)x\(outH) pid=\(targetPid) win=\(targetWindowId)\n", stderr)

            lock.lock()
            if stopped {
                lock.unlock()
                try? await scStream.stopCapture()
                return
            }
            self.activeFilter = filter
            self.singleWindowBinding = windowBinding
            self.stream = scStream
            self.width = outW
            self.height = outH
            let initRect: CGRect = (effectiveCropW > 0 && effectiveCropH > 0)
                ? CGRect(x: cropX, y: cropY, width: effectiveCropW, height: effectiveCropH)
                : (windowBinding?.mode == ZtermDisplayIncludingWindow ? windowBinding!.sourceRect : .zero)
            self.lastSingleStreamConfigKey = SingleStreamConfigKey(
                width: outW,
                height: outH,
                fps: fps,
                showsCursor: showsCursor,
                gameMode: self.gameMode,
                sourceRect: initRect,
                bindingMode: windowBinding?.mode.rawValue ?? 0,
                switchEpoch: self.switchEpoch
            )
            startedStream = true
            lock.unlock()
            PrivacyCurtainController.shared.registerSession(self)
            if windowBinding != nil {
                startGeometrySyncIfNeeded()
            }
        } catch {
            reportError("ScreenCaptureKit start failed: \(error.localizedDescription)")
            if !tiles.isEmpty { finishAtlasStartup() }
        }
    }

    private static func scaleCaptureDimension(_ base: UInt32, scalePct: UInt32, minDim: UInt32) -> UInt32 {
        let clampedPct = max(25, min(100, scalePct))
        if clampedPct >= 100 { return base }
        let floorDim = min(base, minDim)
        let scaledEven = ((base * clampedPct / 100) / 2) * 2
        return min(base, max(floorDim, scaledEven))
    }

    func update(bitrateBps: UInt32, fps: UInt32, keyframeIntervalSec: UInt32, showsCursor: Bool) {
        lock.lock()
        let nextFps = max(1, min(144, fps))
        let nextBitrate = max(500_000, bitrateBps)
        let nextGop = max(1, min(30, keyframeIntervalSec))
        let ceilingIncreased = nextFps > self.captureCeilingFps
        if ceilingIncreased {
            self.captureCeilingFps = nextFps
        }
        let configChanged = showsCursor != self.showsCursor || ceilingIncreased
        self.bitrateBps = nextBitrate
        self.fps = nextFps
        self.keyframeIntervalSec = nextGop
        self.showsCursor = showsCursor
        if configChanged { enqueueConfigurationLocked() }
        let isStopped = self.stopped
        var scheduleRateUpdate = false
        if !isStopped && !self.rateUpdateScheduled {
            self.rateUpdateScheduled = true
            scheduleRateUpdate = true
        }
        lock.unlock()

        if scheduleRateUpdate {
            // Coalesce rate updates onto sampleQueue and never call VideoToolbox while holding self.lock,
            // preventing XPC saturation and AB-BA deadlock during multi-client fan-out.
            sampleQueue.async { [weak self] in
                guard let self = self else { return }
                self.lock.lock()
                self.rateUpdateScheduled = false
                let vt = self.stopped ? nil : self.session
                let b = self.bitrateBps
                let f = self.fps
                let g = self.keyframeIntervalSec
                self.lock.unlock()
                if let vt = vt {
                    self.applyDynamicRateProperties(vt, bitrateBps: b, fps: f, keyframeIntervalSec: g)
                }
            }
        }

    }

    func updateSamplingScale(scalePct: UInt32) {
        lock.lock()
        let nextScale = max(25, min(100, scalePct))
        let changed = nextScale != self.samplingScalePct
        self.samplingScalePct = nextScale
        if changed {
            self.forceNextKeyframe = true
            enqueueConfigurationLocked()
        }
        lock.unlock()
    }

    func setLanDirect(_ lanDirect: Bool) {
        lock.lock()
        let changed = lanDirect != self.isLanDirect
        self.isLanDirect = lanDirect
        let isStopped = self.stopped
        let vt = isStopped ? nil : self.session
        let b = self.bitrateBps
        let actualFps = self.fps
        let f = self.captureCeilingFps
        let g = self.keyframeIntervalSec
        lock.unlock()
        if changed && !isStopped, let vt {
            sampleQueue.async { [weak self] in
                self?.applyDynamicRateProperties(vt, bitrateBps: b, fps: f, keyframeIntervalSec: g, forceApply: true)
            }
        }
    }

    func setGameMode(_ enabled: Bool) {
        lock.lock()
        let changed = enabled != self.gameMode
        self.gameMode = enabled
        if changed {
            enqueueConfigurationLocked()
        }
        let isStopped = self.stopped
        lock.unlock()
        if changed && !isStopped {
            sampleQueue.async { [weak self] in
                guard let self = self else { return }
                self.lock.lock()
                let vt = self.stopped ? nil : self.session
                let b = self.bitrateBps
                let f = self.fps
                let g = self.keyframeIntervalSec
                self.lock.unlock()
                if let vt = vt {
                    self.applyDynamicRateProperties(vt, bitrateBps: b, fps: f, keyframeIntervalSec: g, forceApply: true)
                }
            }
        }
    }

    func refreshCapture() {
        lock.lock()
        guard !stopped, let _ = stream else {
            lock.unlock()
            return
        }
        self.forceNextKeyframe = true
        lock.unlock()
    }

    func setSourceRect(x: Double, y: Double, w: Double, h: Double, width: UInt32, height: UInt32) {
        lock.lock()
        self.width = width
        self.height = height
        self.cropX = x
        self.cropY = y
        self.cropW = w
        self.cropH = h
        self.forceNextKeyframe = true
        enqueueConfigurationLocked()
        lock.unlock()
    }

    private func buildSingleStreamConfig(
        width outW: UInt32,
        height outH: UInt32,
        fps curFps: UInt32,
        showsCursor curShowsCursor: Bool,
        cropRect: CGRect?,
        binding: WindowCaptureBinding?
    ) -> SCStreamConfiguration {
        let cfg = SCStreamConfiguration()
        cfg.width = Int(outW)
        cfg.height = Int(outH)
        cfg.scalesToFit = true
        if let cropRect {
            cfg.sourceRect = cropRect
            if #available(macOS 14.0, *) {
                cfg.ignoreShadowsSingleWindow = true
            }
        } else if let binding, binding.mode == ZtermDisplayIncludingWindow {
            cfg.sourceRect = binding.sourceRect
            if #available(macOS 14.0, *) {
                cfg.ignoreShadowsDisplay = true
                cfg.captureResolution = .best
            }
        } else {
            if #available(macOS 14.0, *) {
                cfg.ignoreShadowsSingleWindow = true
            }
        }
        cfg.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(max(curFps, 1)))
        cfg.queueDepth = 3
        cfg.showsCursor = curShowsCursor
        return cfg
    }

    // Level-triggered coalesced reconfiguration loop so rapid focus/QoS updates
    // never cancel an in-flight update or poison lastAppliedTileConfigs.
    private func drainAtlasConfigurationLoop() async {
        while true {
            let pendingUpdates: [(SCStream, UInt32, SCStreamConfiguration, AppliedTileConfig)]
            lock.lock()
            if stopped || tiles.isEmpty || !atlasConfigDirty {
                atlasConfigDirty = false
                atlasConfigLoopRunning = false
                lock.unlock()
                return
            }
            atlasConfigDirty = false
            pendingUpdates = zip(sources, tiles).sorted { lhs, rhs in
                let lFocus = lhs.1.windowID == atlasFocus
                let rFocus = rhs.1.windowID == atlasFocus
                if lFocus != rFocus { return lFocus }
                return (lhs.1.rect.width * lhs.1.rect.height) > (rhs.1.rect.width * rhs.1.rect.height)
            }.compactMap { (source, tile) in
                let rate = min(fps, atlasQuality[tile.windowID]?.maximumFPS ?? fps)
                let signature = AppliedTileConfig(
                    width: Int(tile.rect.width),
                    height: Int(tile.rect.height),
                    rate: max(rate, 1),
                    showsCursor: showsCursor
                )
                if lastAppliedTileConfigs[tile.windowID] == signature {
                    return nil
                }
                let cfg = tileConfig(tile, binding: tileBindings[tile.windowID])
                return (source, tile.windowID, cfg, signature)
            }
            lock.unlock()
            if pendingUpdates.isEmpty {
                continue
            }
            let results: [(UInt32, AppliedTileConfig, String?)] = await withTaskGroup(
                of: (UInt32, AppliedTileConfig, String?).self
            ) { group in
                for (source, windowID, cfg, signature) in pendingUpdates {
                    group.addTask {
                        do {
                            try await source.updateConfiguration(cfg)
                            return (windowID, signature, nil)
                        } catch {
                            return (windowID, signature, "Atlas configuration: \(error.localizedDescription)")
                        }
                    }
                }
                var collected = [(UInt32, AppliedTileConfig, String?)]()
                for await item in group {
                    collected.append(item)
                }
                return collected
            }
            var errors = [String]()
            var anyGrew = false
            lock.lock()
            if stopped {
                atlasConfigDirty = false
                atlasConfigLoopRunning = false
                lock.unlock()
                return
            }
            for (windowID, signature, errorMessage) in results {
                if let errorMessage {
                    lastAppliedTileConfigs.removeValue(forKey: windowID)
                    errors.append(errorMessage)
                } else {
                    let prev = lastAppliedTileConfigs[windowID]
                    if prev == nil || prev!.width < signature.width || prev!.height < signature.height {
                        anyGrew = true
                    }
                    lastAppliedTileConfigs[windowID] = signature
                }
            }
            if anyGrew {
                forceNextKeyframe = true
            }
            lock.unlock()
            if anyGrew {
                sampleQueue.async { [weak self] in self?.renderAtlas() }
            }
            for err in errors {
                reportError(err)
            }
        }
    }

    // Serialize quality and crop changes so an earlier app cannot win a rapid A-B-A switch.
    private func enqueueConfigurationLocked() {
        if !stopped && !tiles.isEmpty {
            atlasConfigDirty = true
            if atlasConfigLoopRunning {
                return
            }
            atlasConfigLoopRunning = true
            configurationUpdate = Task { [weak self] in
                await self?.drainAtlasConfigurationLoop()
            }
            return
        }
        guard !stopped, let scStream = stream else { return }
        let (x, y, w, h) = (cropX, cropY, cropW, cropH)
        let curScale = self.samplingScalePct
        let outW = Self.scaleCaptureDimension(self.width, scalePct: curScale, minDim: 320)
        let outH = Self.scaleCaptureDimension(self.height, scalePct: curScale, minDim: 240)
        let curFps = self.captureCeilingFps
        let curShowsCursor = self.showsCursor
        let binding = self.singleWindowBinding
        let cropRect: CGRect? = (w > 0 && h > 0) ? CGRect(x: x, y: y, width: w, height: h) : nil
        let effectiveRect: CGRect = cropRect ?? (binding?.mode == ZtermDisplayIncludingWindow ? binding!.sourceRect : .zero)
        let nextKey = SingleStreamConfigKey(
            width: outW,
            height: outH,
            fps: curFps,
            showsCursor: curShowsCursor,
            gameMode: gameMode,
            sourceRect: effectiveRect,
            bindingMode: binding?.mode.rawValue ?? 0,
            switchEpoch: switchEpoch
        )
        if nextKey == lastSingleStreamConfigKey {
            if forceNextKeyframe {
                sampleQueue.async { [weak self] in self?.reencodeLastSingleFrameIfNeeded() }
            }
            return
        }
        let prevKey = lastSingleStreamConfigKey
        lastSingleStreamConfigKey = nextKey
        let needsKeyframe = self.forceNextKeyframe || (prevKey.map {
            $0.width != nextKey.width
                || $0.height != nextKey.height
                || $0.sourceRect != nextKey.sourceRect
                || $0.bindingMode != nextKey.bindingMode
                || $0.switchEpoch != nextKey.switchEpoch
        } ?? true)
        let cfg = buildSingleStreamConfig(
            width: outW,
            height: outH,
            fps: curFps,
            showsCursor: curShowsCursor,
            cropRect: cropRect,
            binding: binding
        )
        let previous = configurationUpdate
        previous?.cancel()
        configurationUpdate = Task { [weak self] in
            await previous?.value
            guard !Task.isCancelled, let self, self.isActive(scStream) else { return }
            do {
                try await scStream.updateConfiguration(cfg)
                if needsKeyframe {
                    self.requestKeyframe()
                }
            } catch {
                self.reportError("ScreenCaptureKit configuration failed: \(error.localizedDescription)")
            }
        }
    }

    private func isActive(_ candidate: SCStream) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return !stopped && stream === candidate
    }

    private func startGeometrySyncIfNeeded() {
        lock.lock()
        guard !stopped, geometrySyncTask == nil else {
            lock.unlock()
            return
        }
        geometrySyncTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 500_000_000)
                guard let self, !Task.isCancelled else { break }
                await self.syncWindowBindingsOnce()
            }
        }
        lock.unlock()
    }

    private func currentWindowGeometry(_ windowID: UInt32) -> (isOnScreen: Bool, frame: CGRect)? {
        guard windowID > 0,
              let list = CGWindowListCopyWindowInfo([.optionIncludingWindow], CGWindowID(windowID)) as? [[String: Any]],
              let info = list.first,
              let bounds = info[kCGWindowBounds as String] as? [String: Any],
              let x = (bounds["X"] as? NSNumber)?.doubleValue,
              let y = (bounds["Y"] as? NSNumber)?.doubleValue,
              let w = (bounds["Width"] as? NSNumber)?.doubleValue,
              let h = (bounds["Height"] as? NSNumber)?.doubleValue else {
            return nil
        }
        let onScreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
        return (onScreen, CGRect(x: x, y: y, width: w, height: h))
    }

    private func onlineDisplayContaining(_ frame: CGRect) -> Bool {
        guard frame.width >= 2.0, frame.height >= 2.0 else { return false }
        for dispId in ztermCatalogOnlineDisplays() {
            if CGDisplayBounds(dispId).insetBy(dx: -1.0, dy: -1.0).contains(frame),
               zterm_power_is_display_asleep(dispId) == false {
                return true
            }
        }
        return false
    }

    private func syncWindowBindingsOnce() async {
        lock.lock()
        if stopped {
            lock.unlock()
            return
        }
        let isAtlas = !tiles.isEmpty
        if isAtlas {
            let entries: [(AtlasTile, SCStream, WindowCaptureBinding)] = zip(tiles, sources).compactMap { tile, stream in
                guard let binding = tileBindings[tile.windowID] else { return nil }
                return (tile, stream, binding)
            }
            lock.unlock()
            guard !entries.isEmpty else { return }

            var needsShareable = [(AtlasTile, SCStream, WindowCaptureBinding)]()
            for (tile, stream, binding) in entries {
                guard let geom = currentWindowGeometry(tile.windowID) else { continue }
                if binding.mode == ZtermDisplayIncludingWindow,
                   geom.isOnScreen,
                   binding.displayFrame.insetBy(dx: -1.0, dy: -1.0).contains(geom.frame) {
                    if frameChangedSignificantly(binding.windowFrame, geom.frame),
                       let moved = binding.updatedForMovedFrame(geom.frame) {
                        lock.lock()
                        let stillValid = !stopped && tileBindings[tile.windowID] != nil
                        if stillValid {
                            tileBindings[tile.windowID] = moved
                        }
                        let cfg = tileConfig(tile, binding: moved)
                        lock.unlock()
                        if stillValid {
                            try? await stream.updateConfiguration(cfg)
                        }
                    }
                } else if binding.mode == ZtermDisplayIncludingWindow {
                    needsShareable.append((tile, stream, binding))
                } else if geom.isOnScreen && onlineDisplayContaining(geom.frame) {
                    needsShareable.append((tile, stream, binding))
                }
            }
            guard !needsShareable.isEmpty,
                  let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false) else {
                return
            }
            for (tile, stream, prevBinding) in needsShareable {
                guard let win = content.windows.first(where: {
                    $0.windowID == tile.windowID && $0.owningApplication?.processID == tile.pid
                }) else { continue }
                let next = resolveWindowCaptureBinding(window: win, displays: content.displays)
                if next.mode == prevBinding.mode && !frameChangedSignificantly(next.sourceRect, prevBinding.sourceRect) {
                    continue
                }
                lock.lock()
                let valid = !stopped && sources.contains(where: { $0 === stream })
                if valid {
                    tileBindings[tile.windowID] = next
                }
                let cfg = tileConfig(tile, binding: next)
                lock.unlock()
                if valid {
                    if next.mode != prevBinding.mode || next.displayId != prevBinding.displayId {
                        try? await stream.updateContentFilter(next.filter)
                    }
                    try? await stream.updateConfiguration(cfg)
                }
            }
            return
        }

        guard let scStream = stream,
              let binding = singleWindowBinding,
              targetPid > 0, targetWindowId > 0, targetDisplayId == 0,
              cropW <= 0 || cropH <= 0 else {
            lock.unlock()
            return
        }
        let pid = targetPid
        let wid = targetWindowId
        let epoch = switchEpoch
        lock.unlock()

        guard let geom = currentWindowGeometry(wid) else { return }
        if binding.mode == ZtermDisplayIncludingWindow,
           geom.isOnScreen,
           binding.displayFrame.insetBy(dx: -1.0, dy: -1.0).contains(geom.frame) {
            guard frameChangedSignificantly(binding.windowFrame, geom.frame),
                  let moved = binding.updatedForMovedFrame(geom.frame) else { return }
            lock.lock()
            let valid = !stopped && stream === scStream && switchEpoch == epoch
            if valid {
                singleWindowBinding = moved
                enqueueConfigurationLocked()
            }
            lock.unlock()
            return
        }
        let needsTransition = (binding.mode == ZtermDisplayIncludingWindow)
            || (geom.isOnScreen && onlineDisplayContaining(geom.frame))
        guard needsTransition,
              let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false),
              let win = content.windows.first(where: {
                  $0.windowID == wid && $0.owningApplication?.processID == pid
              }) else { return }
        let next = resolveWindowCaptureBinding(window: win, displays: content.displays)
        if next.mode == binding.mode && !frameChangedSignificantly(next.sourceRect, binding.sourceRect) {
            return
        }
        lock.lock()
        let preValid = !stopped && stream === scStream && switchEpoch == epoch
        lock.unlock()
        guard preValid else { return }
        if next.mode != binding.mode || next.displayId != binding.displayId {
            do {
                try await scStream.updateContentFilter(next.filter)
            } catch {
                return
            }
        }
        lock.lock()
        let postValid = !stopped && stream === scStream && switchEpoch == epoch
        if postValid {
            if next.mode != binding.mode || next.displayId != binding.displayId {
                activeFilter = next.filter
            }
            singleWindowBinding = next
            enqueueConfigurationLocked()
        }
        lock.unlock()
    }

    func switchDisplay(targetDisplayId nextDisplayId: UInt32, width nextW: UInt32, height nextH: UInt32) {
        let clampedW = max(320, nextW & ~1)
        let clampedH = max(240, nextH & ~1)
        lock.lock()
        guard !stopped, let scStream = stream else {
            self.targetDisplayId = nextDisplayId
            self.targetPid = 0
            self.targetWindowId = 0
            self.width = clampedW
            self.height = clampedH
            self.cropX = 0
            self.cropY = 0
            self.cropW = 0
            self.cropH = 0
            lock.unlock()
            return
        }
        self.targetDisplayId = nextDisplayId
        self.targetPid = 0
        self.targetWindowId = 0
        self.width = clampedW
        self.height = clampedH
        self.cropX = 0
        self.cropY = 0
        self.cropW = 0
        self.cropH = 0
        self.switchEpoch &+= 1
        let myEpoch = self.switchEpoch
        self.forceNextKeyframe = true
        sampleQueue.async { [weak self] in self?.lastSingleFrame = nil }
        lock.unlock()

        Task {
            do {
                var matchedDisplay: SCDisplay? = nil
                var matchedWindows: [SCWindow] = []
                for _ in 0..<8 {
                    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                    if let disp = content.displays.first(where: { $0.displayID == nextDisplayId }) {
                        matchedDisplay = disp
                        matchedWindows = content.windows
                        break
                    }
                    try? await Task.sleep(nanoseconds: 100_000_000)
                }
                self.lock.lock()
                let superseded = self.stopped || self.stream !== scStream || self.switchEpoch != myEpoch
                self.lock.unlock()
                if superseded { return }
                guard let disp = matchedDisplay else {
                    reportError("switchDisplay: display \(nextDisplayId) unavailable")
                    return
                }
                let newFilter = SCContentFilter(display: disp, excludingWindows: ztermPrivacyExcludedWindows(matchedWindows))
                try await scStream.updateContentFilter(newFilter)
                self.lock.lock()
                let stillCurrent = !self.stopped && self.stream === scStream && self.switchEpoch == myEpoch
                if stillCurrent {
                    self.activeFilter = newFilter
                    self.singleWindowBinding = nil
                    self.forceNextKeyframe = true
                    self.enqueueConfigurationLocked()
                }
                self.lock.unlock()
                fputs("[zterm-capture-vt] SCStream hot-switched display to did=\(nextDisplayId) \(clampedW)x\(clampedH) epoch=\(myEpoch)\n", stderr)
            } catch {
                reportError("ScreenCaptureKit switchDisplay failed: \(error.localizedDescription)")
            }
        }
    }

    func switchTarget(targetPid nextPid: Int32, targetWindowId nextWindowId: UInt32) {
        lock.lock()
        guard !stopped, let scStream = stream else {
            self.targetPid = nextPid
            self.targetWindowId = nextWindowId
            lock.unlock()
            return
        }
        self.targetPid = nextPid
        self.targetWindowId = nextWindowId
        self.switchEpoch &+= 1
        let myEpoch = self.switchEpoch
        self.forceNextKeyframe = true
        sampleQueue.async { [weak self] in self?.lastSingleFrame = nil }
        if self.targetDisplayId > 0 && nextPid > 0 {
            lock.unlock()
            return
        }
        let lockedW = self.width
        let lockedH = self.height
        lock.unlock()

        Task {
            do {
                var content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                var attempt = 0
                while content.displays.isEmpty && (nextPid <= 0 || nextWindowId == 0) && attempt < 8 {
                    _ = zterm_power_wake_display_user_activity()
                    try? await Task.sleep(nanoseconds: 250_000_000)
                    content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                    attempt += 1
                }
                self.lock.lock()
                let superseded = self.stopped || self.stream !== scStream || self.switchEpoch != myEpoch
                self.lock.unlock()
                if superseded { return }

                let newFilter: SCContentFilter
                let newBinding: WindowCaptureBinding?
                if nextPid > 0, nextWindowId > 0,
                   let win = content.windows.first(where: { $0.windowID == nextWindowId })
                    ?? content.windows.first(where: { $0.owningApplication?.processID == nextPid && $0.frame.width >= 100 && $0.frame.height >= 100 }) {
                    let binding = resolveWindowCaptureBinding(window: win, displays: content.displays)
                    newFilter = binding.filter
                    newBinding = binding
                } else if let display = content.displays.first {
                    newFilter = SCContentFilter(display: display, excludingWindows: ztermPrivacyExcludedWindows(content.windows))
                    newBinding = nil
                } else {
                    reportError("switchTarget: no matching window or display for pid=\(nextPid) win=\(nextWindowId)")
                    return
                }
                try await scStream.updateContentFilter(newFilter)
                self.lock.lock()
                let stillCurrent = !self.stopped && self.stream === scStream && self.switchEpoch == myEpoch
                if stillCurrent {
                    self.activeFilter = newFilter
                    self.singleWindowBinding = newBinding
                    self.forceNextKeyframe = true
                    self.enqueueConfigurationLocked()
                }
                self.lock.unlock()
                if stillCurrent && newBinding != nil {
                    self.startGeometrySyncIfNeeded()
                }
                fputs("[zterm-capture-vt] SCStream hot-switched filter to pid=\(nextPid) win=\(nextWindowId) epoch=\(myEpoch) on locked canvas \(lockedW)x\(lockedH)\n", stderr)
            } catch {
                reportError("ScreenCaptureKit switchTarget failed: \(error.localizedDescription)")
            }
        }
    }

    func refreshDisplayFilterForPrivacy() {
        lock.lock()
        guard !stopped, let scStream = stream, tiles.isEmpty, singleWindowBinding == nil else {
            lock.unlock()
            return
        }
        let dispId = self.targetDisplayId
        let myEpoch = self.switchEpoch
        lock.unlock()
        Task {
            guard let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false) else {
                return
            }
            guard let display = (dispId != 0
                ? content.displays.first(where: { $0.displayID == dispId })
                : content.displays.first)
            else { return }
            self.lock.lock()
            let valid = !self.stopped && self.stream === scStream && self.switchEpoch == myEpoch && self.singleWindowBinding == nil
            self.lock.unlock()
            guard valid else { return }
            let excluded = ztermPrivacyExcludedWindows(content.windows)
            let newFilter = SCContentFilter(display: display, excludingWindows: excluded)
            do {
                try await scStream.updateContentFilter(newFilter)
                self.lock.lock()
                if !self.stopped && self.stream === scStream && self.switchEpoch == myEpoch {
                    self.activeFilter = newFilter
                }
                self.lock.unlock()
            } catch {}
        }
    }

    func requestKeyframe() {
        lock.lock()
        forceNextKeyframe = true
        lock.unlock()
        if !tiles.isEmpty {
            sampleQueue.async { [weak self] in self?.scheduleAtlas() }
        } else {
            sampleQueue.async { [weak self] in self?.reencodeLastSingleFrameIfNeeded() }
        }
    }

    func requestRecoveryKeyframe(bitrateBps recoveryBitrateBps: UInt32) {
        lock.lock()
        pendingCompactRecoveryBps = max(400_000, min(recoveryBitrateBps, self.bitrateBps))
        forceNextKeyframe = true
        lock.unlock()
        if !tiles.isEmpty {
            sampleQueue.async { [weak self] in self?.scheduleAtlas() }
        } else {
            sampleQueue.async { [weak self] in self?.reencodeLastSingleFrameIfNeeded() }
        }
    }

    private func reencodeLastSingleFrameIfNeeded() {
        autoreleasepool {
            lock.lock()
            let ready = !stopped && tiles.isEmpty && forceNextKeyframe
            lock.unlock()
            guard ready, let cachedFrame = lastSingleFrame else { return }
            encode(cachedFrame, pts: CMClockGetTime(CMClockGetHostTimeClock()), dur: .invalid)
        }
    }

    func stop() {
        errorCallbackLock.lock()
        errorCallbacksEnabled = false
        errorCallbackLock.unlock()
        lock.lock()
        stopped = true
        lastSingleStreamConfigKey = nil
        let atlasSources = sources
        sources.removeAll()
        tileBindings.removeAll()
        singleWindowBinding = nil
        geometrySyncTask?.cancel()
        geometrySyncTask = nil
        atlasConfigDirty = false
        atlasConfigLoopRunning = false
        configurationUpdate?.cancel()
        let scStream = stream
        stream = nil
        let vt = session
        session = nil
        let dispAssert = displaySleepAssertionId
        displaySleepAssertionId = 0
        lock.unlock()

        if dispAssert != 0 {
            zterm_power_release_assertion(dispAssert)
        }
        PrivacyCurtainController.shared.unregisterSession(self)
        let closing = atlasSources + [scStream].compactMap { $0 }
        if !closing.isEmpty {
            let sem = DispatchSemaphore(value: 0)
            Task {
                await withTaskGroup(of: Void.self) { group in
                    for source in closing {
                        group.addTask { try? await source.stopCapture() }
                    }
                }
                sem.signal()
            }
            _ = sem.wait(timeout: .now() + .seconds(4))
        }
        let clearDone = DispatchSemaphore(value: 0)
        if !tiles.isEmpty {
            sampleQueue.async {
                self.frames.removeAll()
                self.frameSeq.removeAll()
                self.previews.removeAll()
                self.lastAtlasRenderTime = 0
                self.allowPartialAtlas = false
                self.metalAtlasCompositor?.releaseResources()
                self.metalAtlasCompositor = nil
                self.atlasUsesNv12 = false
                self.compositor.clearCaches()
                clearDone.signal()
            }
        } else {
            sampleQueue.async {
                self.lastSingleFrame = nil
                clearDone.signal()
            }
        }
        _ = clearDone.wait(timeout: .now() + .milliseconds(500))
        if !tiles.isEmpty { finishAtlasStartup() }
        lock.lock()
        let oldPool = pool
        pool = nil
        lock.unlock()
        if let oldPool {
            CVPixelBufferPoolFlush(oldPool, .excessBuffers)
        }
        if let vt = vt {
            VTCompressionSessionCompleteFrames(vt, untilPresentationTimeStamp: .invalid)
            VTCompressionSessionInvalidate(vt)
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        autoreleasepool {
            guard type == .screen else { return }
            guard CMSampleBufferDataIsReady(sampleBuffer),
                  let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }
            if !tiles.isEmpty {
                lock.lock()
                let index = stopped ? nil : sources.firstIndex { $0 === stream }
                lock.unlock()
                guard let i = index else { return }
                previews.removeValue(forKey: i)
                frameSeq[i] = (frameSeq[i] ?? 0) &+ 1
                frames[i] = pixelBuffer
                scheduleAtlas()
                return
            }
            lastSingleFrame = pixelBuffer
            let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
            let ptsSec = CMTimeGetSeconds(pts)
            lock.lock()
            let targetFps = self.fps
            let ceilingFps = self.captureCeilingFps
            let forceKf = self.forceNextKeyframe
            lock.unlock()
            if !forceKf && targetFps < ceilingFps {
                let minInterval = 1.0 / Double(max(1, targetFps))
                if lastEncodedPtsSec >= 0.0
                    && ptsSec >= lastEncodedPtsSec
                    && (ptsSec - lastEncodedPtsSec) < minInterval * 0.92
                {
                    return
                }
            }
            if ptsSec.isFinite {
                lastEncodedPtsSec = ptsSec
            }
            encode(pixelBuffer, pts: pts, dur: CMSampleBufferGetDuration(sampleBuffer))
        }
    }

    private func encode(_ pixelBuffer: CVPixelBuffer, pts: CMTime, dur: CMTime) {
        lock.lock()
        if stopped {
            lock.unlock()
            return
        }
        let w = UInt32(CVPixelBufferGetWidth(pixelBuffer)) & ~1
        let h = UInt32(CVPixelBufferGetHeight(pixelBuffer)) & ~1
        guard w >= 2, h >= 2, let vt = ensureCompressionSession(width: w, height: h) else {
            lock.unlock()
            if !tiles.isEmpty { finishAtlasStartup() }
            return
        }
        let shouldForce = forceNextKeyframe
        forceNextKeyframe = false
        let compactBps = shouldForce ? pendingCompactRecoveryBps : nil
        if shouldForce {
            pendingCompactRecoveryBps = nil
        }
        let shouldRestoreRate = !shouldForce && restoreNormalRateAfterIdr
        if shouldRestoreRate {
            restoreNormalRateAfterIdr = false
        }
        let curBitrate = self.bitrateBps
        let curFps = self.fps
        let curGop = self.keyframeIntervalSec
        if compactBps != nil {
            restoreNormalRateAfterIdr = true
        }
        lock.unlock()

        if let compactBps {
            var compactAvgBps: UInt32 = 0
            var compactWindowBytes: UInt32 = 0
            var compactWindowMs: UInt32 = 0
            var compactMaxQp: UInt32 = 51
            zterm_vt_compact_idr_plan(compactBps, &compactAvgBps, &compactWindowBytes, &compactWindowMs, &compactMaxQp)
            VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: compactAvgBps))
            let compactWindowSec = Double(max(1, compactWindowMs)) / 1000.0
            VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_DataRateLimits, value: [NSNumber(value: compactWindowBytes), NSNumber(value: compactWindowSec)] as CFArray)
            if #available(macOS 12.0, *) {
                VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_MaxAllowedFrameQP, value: NSNumber(value: Int(min(51, compactMaxQp))))
            }
        } else if shouldRestoreRate {
            applyDynamicRateProperties(vt, bitrateBps: curBitrate, fps: curFps, keyframeIntervalSec: curGop, forceApply: true)
        }

        var frameProps: [CFString: Any]? = nil
        if shouldForce {
            frameProps = [kVTEncodeFrameOptionKey_ForceKeyFrame: true]
        }
        let result = VTCompressionSessionEncodeFrame(
            vt,
            imageBuffer: pixelBuffer,
            presentationTimeStamp: pts,
            duration: dur,
            frameProperties: frameProps as CFDictionary?,
            sourceFrameRefcon: nil,
            infoFlagsOut: nil
        )
        if result != noErr {
            reportError("VTCompressionSessionEncodeFrame failed: \(result)")
            if !tiles.isEmpty { finishAtlasStartup() }
        }
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        lock.lock()
        guard !stopped, self.stream === stream || sources.contains(where: { $0 === stream }) else {
            lock.unlock()
            return
        }
        stopped = true
        lastSingleStreamConfigKey = nil
        lock.unlock()
        reportError("SCStream stopped: \(error.localizedDescription)", sourceStopped: true)
        if !tiles.isEmpty {
            sampleQueue.async { [weak self] in
                self?.frames.removeAll()
                self?.frameSeq.removeAll()
                self?.previews.removeAll()
                self?.lastAtlasRenderTime = 0
                self?.allowPartialAtlas = false
                self?.metalAtlasCompositor?.releaseResources()
                self?.metalAtlasCompositor = nil
                self?.atlasUsesNv12 = false
            }
            finishAtlasStartup()
        } else {
            sampleQueue.async { [weak self] in
                self?.lastSingleFrame = nil
            }
        }
    }
}

private func displayScaleFactor(displayId: CGDirectDisplayID) -> Double {
    if let mode = CGDisplayCopyDisplayMode(displayId), mode.width > 0 {
        let ratio = Double(mode.pixelWidth) / Double(mode.width)
        if ratio >= 1.0 && ratio <= 4.0 {
            return ratio
        }
    }
    return 2.0
}

private func isSampleBufferKeyframe(_ sampleBuffer: CMSampleBuffer) -> Bool {
    guard let attachments = CMSampleBufferGetSampleAttachmentsArray(sampleBuffer, createIfNecessary: false) as? [[CFString: Any]],
          let first = attachments.first else {
        return true
    }
    let notSync = (first[kCMSampleAttachmentKey_NotSync] as? Bool) ?? false
    return !notSync
}

private let vtOutputCallback: VTCompressionOutputCallback = { refcon, _, status, _, sampleBuffer in
    guard let refcon = refcon else { return }
    let ctx = Unmanaged<CaptureVtContext>.fromOpaque(refcon).takeUnretainedValue()
    if status != noErr {
        ctx.reportError("VTCompressionOutput failed: \(status)")
        // The callback can run synchronously from VideoToolbox. Never
        // acquire the configuration lock on its callback thread.
        if !ctx.tiles.isEmpty { ctx.sampleQueue.async { [weak ctx] in ctx?.finishAtlasStartup() } }
        return
    }
    guard let sampleBuffer = sampleBuffer else { return }
    guard let dataBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }

    let isKeyframe = isSampleBufferKeyframe(sampleBuffer)
    var totalLen = 0
    var dataPtr: UnsafeMutablePointer<CChar>?
    guard CMBlockBufferGetDataPointer(dataBuffer, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &totalLen, dataPointerOut: &dataPtr) == kCMBlockBufferNoErr,
          let rawPtr = dataPtr else { return }

    // Pass 1 (zero heap allocation): compute exact Annex-B byte length.
    var paramSetCount = 0
    var totalAnnexBBytes = 0
    let fmt = isKeyframe ? CMSampleBufferGetFormatDescription(sampleBuffer) : nil
    if let fmt = fmt {
        if ctx.useHevc {
            CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(fmt, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil, parameterSetCountOut: &paramSetCount, nalUnitHeaderLengthOut: nil)
            for idx in 0..<paramSetCount {
                var size = 0
                if CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(fmt, parameterSetIndex: idx, parameterSetPointerOut: nil, parameterSetSizeOut: &size, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr,
                   size > 0 {
                    totalAnnexBBytes += annexBStartCode.count + size
                }
            }
        } else {
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmt, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil, parameterSetCountOut: &paramSetCount, nalUnitHeaderLengthOut: nil)
            for idx in 0..<paramSetCount {
                var size = 0
                if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmt, parameterSetIndex: idx, parameterSetPointerOut: nil, parameterSetSizeOut: &size, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr,
                   size > 0 {
                    totalAnnexBBytes += annexBStartCode.count + size
                }
            }
        }
    }

    var scanOffset = 0
    while scanOffset + 4 <= totalLen {
        var naluLen: UInt32 = 0
        memcpy(&naluLen, rawPtr.advanced(by: scanOffset), 4)
        naluLen = CFSwapInt32BigToHost(naluLen)
        scanOffset += 4
        if Int(naluLen) <= 0 || scanOffset + Int(naluLen) > totalLen {
            break
        }
        totalAnnexBBytes += annexBStartCode.count + Int(naluLen)
        scanOffset += Int(naluLen)
    }

    guard totalAnnexBBytes > 0 else { return }

    // Allocate Rust-owned BytesMut once and write Annex-B directly into it (zero extra Swift Data or Rust copy).
    var writePtr: UnsafeMutablePointer<UInt8>? = nil
    guard let bufHandle = zterm_vt_frame_buf_alloc(totalAnnexBBytes, &writePtr),
          let dst = writePtr else {
        return
    }

    var writeOffset = 0
    @inline(__always) func appendBytes(_ src: UnsafeRawPointer, _ count: Int) {
        if count > 0 && writeOffset + count <= totalAnnexBBytes {
            memcpy(dst.advanced(by: writeOffset), src, count)
            writeOffset += count
        }
    }
    @inline(__always) func appendStartCode() {
        if writeOffset + 4 <= totalAnnexBBytes {
            dst[writeOffset] = 0
            dst[writeOffset + 1] = 0
            dst[writeOffset + 2] = 0
            dst[writeOffset + 3] = 1
            writeOffset += 4
        }
    }

    if let fmt = fmt {
        if ctx.useHevc {
            for idx in 0..<paramSetCount {
                var ptr: UnsafePointer<UInt8>?
                var size = 0
                if CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(fmt, parameterSetIndex: idx, parameterSetPointerOut: &ptr, parameterSetSizeOut: &size, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr,
                   let ptr = ptr, size > 0 {
                    appendStartCode()
                    appendBytes(ptr, size)
                }
            }
        } else {
            for idx in 0..<paramSetCount {
                var ptr: UnsafePointer<UInt8>?
                var size = 0
                if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmt, parameterSetIndex: idx, parameterSetPointerOut: &ptr, parameterSetSizeOut: &size, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr,
                   let ptr = ptr, size > 0 {
                    appendStartCode()
                    appendBytes(ptr, size)
                }
            }
        }
    }

    var offset = 0
    while offset + 4 <= totalLen {
        var naluLen: UInt32 = 0
        memcpy(&naluLen, rawPtr.advanced(by: offset), 4)
        naluLen = CFSwapInt32BigToHost(naluLen)
        offset += 4
        if Int(naluLen) <= 0 || offset + Int(naluLen) > totalLen {
            break
        }
        appendStartCode()
        appendBytes(rawPtr.advanced(by: offset), Int(naluLen))
        offset += Int(naluLen)
    }

    guard writeOffset > 0 else {
        zterm_vt_frame_buf_abort(bufHandle)
        return
    }

    let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
    let ptsUs = Int64(CMTimeGetSeconds(pts) * 1_000_000.0)
    let w = ctx.width
    let h = ctx.height

    zterm_vt_frame_buf_commit(ctx.ctx, bufHandle, writeOffset, ptsUs, isKeyframe, w, h)
    if !ctx.tiles.isEmpty && isKeyframe { ctx.finishAtlasStartup() }
}

@_cdecl("zterm_vt_start")
public func zterm_vt_start(
    ctx: UnsafeMutableRawPointer?,
    onNalu: ZtermVtNaluCallback,
    onError: ZtermVtErrorCallback?,
    useHevc: Bool,
    width: UInt32,
    height: UInt32,
    fps: UInt32,
    bitrateBps: UInt32,
    keyframeIntervalSec: UInt32,
    targetPid: Int32,
    targetWindowId: UInt32,
    targetDisplayId: UInt32,
    cropX: Double,
    cropY: Double,
    cropW: Double,
    cropH: Double,
    showsCursor: Bool,
    atlas: UnsafePointer<UInt32>?,
    tileCount: UInt32,
    isLanDirect: Bool
) -> UnsafeMutableRawPointer? {
    return autoreleasepool {
        let context = CaptureVtContext(
            ctx: ctx,
            onNalu: onNalu,
            onError: onError,
            useHevc: useHevc,
            width: width,
            height: height,
            fps: fps,
            bitrateBps: bitrateBps,
            keyframeIntervalSec: keyframeIntervalSec,
            targetPid: targetPid,
            targetWindowId: targetWindowId
        )
        context.targetDisplayId = targetDisplayId
        context.cropX = cropX
        context.cropY = cropY
        context.cropW = cropW
        context.cropH = cropH
        context.showsCursor = showsCursor
        context.isLanDirect = isLanDirect
        if tileCount > 0 {
            guard let atlas = atlas, (2...8).contains(tileCount), width.isMultiple(of: 2),
                  height.isMultiple(of: 2), width <= Int32.max, height <= Int32.max else { return nil }
            for i in 0..<Int(tileCount) {
                let row = atlas.advanced(by: i * 6)
                let rect = CGRect(x: Int(row[2]), y: Int(height) - Int(row[3]) - Int(row[5]),
                                  width: Int(row[4]), height: Int(row[5]))
                guard !rect.isEmpty, CGRect(x: 0, y: 0, width: Int(width), height: Int(height)).contains(rect)
                    else { return nil }
                context.tiles.append(AtlasTile(pid: Int32(bitPattern: row[0]), windowID: row[1], rect: rect))
            }
        }
        let ptr = Unmanaged.passRetained(context).toOpaque()
        context.startup.enter()
        Task {
            defer { context.startup.leave() }
            await context.start()
        }
        return ptr
    }
}

@_cdecl("zterm_vt_set_atlas_focus")
public func zterm_vt_set_atlas_focus(_ handle: UnsafeMutableRawPointer?, _ window: UInt32,
                                    _ rows: UnsafePointer<UInt32>?, _ count: UInt32) -> Bool {
    guard let handle = handle, let rows = rows else { return false }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    guard Int(count) == context.tiles.count else { return false }
    var quality = [UInt32: AtlasQuality]()
    for (i, tile) in context.tiles.enumerated() {
        quality[tile.windowID] = AtlasQuality(maximumFPS: rows[2 * i], divisor: rows[2 * i + 1])
    }
    return context.setAtlasFocus(window, quality: quality)
}

@_cdecl("zterm_vt_update_atlas_tiles")
public func zterm_vt_update_atlas_tiles(_ handle: UnsafeMutableRawPointer?,
                                        _ atlas: UnsafePointer<UInt32>?,
                                        _ tileCount: UInt32) -> Bool {
    guard let handle = handle, let atlas = atlas else { return false }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    guard Int(tileCount) == context.tiles.count, (2...9).contains(tileCount) else { return false }
    let canvasW = Int(context.width)
    let canvasH = Int(context.height)
    var updated = [AtlasTile]()
    updated.reserveCapacity(Int(tileCount))
    for i in 0..<Int(tileCount) {
        let row = atlas.advanced(by: i * 6)
        let rect = CGRect(x: Int(row[2]), y: canvasH - Int(row[3]) - Int(row[5]),
                          width: Int(row[4]), height: Int(row[5]))
        guard !rect.isEmpty, CGRect(x: 0, y: 0, width: canvasW, height: canvasH).contains(rect) else {
            return false
        }
        updated.append(AtlasTile(pid: Int32(bitPattern: row[0]), windowID: row[1], rect: rect))
    }
    return context.updateAtlasTiles(updated)
}

@_cdecl("zterm_vt_wait_for_startup")
public func zterm_vt_wait_for_startup(_ handle: UnsafeMutableRawPointer, _ timeoutMilliseconds: UInt32) -> Bool {
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    return context.startup.wait(timeout: .now() + .milliseconds(Int(timeoutMilliseconds))) == .success
}

@_cdecl("zterm_vt_update")
public func zterm_vt_update(
    handle: UnsafeMutableRawPointer?,
    bitrateBps: UInt32,
    fps: UInt32,
    keyframeIntervalSec: UInt32,
    showsCursor: Bool
) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.update(bitrateBps: bitrateBps, fps: fps, keyframeIntervalSec: keyframeIntervalSec, showsCursor: showsCursor)
}

@_cdecl("zterm_vt_update_sampling_scale")
public func zterm_vt_update_sampling_scale(
    handle: UnsafeMutableRawPointer?,
    scalePct: UInt32
) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.updateSamplingScale(scalePct: scalePct)
}

@_cdecl("zterm_vt_set_game_mode")
public func zterm_vt_set_game_mode(
    handle: UnsafeMutableRawPointer?,
    gameMode: Bool
) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.setGameMode(gameMode)
}

@_cdecl("zterm_vt_set_lan_direct")
public func zterm_vt_set_lan_direct(
    handle: UnsafeMutableRawPointer?,
    isLanDirect: Bool
) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.setLanDirect(isLanDirect)
}

@_cdecl("zterm_vt_force_keyframe")
public func zterm_vt_force_keyframe(handle: UnsafeMutableRawPointer?) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.requestKeyframe()
}

@_cdecl("zterm_vt_request_recovery_keyframe")
public func zterm_vt_request_recovery_keyframe(handle: UnsafeMutableRawPointer?, recoveryBitrateBps: UInt32) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.requestRecoveryKeyframe(bitrateBps: recoveryBitrateBps)
}

@_cdecl("zterm_vt_set_source_rect")
public func zterm_vt_set_source_rect(
    handle: UnsafeMutableRawPointer?,
    x: Double,
    y: Double,
    w: Double,
    h: Double,
    width: UInt32,
    height: UInt32
) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.setSourceRect(x: x, y: y, w: w, h: h, width: width, height: height)
}

@_cdecl("zterm_vt_refresh_capture")
public func zterm_vt_refresh_capture(handle: UnsafeMutableRawPointer?) {
    autoreleasepool {
        guard let handle = handle else { return }
        let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
        context.refreshCapture()
    }
}

@_cdecl("zterm_vt_switch_target")
public func zterm_vt_switch_target(
    handle: UnsafeMutableRawPointer?,
    targetPid: Int32,
    targetWindowId: UInt32
) {
    autoreleasepool {
        guard let handle = handle else { return }
        let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
        context.switchTarget(targetPid: targetPid, targetWindowId: targetWindowId)
    }
}

@_cdecl("zterm_vt_switch_display")
public func zterm_vt_switch_display(
    handle: UnsafeMutableRawPointer?,
    targetDisplayId: UInt32,
    width: UInt32,
    height: UInt32
) {
    autoreleasepool {
        guard let handle = handle else { return }
        let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
        context.switchDisplay(targetDisplayId: targetDisplayId, width: width, height: height)
    }
}

@_cdecl("zterm_vt_stop")
public func zterm_vt_stop(handle: UnsafeMutableRawPointer?) {
    autoreleasepool {
        guard let handle = handle else { return }
        let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeRetainedValue()
        context.stop()
    }
}

private func ztermCatalogRectDict(_ rect: CGRect) -> [String: Any] {
    return [
        "x": Int(rect.origin.x.rounded()),
        "y": Int(rect.origin.y.rounded()),
        "width": Int(rect.size.width.rounded()),
        "height": Int(rect.size.height.rounded()),
    ]
}

private func ztermCatalogOnlineDisplays() -> [CGDirectDisplayID] {
    var count: UInt32 = 0
    // A sleeping display is still a selectable source. ScreenCaptureKit owns
    // whether the exact device can be opened at start time.
    guard CGGetOnlineDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
    var displays = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetOnlineDisplayList(count, &displays, &count) == .success else { return [] }
    let main = CGMainDisplayID()
    return displays.prefix(Int(count)).filter { CGDisplayMirrorsDisplay($0) == kCGNullDirectDisplay }
        .sorted { ($0 == main ? 0 : 1, $0) < ($1 == main ? 0 : 1, $1) }
}

@_cdecl("zterm_capture_display_bounds")
public func zterm_capture_display_bounds(_ displayId: UInt32, _ bounds: UnsafeMutablePointer<Double>) -> Bool {
    return autoreleasepool {
        guard ztermCatalogOnlineDisplays().contains(displayId) else { return false }
        let rect = CGDisplayBounds(displayId)
        guard !rect.isEmpty, !rect.isNull else { return false }
        bounds[0] = rect.minX
        bounds[1] = rect.minY
        bounds[2] = rect.width
        bounds[3] = rect.height
        return true
    }
}

private func ztermCatalogBestDisplay(for frame: CGRect, displays: [CGDirectDisplayID]) -> (id: CGDirectDisplayID, bounds: CGRect)? {
    var best: (id: CGDirectDisplayID, bounds: CGRect, area: Double)? = nil
    for displayId in displays {
        let bounds = CGDisplayBounds(displayId)
        let inter = frame.intersection(bounds)
        if inter.isNull || inter.isEmpty { continue }
        let area = Double(max(0, inter.width)) * Double(max(0, inter.height))
        if area <= 0 { continue }
        if best == nil || area > best!.area {
            best = (displayId, bounds, area)
        }
    }
    return best.map { ($0.id, $0.bounds) }
}

@_cdecl("zterm_list_window_targets_json")
public func zterm_list_window_targets_json() -> UnsafeMutablePointer<CChar>? {
    return autoreleasepool {
        // Stream-owned displays are resolved by their owner, never advertised
        // as a second physical desktop while the stream is alive.
        let displays = ztermCatalogOnlineDisplays().filter {
            !(CGDisplayVendorNumber($0) == 0x5A54 && CGDisplayModelNumber($0) == 1)
        }
        // Use `.optionAll` instead of `.optionOnScreenOnly` so minimized apps (including
        // unrelated apps minimized by desktop stage noise reduction) remain enumerable
        // on phones and can be selected and un-minimized on demand.
        let windowInfoList = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        var displayEntries: [[String: Any]] = []
        var onScreenAppEntries: [[String: Any]] = []
        var offScreenAppEntries: [[String: Any]] = []
        var seenWindowIds = Set<String>()
        // Window bounds and pointer coordinates remain in desktop points. Only
        // the capture geometry uses the display's actual backing pixel ratio.
        var pixelScales = [CGDirectDisplayID: CGSize]()

        for (index, displayId) in displays.enumerated() {
            let bounds = CGDisplayBounds(displayId)
            if let mode = CGDisplayCopyDisplayMode(displayId), mode.width > 0, mode.height > 0,
               mode.pixelWidth > 0, mode.pixelHeight > 0 {
                pixelScales[displayId] = CGSize(
                    width: CGFloat(mode.pixelWidth) / CGFloat(mode.width),
                    height: CGFloat(mode.pixelHeight) / CGFloat(mode.height))
            }
            let label = displayId == CGMainDisplayID() ? "主显示器" : "显示器 \(index + 1)"
            displayEntries.append([
                "windowId": "display:\(displayId)",
                "ownerName": "桌面全屏",
                "appBundleId": "com.zterm.desktop",
                "pid": 0,
                "title": "\(label) (\(Int(bounds.width.rounded()))×\(Int(bounds.height.rounded())))",
                "frame": ztermCatalogRectDict(bounds),
                "displayId": String(displayId),
                "displayBoundsTopLeftPx": ztermCatalogRectDict(bounds),
            ])
        }

        for info in windowInfoList {
            guard let layerVal = (info[kCGWindowLayer as String] as? NSNumber)?.intValue, layerVal == 0 else { continue }
            let alpha = (info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1.0
            if alpha <= 0 { continue }
            guard
                let pidNumber = info[kCGWindowOwnerPID as String] as? NSNumber,
                let bounds = info[kCGWindowBounds as String] as? [String: Any],
                let x = (bounds["X"] as? NSNumber)?.doubleValue,
                let y = (bounds["Y"] as? NSNumber)?.doubleValue,
                let width = (bounds["Width"] as? NSNumber)?.doubleValue,
                let height = (bounds["Height"] as? NSNumber)?.doubleValue
            else { continue }
            if width < 200 || height < 160 { continue }
            let pid = pidNumber.intValue
            if pid == Int(getpid()) { continue }
            let rawWinNum = (info[kCGWindowNumber as String] as? NSNumber)?.uint32Value ?? 0
            if rawWinNum != 0 && PrivacyCurtainController.shared.isPrivacyWindow(rawWinNum) { continue }
            guard let runningApp = NSRunningApplication(processIdentifier: pid_t(pid)),
                  runningApp.activationPolicy == .regular
            else { continue }
            let ownerName = info[kCGWindowOwnerName as String] as? String ?? ""
            let rawTitle = info[kCGWindowName as String] as? String ?? ""
            let isOnScreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
            // Filter out hidden/off-screen unnamed backing/helper windows (e.g. ChatGPT's hidden
            // 500x500 SwiftUI helper window) that are NOT real visible or minimized user windows,
            // keeping target discovery 100% consistent with desktop stage sorting.
            if !isOnScreen && rawTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                continue
            }
            let appBundleId = runningApp.bundleIdentifier ?? ""
            let windowId = (info[kCGWindowNumber as String] as? NSNumber)?.stringValue ?? ""
            if windowId.isEmpty || !seenWindowIds.insert(windowId).inserted { continue }
            let title = rawTitle.isEmpty ? (ownerName.isEmpty ? appBundleId : ownerName) : rawTitle
            let frameRect = CGRect(x: x, y: y, width: width, height: height)
            var entry: [String: Any] = [
                "windowId": windowId,
                "ownerName": ownerName,
                "appBundleId": appBundleId,
                "pid": pid,
                "title": title,
                "frame": ztermCatalogRectDict(frameRect),
                "isOnScreen": isOnScreen,
            ]
            if let display = ztermCatalogBestDisplay(for: frameRect, displays: displays) {
                entry["displayId"] = String(display.id)
                entry["displayBoundsTopLeftPx"] = ztermCatalogRectDict(display.bounds)
                if let scale = pixelScales[display.id] {
                    entry["sourcePixelWidth"] = Int((frameRect.width * scale.width).rounded())
                    entry["sourcePixelHeight"] = Int((frameRect.height * scale.height).rounded())
                }
            }
            if isOnScreen {
                onScreenAppEntries.append(entry)
            } else {
                offScreenAppEntries.append(entry)
            }
        }
        let windows = displayEntries + onScreenAppEntries + offScreenAppEntries

        guard let data = try? JSONSerialization.data(withJSONObject: ["windows": windows], options: []),
              let str = String(data: data, encoding: .utf8)
        else {
            return strdup("{\"windows\":[]}")
        }
        return strdup(str)
    }
}

@_cdecl("zterm_free_cstring")
public func zterm_free_cstring(ptr: UnsafeMutablePointer<CChar>?) {
    if let ptr = ptr {
        free(ptr)
    }
}

private final class WeakCaptureSessionBox {
    weak var value: CaptureVtContext?
    init(_ value: CaptureVtContext) { self.value = value }
}

private final class PrivacyCurtainController {
    static let shared = PrivacyCurtainController()
    private let lock = NSLock()
    private var windows: [NSWindow] = []
    private var privacyWindowIDs = Set<UInt32>()
    private var sessions: [WeakCaptureSessionBox] = []

    func registerSession(_ session: CaptureVtContext) {
        lock.lock()
        sessions.removeAll { $0.value == nil || $0.value === session }
        sessions.append(WeakCaptureSessionBox(session))
        lock.unlock()
    }

    func unregisterSession(_ session: CaptureVtContext) {
        lock.lock()
        sessions.removeAll { $0.value == nil || $0.value === session }
        lock.unlock()
    }

    private func notifyActiveSessions() {
        lock.lock()
        sessions.removeAll { $0.value == nil }
        let active = sessions.compactMap { $0.value }
        lock.unlock()
        for session in active {
            session.refreshDisplayFilterForPrivacy()
        }
    }

    func isPrivacyWindow(_ windowId: UInt32) -> Bool {
        lock.lock()
        let hit = privacyWindowIDs.contains(windowId)
        lock.unlock()
        return hit
    }

    func excludedWindows(in allWindows: [SCWindow]) -> [SCWindow] {
        let myPid = getpid()
        lock.lock()
        let ids = privacyWindowIDs
        lock.unlock()
        return allWindows.filter { win in
            ids.contains(win.windowID) || win.owningApplication?.processID == myPid
        }
    }

    func setActive(_ active: Bool) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            if active {
                self.showCurtainsOnMain()
            } else {
                self.hideCurtainsOnMain()
            }
        }
    }

    private func showCurtainsOnMain() {
        hideCurtainsOnMain()
        var created: [NSWindow] = []
        var ids = Set<UInt32>()
        for screen in NSScreen.screens {
            let num = (screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
            if num != 0 && CGDisplayVendorNumber(num) == 0x5A54 && CGDisplayModelNumber(num) == 1 {
                continue
            }
            let win = NSWindow(
                contentRect: screen.frame,
                styleMask: [.borderless],
                backing: .buffered,
                defer: false
            )
            win.setFrame(screen.frame, display: true)
            win.backgroundColor = .black
            win.isOpaque = true
            win.hasShadow = false
            win.ignoresMouseEvents = true
            win.level = NSWindow.Level(rawValue: Int(CGShieldingWindowLevel()) - 1)
            win.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary, .ignoresCycle]
            win.sharingType = .none
            win.isReleasedWhenClosed = false
            let label = NSTextField(labelWithString: "ZTerm 隐私屏已开启")
            label.textColor = NSColor(white: 1.0, alpha: 0.14)
            label.font = NSFont.systemFont(ofSize: 18, weight: .medium)
            label.alignment = .center
            label.sizeToFit()
            let content = NSView(frame: NSRect(origin: .zero, size: screen.frame.size))
            label.frame = NSRect(
                x: (content.bounds.width - label.frame.width) / 2,
                y: (content.bounds.height - label.frame.height) / 2,
                width: label.frame.width,
                height: label.frame.height
            )
            label.autoresizingMask = [.minXMargin, .maxXMargin, .minYMargin, .maxYMargin]
            content.addSubview(label)
            win.contentView = content
            win.orderFrontRegardless()
            created.append(win)
            if win.windowNumber > 0 {
                ids.insert(UInt32(win.windowNumber))
            }
        }
        lock.lock()
        self.windows = created
        self.privacyWindowIDs = ids
        lock.unlock()
        notifyActiveSessions()
        fputs("[zterm-capture-vt] privacy curtain shown count=\(created.count) ids=\(ids)\n", stderr)
    }

    private func hideCurtainsOnMain() {
        lock.lock()
        let existing = self.windows
        self.windows = []
        self.privacyWindowIDs.removeAll()
        lock.unlock()
        for win in existing {
            win.orderOut(nil)
            win.close()
        }
        if !existing.isEmpty {
            notifyActiveSessions()
            fputs("[zterm-capture-vt] privacy curtain hidden count=\(existing.count)\n", stderr)
        }
    }
}

private func ztermPrivacyExcludedWindows(_ allWindows: [SCWindow]) -> [SCWindow] {
    return PrivacyCurtainController.shared.excludedWindows(in: allWindows)
}

private final class LocalAudioMuteController {
    static let shared = LocalAudioMuteController()
    private let lock = NSLock()
    private var isMutedByUs = false
    private var savedDeviceId: AudioObjectID = AudioObjectID(kAudioObjectUnknown)
    private var savedHadMuteProp = false
    private var savedMuteVal: UInt32 = 0
    private var savedHadVolumeProp = false
    private var savedVolume: Float32 = 1.0

    private func defaultOutputDevice() -> AudioObjectID {
        var dev = AudioObjectID(kAudioObjectUnknown)
        var size = UInt32(MemoryLayout<AudioObjectID>.size)
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        let err = AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &dev)
        return err == noErr ? dev : AudioObjectID(kAudioObjectUnknown)
    }

    private func setMute(_ device: AudioObjectID, _ element: AudioObjectPropertyElement, _ val: UInt32) -> Bool {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyMute,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: element
        )
        guard AudioObjectHasProperty(device, &addr) else { return false }
        var settable = DarwinBoolean(false)
        guard AudioObjectIsPropertySettable(device, &addr, &settable) == noErr, settable.boolValue else { return false }
        var v = val
        return AudioObjectSetPropertyData(device, &addr, 0, nil, UInt32(MemoryLayout<UInt32>.size), &v) == noErr
    }

    private func readMute(_ device: AudioObjectID) -> UInt32? {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyMute,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )
        guard AudioObjectHasProperty(device, &addr) else { return nil }
        var val: UInt32 = 0
        var size = UInt32(MemoryLayout<UInt32>.size)
        return AudioObjectGetPropertyData(device, &addr, 0, nil, &size, &val) == noErr ? val : nil
    }

    private func readVolume(_ device: AudioObjectID) -> Float32? {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwareServiceDeviceProperty_VirtualMainVolume,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )
        guard AudioObjectHasProperty(device, &addr) else { return nil }
        var val: Float32 = 0
        var size = UInt32(MemoryLayout<Float32>.size)
        return AudioObjectGetPropertyData(device, &addr, 0, nil, &size, &val) == noErr ? val : nil
    }

    private func setVolume(_ device: AudioObjectID, _ val: Float32) -> Bool {
        var addr = AudioObjectPropertyAddress(
            mSelector: kAudioHardwareServiceDeviceProperty_VirtualMainVolume,
            mScope: kAudioDevicePropertyScopeOutput,
            mElement: kAudioObjectPropertyElementMain
        )
        guard AudioObjectHasProperty(device, &addr) else { return false }
        var settable = DarwinBoolean(false)
        guard AudioObjectIsPropertySettable(device, &addr, &settable) == noErr, settable.boolValue else { return false }
        var v = val
        return AudioObjectSetPropertyData(device, &addr, 0, nil, UInt32(MemoryLayout<Float32>.size), &v) == noErr
    }

    func setMuted(_ muted: Bool) {
        lock.lock()
        defer { lock.unlock() }
        if muted {
            if isMutedByUs { return }
            let dev = defaultOutputDevice()
            guard dev != AudioObjectID(kAudioObjectUnknown) else { return }
            savedDeviceId = dev
            if let prevMute = readMute(dev) {
                savedHadMuteProp = true
                savedMuteVal = prevMute
            } else {
                savedHadMuteProp = false
                savedMuteVal = 0
            }
            if let prevVol = readVolume(dev) {
                savedHadVolumeProp = true
                savedVolume = prevVol
            } else {
                savedHadVolumeProp = false
                savedVolume = 1.0
            }
            let okMain = setMute(dev, kAudioObjectPropertyElementMain, 1)
            let okL = setMute(dev, 1, 1)
            let okR = setMute(dev, 2, 1)
            if !okMain && !okL && !okR && savedHadVolumeProp {
                _ = setVolume(dev, 0.0)
            }
            isMutedByUs = true
            fputs("[zterm-capture-vt] local audio muted dev=\(dev) okMain=\(okMain) okL=\(okL) okR=\(okR)\n", stderr)
        } else {
            let dev = savedDeviceId != AudioObjectID(kAudioObjectUnknown) ? savedDeviceId : defaultOutputDevice()
            guard dev != AudioObjectID(kAudioObjectUnknown) else {
                isMutedByUs = false
                return
            }
            if isMutedByUs {
                if savedHadMuteProp {
                    _ = setMute(dev, kAudioObjectPropertyElementMain, savedMuteVal)
                    _ = setMute(dev, 1, savedMuteVal)
                    _ = setMute(dev, 2, savedMuteVal)
                } else {
                    _ = setMute(dev, kAudioObjectPropertyElementMain, 0)
                }
                if savedHadVolumeProp {
                    _ = setVolume(dev, savedVolume)
                }
            } else {
                // Crash-recovery best effort: clear mute flag.
                _ = setMute(dev, kAudioObjectPropertyElementMain, 0)
                _ = setMute(dev, 1, 0)
                _ = setMute(dev, 2, 0)
            }
            isMutedByUs = false
            savedDeviceId = AudioObjectID(kAudioObjectUnknown)
            fputs("[zterm-capture-vt] local audio restored dev=\(dev)\n", stderr)
        }
    }
}

@_cdecl("zterm_vt_run_macos_main_loop")
public func zterm_vt_run_macos_main_loop() {
    let app = NSApplication.shared
    app.setActivationPolicy(.prohibited)
    app.run()
}

@_cdecl("zterm_vt_stop_macos_main_loop")
public func zterm_vt_stop_macos_main_loop() {
    DispatchQueue.main.async {
        let app = NSApplication.shared
        app.stop(nil)
        let ev = NSEvent.otherEvent(
            with: .applicationDefined,
            location: .zero,
            modifierFlags: [],
            timestamp: 0,
            windowNumber: 0,
            context: nil,
            subtype: 0,
            data1: 0,
            data2: 0
        )
        if let ev = ev {
            app.postEvent(ev, atStart: true)
        }
    }
}

@_cdecl("zterm_vt_set_privacy_screen_active")
public func zterm_vt_set_privacy_screen_active(_ active: Bool) {
    autoreleasepool {
        PrivacyCurtainController.shared.setActive(active)
    }
}

@_cdecl("zterm_vt_set_local_audio_muted")
public func zterm_vt_set_local_audio_muted(_ muted: Bool) {
    autoreleasepool {
        LocalAudioMuteController.shared.setMuted(muted)
    }
}

// MARK: - Dedicated Single-Writer Host Audio Capture (48 kHz Stereo Float32)

private final class HostAudioCaptureContext: NSObject, SCStreamOutput, SCStreamDelegate {
    let ctx: UnsafeMutableRawPointer?
    let onAudio: ZtermVtHostAudioF32Callback
    let audioQueue = DispatchQueue(label: "com.zterm.host-audio-capture", qos: .userInteractive)
    private let screenDropQueue = DispatchQueue(label: "com.zterm.host-audio-screen-drop", qos: .utility)
    private let lock = NSLock()
    private var stream: SCStream?
    private var stopped = false
    private var stereoScratch = [Float32]()
    private var startError: String?

    init(ctx: UnsafeMutableRawPointer?, onAudio: @escaping ZtermVtHostAudioF32Callback) {
        self.ctx = ctx
        self.onAudio = onAudio
        super.init()
    }

    func startSync() -> Bool {
        let sem = DispatchSemaphore(value: 0)
        var ok = false
        Task {
            defer { sem.signal() }
            if #available(macOS 13.0, *) {
                do {
                    let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                    guard let mainDisplay = content.displays.first(where: { $0.displayID == CGMainDisplayID() })
                        ?? content.displays.first else {
                        self.lock.lock()
                        self.startError = "no display available for host audio capture"
                        self.lock.unlock()
                        return
                    }
                    let filter = SCContentFilter(display: mainDisplay, excludingApplications: [], exceptingWindows: [])
                    let cfg = SCStreamConfiguration()
                    cfg.width = 2
                    cfg.height = 2
                    cfg.minimumFrameInterval = CMTime(value: 1, timescale: 1)
                    cfg.queueDepth = 2
                    cfg.showsCursor = false
                    cfg.capturesAudio = true
                    cfg.sampleRate = 48000
                    cfg.channelCount = 2
                    cfg.excludesCurrentProcessAudio = true

                    let scStream = SCStream(filter: filter, configuration: cfg, delegate: self)
                    try scStream.addStreamOutput(self, type: .audio, sampleHandlerQueue: self.audioQueue)
                    // Register a tiny no-op .screen output on a separate low-priority queue so SCStream
                    // reliably pumps audio samples without blocking audioQueue.
                    try? scStream.addStreamOutput(self, type: .screen, sampleHandlerQueue: self.screenDropQueue)
                    try await scStream.startCapture()

                    self.lock.lock()
                    if self.stopped {
                        self.lock.unlock()
                        try? await scStream.stopCapture()
                        return
                    }
                    self.stream = scStream
                    self.lock.unlock()
                    ok = true
                    fputs("[zterm-capture-vt] HostAudioCaptureContext started 48kHz stereo SCStream\n", stderr)
                } catch {
                    self.lock.lock()
                    self.startError = error.localizedDescription
                    self.lock.unlock()
                    fputs("[zterm-capture-vt] HostAudioCaptureContext failed: \(error.localizedDescription)\n", stderr)
                }
            } else {
                self.lock.lock()
                self.startError = "macOS 13+ required for ScreenCaptureKit host audio capture"
                self.lock.unlock()
            }
        }
        _ = sem.wait(timeout: .now() + .seconds(5))
        return ok
    }

    func stop() {
        lock.lock()
        if stopped {
            lock.unlock()
            return
        }
        stopped = true
        let scStream = stream
        stream = nil
        lock.unlock()
        if let scStream {
            let sem = DispatchSemaphore(value: 0)
            Task {
                try? await scStream.stopCapture()
                sem.signal()
            }
            _ = sem.wait(timeout: .now() + .seconds(3))
        }
        let clearDone = DispatchSemaphore(value: 0)
        audioQueue.async {
            self.stereoScratch.removeAll(keepingCapacity: false)
            clearDone.signal()
        }
        _ = clearDone.wait(timeout: .now() + .milliseconds(500))
        fputs("[zterm-capture-vt] HostAudioCaptureContext stopped\n", stderr)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        fputs("[zterm-capture-vt] HostAudioCaptureContext stream stopped: \(error.localizedDescription)\n", stderr)
        lock.lock()
        stopped = true
        self.stream = nil
        lock.unlock()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio else { return }
        autoreleasepool {
            guard CMSampleBufferDataIsReady(sampleBuffer),
                  let fmtDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
                  let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(fmtDesc)?.pointee,
                  asbd.mSampleRate.isFinite, asbd.mSampleRate > 0 else { return }

            let channels = max(1, Int(asbd.mChannelsPerFrame))
            let isBigEndian = (asbd.mFormatFlags & kAudioFormatFlagIsBigEndian) != 0
            let isNonInterleaved = (asbd.mFormatFlags & kAudioFormatFlagIsNonInterleaved) != 0
            let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
            let maxBuffers = isNonInterleaved ? channels : 1

            var blockBuf: CMBlockBuffer?
            let ablPtr = AudioBufferList.allocate(maximumBuffers: maxBuffers)
            defer { free(ablPtr.unsafeMutablePointer) }
            let listSize = MemoryLayout<AudioBufferList>.size
                + max(0, maxBuffers - 1) * MemoryLayout<AudioBuffer>.size
            let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
                sampleBuffer,
                bufferListSizeNeededOut: nil,
                bufferListOut: ablPtr.unsafeMutablePointer,
                bufferListSize: listSize,
                blockBufferAllocator: nil,
                blockBufferMemoryAllocator: nil,
                flags: 0,
                blockBufferOut: &blockBuf
            )
            guard status == noErr, ablPtr.count > 0, let firstData = ablPtr[0].mData else { return }
            let firstByteCount = Int(ablPtr[0].mDataByteSize)
            let sampleRate = UInt32(asbd.mSampleRate)

            let frameCount: Int
            if isFloat && asbd.mBitsPerChannel == 32 {
                let elemCount = firstByteCount / MemoryLayout<UInt32>.size
                frameCount = (isNonInterleaved || channels == 1) ? elemCount : (elemCount / channels)
            } else if asbd.mBitsPerChannel == 16 {
                let elemCount = firstByteCount / MemoryLayout<Int16>.size
                frameCount = (isNonInterleaved || channels == 1) ? elemCount : (elemCount / channels)
            } else {
                return
            }
            guard frameCount > 0 else { return }

            let needed = frameCount * 2
            if stereoScratch.count < needed {
                stereoScratch = [Float32](repeating: 0, count: needed)
            }

            if isFloat && asbd.mBitsPerChannel == 32 {
                if isNonInterleaved {
                    let leftPtr = firstData.assumingMemoryBound(to: UInt32.self)
                    let leftCount = firstByteCount / MemoryLayout<UInt32>.size
                    let hasRight = ablPtr.count >= 2 && ablPtr[1].mData != nil
                    let rightPtr = hasRight ? ablPtr[1].mData!.assumingMemoryBound(to: UInt32.self) : leftPtr
                    let rightCount = hasRight ? (Int(ablPtr[1].mDataByteSize) / MemoryLayout<UInt32>.size) : leftCount
                    for f in 0..<frameCount {
                        let lBits = f < leftCount ? leftPtr[f] : 0
                        let rBits = f < rightCount ? rightPtr[f] : lBits
                        let l = Float32(bitPattern: isBigEndian ? lBits.byteSwapped : lBits)
                        let r = Float32(bitPattern: isBigEndian ? rBits.byteSwapped : rBits)
                        stereoScratch[f * 2] = l.isFinite ? max(-1.0, min(1.0, l)) : 0.0
                        stereoScratch[f * 2 + 1] = r.isFinite ? max(-1.0, min(1.0, r)) : 0.0
                    }
                } else if channels >= 2 {
                    let words = firstData.assumingMemoryBound(to: UInt32.self)
                    for f in 0..<frameCount {
                        let base = f * channels
                        let lBits = words[base]
                        let rBits = words[base + 1]
                        let l = Float32(bitPattern: isBigEndian ? lBits.byteSwapped : lBits)
                        let r = Float32(bitPattern: isBigEndian ? rBits.byteSwapped : rBits)
                        stereoScratch[f * 2] = l.isFinite ? max(-1.0, min(1.0, l)) : 0.0
                        stereoScratch[f * 2 + 1] = r.isFinite ? max(-1.0, min(1.0, r)) : 0.0
                    }
                } else {
                    let words = firstData.assumingMemoryBound(to: UInt32.self)
                    for f in 0..<frameCount {
                        let bits = words[f]
                        let s = Float32(bitPattern: isBigEndian ? bits.byteSwapped : bits)
                        let safe = s.isFinite ? max(-1.0, min(1.0, s)) : 0.0
                        stereoScratch[f * 2] = safe
                        stereoScratch[f * 2 + 1] = safe
                    }
                }
            } else {
                // Int16 PCM -> stereo Float32
                let scale: Float32 = 1.0 / 32768.0
                if isNonInterleaved {
                    let leftPtr = firstData.assumingMemoryBound(to: Int16.self)
                    let leftCount = firstByteCount / MemoryLayout<Int16>.size
                    let hasRight = ablPtr.count >= 2 && ablPtr[1].mData != nil
                    let rightPtr = hasRight ? ablPtr[1].mData!.assumingMemoryBound(to: Int16.self) : leftPtr
                    let rightCount = hasRight ? (Int(ablPtr[1].mDataByteSize) / MemoryLayout<Int16>.size) : leftCount
                    for f in 0..<frameCount {
                        let lRaw = f < leftCount ? leftPtr[f] : 0
                        let rRaw = f < rightCount ? rightPtr[f] : lRaw
                        let l = isBigEndian ? Int16(bitPattern: UInt16(bitPattern: lRaw).byteSwapped) : lRaw
                        let r = isBigEndian ? Int16(bitPattern: UInt16(bitPattern: rRaw).byteSwapped) : rRaw
                        stereoScratch[f * 2] = max(-1.0, min(1.0, Float32(l) * scale))
                        stereoScratch[f * 2 + 1] = max(-1.0, min(1.0, Float32(r) * scale))
                    }
                } else if channels >= 2 {
                    let ptr = firstData.assumingMemoryBound(to: Int16.self)
                    for f in 0..<frameCount {
                        let base = f * channels
                        let lRaw = ptr[base]
                        let rRaw = ptr[base + 1]
                        let l = isBigEndian ? Int16(bitPattern: UInt16(bitPattern: lRaw).byteSwapped) : lRaw
                        let r = isBigEndian ? Int16(bitPattern: UInt16(bitPattern: rRaw).byteSwapped) : rRaw
                        stereoScratch[f * 2] = max(-1.0, min(1.0, Float32(l) * scale))
                        stereoScratch[f * 2 + 1] = max(-1.0, min(1.0, Float32(r) * scale))
                    }
                } else {
                    let ptr = firstData.assumingMemoryBound(to: Int16.self)
                    for f in 0..<frameCount {
                        let raw = ptr[f]
                        let s = isBigEndian ? Int16(bitPattern: UInt16(bitPattern: raw).byteSwapped) : raw
                        let val = max(-1.0, min(1.0, Float32(s) * scale))
                        stereoScratch[f * 2] = val
                        stereoScratch[f * 2 + 1] = val
                    }
                }
            }

            stereoScratch.withUnsafeBufferPointer { buf in
                if let base = buf.baseAddress {
                    onAudio(ctx, base, needed, sampleRate, 2)
                }
            }
        }
    }
}

@_cdecl("zterm_vt_audio_start")
public func zterm_vt_audio_start(
    _ ctx: UnsafeMutableRawPointer?,
    _ onAudio: ZtermVtHostAudioF32Callback
) -> UnsafeMutableRawPointer? {
    let audioCtx = HostAudioCaptureContext(ctx: ctx, onAudio: onAudio)
    if !audioCtx.startSync() {
        return nil
    }
    return Unmanaged.passRetained(audioCtx).toOpaque()
}

@_cdecl("zterm_vt_audio_stop")
public func zterm_vt_audio_stop(_ handle: UnsafeMutableRawPointer?) {
    guard let handle = handle else { return }
    let audioCtx = Unmanaged<HostAudioCaptureContext>.fromOpaque(handle).takeRetainedValue()
    audioCtx.stop()
}

// MARK: - Remote Computer Use (macOS native single-frame screenshot, human activity tap, approval panel, stop banner)

public typealias ZtermCuHumanActivityCallback = @convention(c) (Int64, UInt32) -> Void
public typealias ZtermCuApprovalCallback = @convention(c) (UInt64, Int32) -> Void
public typealias ZtermCuStopCallback = @convention(c) () -> Void

private func cuAllocCString(_ s: String) -> UnsafeMutablePointer<CChar>? {
    return strdup(s)
}

private func cuJsonString(_ dict: [String: Any]) -> UnsafeMutablePointer<CChar>? {
    guard let data = try? JSONSerialization.data(withJSONObject: dict, options: []),
          let str = String(data: data, encoding: .utf8) else {
        return strdup("{\"ok\":false,\"error\":\"json_encode_failed\"}")
    }
    return cuAllocCString(str)
}

private func cuResizeCGImage(_ image: CGImage, maxEdge: Int) -> CGImage {
    let w = image.width
    let h = image.height
    guard maxEdge > 0, max(w, h) > maxEdge, w > 0, h > 0 else { return image }
    let scale = Double(maxEdge) / Double(max(w, h))
    let nw = max(2, Int((Double(w) * scale).rounded()))
    let nh = max(2, Int((Double(h) * scale).rounded()))
    guard let ctx = CGContext(
        data: nil,
        width: nw,
        height: nh,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else {
        return image
    }
    ctx.interpolationQuality = .high
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: nw, height: nh))
    return ctx.makeImage() ?? image
}

private func cuEncodeImage(_ image: CGImage, format: String, quality: Int) -> (Data, String)? {
    let rep = NSBitmapImageRep(cgImage: image)
    if format == "png" {
        guard let data = rep.representation(using: .png, properties: [:]) else { return nil }
        return (data, "png")
    }
    let factor = max(0.2, min(1.0, Double(quality) / 100.0))
    guard let data = rep.representation(using: .jpeg, properties: [.compressionFactor: NSNumber(value: factor)]) else {
        return nil
    }
    return (data, "jpeg")
}

private func cuCaptureWithScreenCaptureKit(displayId: UInt32, windowId: UInt32, maxEdge: Int) -> (CGImage, CGRect)? {
    if #available(macOS 14.0, *) {
        let sem = DispatchSemaphore(value: 0)
        var captured: (CGImage, CGRect)? = nil
        Task.detached(priority: .userInitiated) {
            defer { sem.signal() }
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
                let filter: SCContentFilter
                let logicalBounds: CGRect
                if windowId > 0 {
                    guard let win = content.windows.first(where: { $0.windowID == windowId }) else { return }
                    filter = SCContentFilter(desktopIndependentWindow: win)
                    logicalBounds = win.frame
                } else {
                    let targetDid = displayId > 0 ? displayId : CGMainDisplayID()
                    guard let disp = content.displays.first(where: { $0.displayID == targetDid }) ?? content.displays.first else { return }
                    filter = SCContentFilter(display: disp, excludingWindows: [])
                    logicalBounds = CGDisplayBounds(disp.displayID)
                }
                let cfg = SCStreamConfiguration()
                let srcW = max(2, Int(logicalBounds.width.rounded()))
                let srcH = max(2, Int(logicalBounds.height.rounded()))
                if maxEdge > 0 && max(srcW, srcH) > maxEdge {
                    let s = Double(maxEdge) / Double(max(srcW, srcH))
                    cfg.width = max(2, Int((Double(srcW) * s).rounded()))
                    cfg.height = max(2, Int((Double(srcH) * s).rounded()))
                } else {
                    cfg.width = srcW
                    cfg.height = srcH
                }
                cfg.showsCursor = true
                cfg.pixelFormat = kCVPixelFormatType_32BGRA
                let img = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: cfg)
                captured = (img, logicalBounds)
            } catch {
                fputs("[zterm-cu] SCScreenshotManager failed: \(error)\n", stderr)
            }
        }
        _ = sem.wait(timeout: .now() + .seconds(5))
        return captured
    }
    return nil
}

@_cdecl("zterm_cu_capture_screenshot_json")
public func zterm_cu_capture_screenshot_json(
    _ displayId: UInt32,
    _ windowId: UInt32,
    _ maxEdge: UInt32,
    _ quality: UInt32,
    _ formatCstr: UnsafePointer<CChar>?
) -> UnsafeMutablePointer<CChar>? {
    return autoreleasepool {
        let reqFormat = formatCstr.map { String(cString: $0).lowercased() } ?? "jpeg"
        let fmt = reqFormat == "png" ? "png" : "jpeg"
        let q = quality == 0 ? 80 : Int(min(100, quality))
        let edge = Int(maxEdge)
        guard let (rawImg, bounds) = cuCaptureWithScreenCaptureKit(displayId: displayId, windowId: windowId, maxEdge: edge) else {
            return cuJsonString(["ok": false, "error": "screenshot_capture_failed"])
        }
        let scaled = cuResizeCGImage(rawImg, maxEdge: edge)
        guard let (encoded, outFmt) = cuEncodeImage(scaled, format: fmt, quality: q) else {
            return cuJsonString(["ok": false, "error": "screenshot_encode_failed"])
        }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        let scaleFactor = bounds.width > 0 ? Double(scaled.width) / Double(bounds.width) : 1.0
        return cuJsonString([
            "ok": true,
            "format": outFmt,
            "base64": encoded.base64EncodedString(),
            "imageWidth": scaled.width,
            "imageHeight": scaled.height,
            "logicalX": bounds.origin.x,
            "logicalY": bounds.origin.y,
            "logicalWidth": bounds.width,
            "logicalHeight": bounds.height,
            "scaleFactor": scaleFactor,
            "capturedAtMs": nowMs,
        ])
    }
}

private final class CuHumanActivityMonitor {
    static let shared = CuHumanActivityMonitor()
    private let lock = NSLock()
    private var started = false
    private var injectedTag: Int64 = 0
    private var callback: ZtermCuHumanActivityCallback?
    private var lastHumanActivityMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000.0)
    private var lastMousePoint: CGPoint?
    private var eventTap: CFMachPort?

    func start(injectedTag: Int64, cb: ZtermCuHumanActivityCallback?) {
        lock.lock()
        self.injectedTag = injectedTag
        self.callback = cb
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        let hidIdle = min(86400.0, max(0.0, CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .null)))
        let idleAny = min(
            hidIdle,
            min(
                min(86400.0, max(0.0, CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown))),
                min(86400.0, max(0.0, CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .mouseMoved)))
            )
        )
        let derived = nowMs - Int64(idleAny * 1000.0)
        self.lastHumanActivityMs = derived
        if started {
            lock.unlock()
            return
        }
        started = true
        lock.unlock()

        let thread = Thread {
            let mask: CGEventMask =
                (1 << CGEventType.keyDown.rawValue)
                | (1 << CGEventType.leftMouseDown.rawValue)
                | (1 << CGEventType.rightMouseDown.rawValue)
                | (1 << CGEventType.otherMouseDown.rawValue)
                | (1 << CGEventType.mouseMoved.rawValue)
                | (1 << CGEventType.leftMouseDragged.rawValue)
                | (1 << CGEventType.rightMouseDragged.rawValue)
                | (1 << CGEventType.scrollWheel.rawValue)
            let tapCb: CGEventTapCallBack = { _, type, event, _ in
                if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
                    CuHumanActivityMonitor.shared.reenableTap()
                    return Unmanaged.passUnretained(event)
                }
                CuHumanActivityMonitor.shared.handleEvent(type: type, event: event)
                return Unmanaged.passUnretained(event)
            }
            guard let tap = CGEvent.tapCreate(
                tap: .cgSessionEventTap,
                place: .headInsertEventTap,
                options: .listenOnly,
                eventsOfInterest: mask,
                callback: tapCb,
                userInfo: nil
            ) else {
                fputs("[zterm-cu] CGEvent.tapCreate returned nil (Input Monitoring/Accessibility permission required)\n", stderr)
                return
            }
            CuHumanActivityMonitor.shared.setTap(tap)
            let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
            CFRunLoopAddSource(CFRunLoopGetCurrent(), source, .commonModes)
            CGEvent.tapEnable(tap: tap, enable: true)
            CFRunLoopRun()
        }
        thread.name = "zterm-cu-human-tap"
        thread.start()
    }

    private func setTap(_ tap: CFMachPort) {
        lock.lock()
        self.eventTap = tap
        lock.unlock()
    }

    private func reenableTap() {
        lock.lock()
        let tap = self.eventTap
        lock.unlock()
        if let tap {
            CGEvent.tapEnable(tap: tap, enable: true)
        }
    }

    private func handleEvent(type: CGEventType, event: CGEvent) {
        let userData = event.getIntegerValueField(.eventSourceUserData)
        lock.lock()
        let tag = self.injectedTag
        if tag != 0 && userData == tag {
            lock.unlock()
            return
        }
        var kind: UInt32 = 1 // 1=key, 2=click, 3=move, 4=scroll
        switch type {
        case .keyDown:
            kind = 1
        case .leftMouseDown, .rightMouseDown, .otherMouseDown, .leftMouseDragged, .rightMouseDragged:
            kind = 2
            lastMousePoint = event.location
        case .scrollWheel:
            kind = 4
        case .mouseMoved:
            let pt = event.location
            if let prev = lastMousePoint {
                let dx = pt.x - prev.x
                let dy = pt.y - prev.y
                if (dx * dx + dy * dy) < (24.0 * 24.0) {
                    lock.unlock()
                    return
                }
            }
            lastMousePoint = pt
            kind = 3
        default:
            lock.unlock()
            return
        }
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        self.lastHumanActivityMs = nowMs
        let cb = self.callback
        lock.unlock()
        cb?(nowMs, kind)
    }

    func idleSeconds() -> UInt64 {
        lock.lock()
        let last = self.lastHumanActivityMs
        lock.unlock()
        let nowMs = Int64(Date().timeIntervalSince1970 * 1000.0)
        return UInt64(max(0, (nowMs - last) / 1000))
    }
}

@_cdecl("zterm_cu_start_human_activity_monitor")
public func zterm_cu_start_human_activity_monitor(_ injectedTag: Int64, _ cb: ZtermCuHumanActivityCallback?) {
    CuHumanActivityMonitor.shared.start(injectedTag: injectedTag, cb: cb)
}

@_cdecl("zterm_cu_human_idle_seconds")
public func zterm_cu_human_idle_seconds() -> UInt64 {
    return CuHumanActivityMonitor.shared.idleSeconds()
}

private final class CuApprovalPanelController: NSObject {
    static let shared = CuApprovalPanelController()
    private var panel: NSPanel?
    private var timer: Timer?
    private var activeReqId: UInt64 = 0
    private var activeCallback: ZtermCuApprovalCallback?

    func prompt(reqId: UInt64, requester: String, reason: String, scope: String, timeoutSecs: UInt32, cb: ZtermCuApprovalCallback?) {
        DispatchQueue.main.async {
            self.finish(code: 0, notify: self.activeReqId != 0 && self.activeReqId != reqId)
            self.activeReqId = reqId
            self.activeCallback = cb

            let width: CGFloat = 420
            let height: CGFloat = 220
            let panel = NSPanel(
                contentRect: NSRect(x: 0, y: 0, width: width, height: height),
                styleMask: [.titled, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            panel.title = "ZTerm 远程控制请求"
            panel.level = .floating
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
            panel.isReleasedWhenClosed = false
            panel.center()

            let content = NSView(frame: NSRect(x: 0, y: 0, width: width, height: height))
            let titleLbl = NSTextField(labelWithString: "请求方：\(requester)")
            titleLbl.font = .boldSystemFont(ofSize: 14)
            titleLbl.frame = NSRect(x: 20, y: 168, width: width - 40, height: 22)
            content.addSubview(titleLbl)

            let scopeLbl = NSTextField(labelWithString: "作用域：\(scope)")
            scopeLbl.font = .systemFont(ofSize: 12)
            scopeLbl.textColor = .secondaryLabelColor
            scopeLbl.frame = NSRect(x: 20, y: 142, width: width - 40, height: 18)
            content.addSubview(scopeLbl)

            let reasonLbl = NSTextField(wrappingLabelWithString: "原因：\(reason)")
            reasonLbl.font = .systemFont(ofSize: 13)
            reasonLbl.frame = NSRect(x: 20, y: 74, width: width - 40, height: 60)
            content.addSubview(reasonLbl)

            let denyBtn = NSButton(title: "拒绝", target: self, action: #selector(self.onDeny))
            denyBtn.frame = NSRect(x: 20, y: 20, width: 96, height: 32)
            content.addSubview(denyBtn)

            let readBtn = NSButton(title: "仅允许看屏", target: self, action: #selector(self.onReadOnly))
            readBtn.frame = NSRect(x: 168, y: 20, width: 112, height: 32)
            content.addSubview(readBtn)

            let allowBtn = NSButton(title: "允许控制", target: self, action: #selector(self.onAllow))
            allowBtn.bezelStyle = .rounded
            allowBtn.keyEquivalent = "\r"
            allowBtn.frame = NSRect(x: 288, y: 20, width: 112, height: 32)
            content.addSubview(allowBtn)

            panel.contentView = content
            panel.orderFrontRegardless()
            self.panel = panel

            let secs = max(5, Int(timeoutSecs == 0 ? 60 : timeoutSecs))
            self.timer = Timer.scheduledTimer(withTimeInterval: TimeInterval(secs), repeats: false) { [weak self] _ in
                self?.finish(code: 3, notify: true)
            }
        }
    }

    func dismiss(reqId: UInt64) {
        DispatchQueue.main.async {
            if self.activeReqId == reqId {
                self.finish(code: 0, notify: false)
            }
        }
    }

    @objc private func onAllow() { finish(code: 1, notify: true) }
    @objc private func onReadOnly() { finish(code: 2, notify: true) }
    @objc private func onDeny() { finish(code: 0, notify: true) }

    private func finish(code: Int32, notify: Bool) {
        timer?.invalidate()
        timer = nil
        panel?.orderOut(nil)
        panel?.close()
        panel = nil
        let reqId = activeReqId
        let cb = activeCallback
        activeReqId = 0
        activeCallback = nil
        if notify && reqId != 0 {
            cb?(reqId, code)
        }
    }
}

@_cdecl("zterm_cu_prompt_approval")
public func zterm_cu_prompt_approval(
    _ reqId: UInt64,
    _ requesterCstr: UnsafePointer<CChar>?,
    _ reasonCstr: UnsafePointer<CChar>?,
    _ scopeCstr: UnsafePointer<CChar>?,
    _ timeoutSecs: UInt32,
    _ cb: ZtermCuApprovalCallback?
) {
    let requester = requesterCstr.map { String(cString: $0) } ?? "ZTerm Agent"
    let reason = reasonCstr.map { String(cString: $0) } ?? "请求远程操作"
    let scope = scopeCstr.map { String(cString: $0) } ?? "macOS Desktop"
    CuApprovalPanelController.shared.prompt(reqId: reqId, requester: requester, reason: reason, scope: scope, timeoutSecs: timeoutSecs, cb: cb)
}

@_cdecl("zterm_cu_dismiss_approval")
public func zterm_cu_dismiss_approval(_ reqId: UInt64) {
    CuApprovalPanelController.shared.dismiss(reqId: reqId)
}

private final class CuControlBannerController: NSObject {
    static let shared = CuControlBannerController()
    private var panel: NSPanel?
    private var label: NSTextField?
    private var stopCallback: ZtermCuStopCallback?

    func setBanner(visible: Bool, text: String, onStop: ZtermCuStopCallback?) {
        DispatchQueue.main.async {
            if let onStop {
                self.stopCallback = onStop
            }
            if !visible {
                self.panel?.orderOut(nil)
                self.panel?.close()
                self.panel = nil
                self.label = nil
                return
            }
            if self.panel == nil {
                let width: CGFloat = 420
                let height: CGFloat = 40
                let screenFrame = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1280, height: 800)
                let rect = NSRect(
                    x: screenFrame.midX - width * 0.5,
                    y: screenFrame.maxY - height - 10,
                    width: width,
                    height: height
                )
                let panel = NSPanel(
                    contentRect: rect,
                    styleMask: [.borderless, .nonactivatingPanel],
                    backing: .buffered,
                    defer: false
                )
                panel.isOpaque = false
                panel.backgroundColor = .clear
                panel.hasShadow = true
                panel.level = .statusBar
                panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
                panel.isReleasedWhenClosed = false

                let bg = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: width, height: height))
                bg.material = .hudWindow
                bg.state = .active
                bg.wantsLayer = true
                bg.layer?.cornerRadius = 20
                bg.layer?.masksToBounds = true
                bg.layer?.borderWidth = 1
                bg.layer?.borderColor = NSColor.systemBlue.withAlphaComponent(0.6).cgColor

                let lbl = NSTextField(labelWithString: text)
                lbl.font = .systemFont(ofSize: 12, weight: .medium)
                lbl.textColor = .labelColor
                lbl.lineBreakMode = .byTruncatingTail
                lbl.frame = NSRect(x: 16, y: 11, width: 266, height: 18)
                bg.addSubview(lbl)

                let stopBtn = NSButton(title: "停止 / 我来接管", target: self, action: #selector(self.onStopClicked))
                stopBtn.bezelStyle = .rounded
                stopBtn.contentTintColor = .systemRed
                stopBtn.frame = NSRect(x: 288, y: 7, width: 120, height: 26)
                bg.addSubview(stopBtn)

                panel.contentView = bg
                panel.orderFrontRegardless()
                self.panel = panel
                self.label = lbl
            } else {
                self.label?.stringValue = text
                self.panel?.orderFrontRegardless()
            }
        }
    }

    @objc private func onStopClicked() {
        let cb = self.stopCallback
        self.setBanner(visible: false, text: "", onStop: nil)
        cb?()
    }
}

@_cdecl("zterm_cu_set_control_banner")
public func zterm_cu_set_control_banner(
    _ visible: Bool,
    _ textCstr: UnsafePointer<CChar>?,
    _ onStop: ZtermCuStopCallback?
) {
    let text = textCstr.map { String(cString: $0) } ?? "ZTerm Agent 控制中"
    CuControlBannerController.shared.setBanner(visible: visible, text: text, onStop: onStop)
}
