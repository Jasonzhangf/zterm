import AppKit
import Foundation
import CoreGraphics
import CoreMedia
import CoreVideo
import IOKit.pwr_mgt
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
    UnsafePointer<CChar>?
) -> Void

public typealias ZtermVtAudioCallback = @convention(c) (
    UnsafeMutableRawPointer?,
    UnsafePointer<Int16>?,
    Int,
    UInt32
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

private final class CaptureVtContext: NSObject, SCStreamOutput, SCStreamDelegate {
    let ctx: UnsafeMutableRawPointer?
    let onNalu: ZtermVtNaluCallback
    let onError: ZtermVtErrorCallback?
    var onAudio: ZtermVtAudioCallback?
    let sampleQueue = DispatchQueue(label: "com.zterm.capture-vt.samples", qos: .userInteractive)
    let startup = DispatchGroup()
    let lock = NSLock()
    private let errorCallbackLock = NSLock()
    private var errorCallbacksEnabled = true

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
    var forceNextKeyframe = true
    var lastFrameWallTime: CFAbsoluteTime = 0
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
        self.fps = max(1, min(60, fps))
        self.bitrateBps = max(500_000, bitrateBps)
        self.keyframeIntervalSec = max(1, min(30, keyframeIntervalSec))
        self.targetPid = targetPid
        self.targetWindowId = targetWindowId
    }

    func reportError(_ message: String) {
        fputs("[zterm-capture-vt] ERROR: \(message)\n", stderr)
        errorCallbackLock.lock()
        defer { errorCallbackLock.unlock() }
        guard errorCallbacksEnabled, let cb = onError else { return }
        message.withCString { cstr in
            cb(ctx, cstr)
        }
    }

    func ensureCompressionSession(width: UInt32, height: UInt32) -> VTCompressionSession? {
        if let existing = session, self.sessionWidth == width, self.sessionHeight == height {
            return existing
        }
        if let old = session {
            VTCompressionSessionCompleteFrames(old, untilPresentationTimeStamp: .invalid)
            VTCompressionSessionInvalidate(old)
            session = nil
            self.sessionWidth = 0
            self.sessionHeight = 0
        }

        self.width = width
        self.height = height
        self.sessionWidth = width
        self.sessionHeight = height
        let codecType: CMVideoCodecType = useHevc ? kCMVideoCodecType_HEVC : kCMVideoCodecType_H264
        let encoderSpec: [CFString: Any] = [
            kVTVideoEncoderSpecification_EnableHardwareAcceleratedVideoEncoder: true,
        ]
        var newSession: VTCompressionSession?
        let status = VTCompressionSessionCreate(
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
        guard status == noErr, let vt = newSession else {
            reportError("VTCompressionSessionCreate failed: \(status)")
            return nil
        }
        let b = self.bitrateBps
        let f = self.fps
        let g = self.keyframeIntervalSec
        applyEncoderProperties(vt, bitrateBps: b, fps: f, keyframeIntervalSec: g)
        VTCompressionSessionPrepareToEncodeFrames(vt)
        session = vt
        forceNextKeyframe = true
        return vt
    }

    func applyEncoderProperties(_ vt: VTCompressionSession, bitrateBps: UInt32, fps: UInt32, keyframeIntervalSec: UInt32) {
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_RealTime, value: kCFBooleanTrue)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_AllowFrameReordering, value: kCFBooleanFalse)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_AllowTemporalCompression, value: kCFBooleanTrue)
        VTSessionSetProperty(
            vt,
            key: kVTCompressionPropertyKey_ProfileLevel,
            value: useHevc ? kVTProfileLevel_HEVC_Main_AutoLevel : kVTProfileLevel_H264_High_AutoLevel
        )
        // Constrained VBR with tight 150ms VBV smoothing window and 240KB per-window ceiling:
        // prevents 4K IDR keyframes from spiking to 600KB+ while keeping text sharp.
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_AverageBitRate, value: NSNumber(value: bitrateBps))
        let rawWindowBytes = Int64(Double(bitrateBps) * 1.25 / 8.0 * 0.15)
        let maxBytesPerWindow = NSNumber(value: min(240_000, max(24_576, rawWindowBytes)))
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_DataRateLimits, value: [maxBytesPerWindow, NSNumber(value: 0.15)] as CFArray)
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_ExpectedFrameRate, value: NSNumber(value: fps))
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_MaxKeyFrameIntervalDuration, value: NSNumber(value: Double(keyframeIntervalSec)))
        VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_MaxKeyFrameInterval, value: NSNumber(value: fps * keyframeIntervalSec))
        if !useHevc {
            VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_H264EntropyMode, value: kVTH264EntropyMode_CABAC)
            // Split large H.264 frames into smaller 4KB slices for smoother RTP packetization and NACK recovery.
            VTSessionSetProperty(vt, key: kVTCompressionPropertyKey_MaxH264SliceBytes, value: NSNumber(value: 4096))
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

    private func shareableContentSatisfiesTarget(_ content: SCShareableContent) -> Bool {
        if targetDisplayId > 0 {
            return content.displays.contains(where: { $0.displayID == targetDisplayId })
                && CGDisplayIsAsleep(targetDisplayId) == 0
        }
        if (cropW > 0 && cropH > 0) || targetPid <= 0 || targetWindowId == 0 {
            return !content.displays.isEmpty && !zterm_power_is_display_asleep(0)
        }
        let hasWindow = content.windows.contains(where: {
            $0.windowID == targetWindowId && $0.owningApplication?.processID == targetPid
        })
        return hasWindow && (!content.displays.isEmpty || !zterm_power_is_display_asleep(0))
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
            let maxWakeAttempts = 12
            var content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            var attempt = 0
            while !shareableContentSatisfiesTarget(content) && attempt < maxWakeAttempts {
                lock.lock()
                let wasStopped = stopped
                lock.unlock()
                if wasStopped { return }
                _ = zterm_power_wake_display_user_activity()
                if attempt == 0 {
                    fputs("[zterm-capture-vt] display asleep or missing (displays=\(content.displays.count)); waking display...\n", stderr)
                }
                try? await Task.sleep(nanoseconds: 250_000_000)
                content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                attempt += 1
            }
            fputs("[zterm-capture-vt] SCShareableContent displays=\(content.displays.count) windows=\(content.windows.count) wakeAttempts=\(attempt)\n", stderr)
            let filter: SCContentFilter
            var outW = width
            var outH = height
            var effectiveCropW = cropW
            var effectiveCropH = cropH

            if cropW > 0, cropH > 0 {
                let mainId = CGMainDisplayID()
                if let display = content.displays.first(where: { $0.displayID == mainId }) ?? content.displays.first {
                    filter = SCContentFilter(display: display, excludingWindows: [])
                    let scale = displayScaleFactor(displayId: display.displayID)
                    if outW == 0 || outH == 0 {
                        outW = UInt32(max(320, (cropW * scale).rounded()))
                        outH = UInt32(max(240, (cropH * scale).rounded()))
                    }
                } else if targetPid > 0, targetWindowId > 0,
                          let win = content.windows.first(where: {
                              $0.windowID == targetWindowId && $0.owningApplication?.processID == targetPid
                          }) {
                    filter = SCContentFilter(desktopIndependentWindow: win)
                    effectiveCropW = 0
                    effectiveCropH = 0
                    let scale = displayScaleFactor(displayId: mainId)
                    if outW == 0 || outH == 0 {
                        outW = UInt32(max(320.0, Double(win.frame.width) * scale).rounded())
                        outH = UInt32(max(240.0, Double(win.frame.height) * scale).rounded())
                    }
                } else {
                    reportError("No active display found")
                    return
                }
            } else if targetDisplayId > 0 {
                guard let display = content.displays.first(where: { $0.displayID == targetDisplayId }) else {
                    reportError("Display \(targetDisplayId) is no longer available")
                    return
                }
                filter = SCContentFilter(display: display, excludingWindows: [])
                let scale = displayScaleFactor(displayId: display.displayID)
                if outW == 0 || outH == 0 {
                    outW = UInt32(max(320, (Double(display.width) * scale).rounded()))
                    outH = UInt32(max(240, (Double(display.height) * scale).rounded()))
                }
            } else if targetPid > 0, targetWindowId > 0 {
                guard let win = content.windows.first(where: {
                    $0.windowID == targetWindowId && $0.owningApplication?.processID == targetPid
                }) else {
                    reportError("Window \(targetWindowId) is no longer available for process \(targetPid)")
                    return
                }
                filter = SCContentFilter(desktopIndependentWindow: win)
                let scale = displayScaleFactor(displayId: CGMainDisplayID())
                let nativeW = max(320.0, Double(win.frame.width) * scale)
                let nativeH = max(240.0, Double(win.frame.height) * scale)
                if outW == 0 || outH == 0 {
                    outW = UInt32(nativeW.rounded())
                    outH = UInt32(nativeH.rounded())
                }
            } else {
                guard let display = content.displays.first else {
                    reportError("No active display found")
                    return
                }
                filter = SCContentFilter(display: display, excludingWindows: [])
                let scale = displayScaleFactor(displayId: display.displayID)
                if outW == 0 || outH == 0 {
                    outW = UInt32(max(320, (Double(display.width) * scale).rounded()))
                    outH = UInt32(max(240, (Double(display.height) * scale).rounded()))
                }
            }

            // Ensure even dimensions for YUV420 hardware encoder
            outW = outW & ~1
            outH = outH & ~1

            let cfg = SCStreamConfiguration()
            cfg.width = Int(outW)
            cfg.height = Int(outH)
            cfg.scalesToFit = true
            if effectiveCropW > 0, effectiveCropH > 0 {
                cfg.sourceRect = CGRect(x: cropX, y: cropY, width: effectiveCropW, height: effectiveCropH)
            }
            if #available(macOS 14.0, *) {
                cfg.ignoreShadowsSingleWindow = true
            }
            cfg.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(fps))
            cfg.queueDepth = 3
            cfg.showsCursor = showsCursor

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
            self.stream = scStream
            self.width = outW
            self.height = outH
            startedStream = true
            lock.unlock()
        } catch {
            reportError("ScreenCaptureKit start failed: \(error.localizedDescription)")
        }
    }

    func update(bitrateBps: UInt32, fps: UInt32, keyframeIntervalSec: UInt32, showsCursor: Bool) {
        lock.lock()
        let nextFps = max(1, min(60, fps))
        let nextBitrate = max(500_000, bitrateBps)
        let nextGop = max(1, min(30, keyframeIntervalSec))
        let configChanged = nextFps != self.fps || showsCursor != self.showsCursor
        self.bitrateBps = nextBitrate
        self.fps = nextFps
        self.keyframeIntervalSec = nextGop
        self.showsCursor = showsCursor
        let activeStream = self.stream
        let w = self.width
        let h = self.height
        let cx = self.cropX
        let cy = self.cropY
        let cw = self.cropW
        let ch = self.cropH
        let isStopped = self.stopped
        lock.unlock()

        if !isStopped {
            // Serialize VTSessionSetProperty on sampleQueue (same queue as VTCompressionSessionEncodeFrame)
            // and never call VideoToolbox while holding self.lock, preventing AB-BA deadlock during
            // multi-client fan-out reconcile_shared_encoder().
            sampleQueue.async { [weak self] in
                guard let self = self else { return }
                self.lock.lock()
                let vt = self.stopped ? nil : self.session
                let b = self.bitrateBps
                let f = self.fps
                let g = self.keyframeIntervalSec
                self.lock.unlock()
                if let vt = vt {
                    self.applyEncoderProperties(vt, bitrateBps: b, fps: f, keyframeIntervalSec: g)
                }
            }
        }

        if configChanged, let scStream = activeStream {
            let cfg = SCStreamConfiguration()
            cfg.width = Int(w)
            cfg.height = Int(h)
            cfg.scalesToFit = true
            if cw > 0, ch > 0 {
                cfg.sourceRect = CGRect(x: cx, y: cy, width: cw, height: ch)
            }
            if #available(macOS 14.0, *) {
                cfg.ignoreShadowsSingleWindow = true
            }
            cfg.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
            cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(nextFps))
            cfg.queueDepth = 3
            cfg.showsCursor = showsCursor
            Task {
                try? await scStream.updateConfiguration(cfg)
            }
        }
    }

    func refreshCapture() {
        lock.lock()
        guard !stopped, let _ = stream else {
            lock.unlock()
            return
        }
        // Unified canvas resolution stays locked across window resizes; only force IDR.
        self.forceNextKeyframe = true
        lock.unlock()
    }

    func setSourceRect(x: Double, y: Double, w: Double, h: Double) {
        lock.lock()
        self.cropX = x
        self.cropY = y
        self.cropW = w
        self.cropH = h
        self.forceNextKeyframe = true
        guard !stopped, let scStream = stream else {
            lock.unlock()
            return
        }
        let outW = self.width
        let outH = self.height
        let curFps = self.fps
        let curShowsCursor = self.showsCursor
        lock.unlock()

        let cfg = SCStreamConfiguration()
        cfg.width = Int(outW)
        cfg.height = Int(outH)
        cfg.scalesToFit = true
        if w > 0, h > 0 {
            cfg.sourceRect = CGRect(x: x, y: y, width: w, height: h)
        }
        if #available(macOS 14.0, *) {
            cfg.ignoreShadowsSingleWindow = true
        }
        cfg.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(curFps))
        cfg.queueDepth = 3
        cfg.showsCursor = curShowsCursor
        Task {
            try? await scStream.updateConfiguration(cfg)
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
                if nextPid > 0, nextWindowId > 0,
                   let win = content.windows.first(where: { $0.windowID == nextWindowId })
                    ?? content.windows.first(where: { $0.owningApplication?.processID == nextPid && $0.frame.width >= 100 && $0.frame.height >= 100 }) {
                    newFilter = SCContentFilter(desktopIndependentWindow: win)
                } else if let display = content.displays.first {
                    newFilter = SCContentFilter(display: display, excludingWindows: [])
                } else {
                    reportError("switchTarget: no matching window or display for pid=\(nextPid) win=\(nextWindowId)")
                    return
                }
                try await scStream.updateContentFilter(newFilter)
                self.lock.lock()
                if !self.stopped && self.stream === scStream && self.switchEpoch == myEpoch {
                    self.activeFilter = newFilter
                    self.forceNextKeyframe = true
                }
                self.lock.unlock()
                fputs("[zterm-capture-vt] SCStream hot-switched filter to pid=\(nextPid) win=\(nextWindowId) epoch=\(myEpoch) on locked canvas \(lockedW)x\(lockedH)\n", stderr)
            } catch {
                reportError("ScreenCaptureKit switchTarget failed: \(error.localizedDescription)")
            }
        }
    }

    func requestKeyframe() {
        lock.lock()
        forceNextKeyframe = true
        lock.unlock()
    }

    func stop() {
        errorCallbackLock.lock()
        errorCallbacksEnabled = false
        errorCallbackLock.unlock()
        lock.lock()
        stopped = true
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
        if let scStream = scStream {
            let sem = DispatchSemaphore(value: 0)
            Task {
                try? await scStream.stopCapture()
                sem.signal()
            }
            _ = sem.wait(timeout: .now() + .seconds(2))
        }
        if let vt = vt {
            VTCompressionSessionCompleteFrames(vt, untilPresentationTimeStamp: .invalid)
            VTCompressionSessionInvalidate(vt)
        }
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        if type == .audio {
            guard let onAudio = onAudio, CMSampleBufferDataIsReady(sampleBuffer) else { return }
            guard let fmtDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
                  let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(fmtDesc)?.pointee else { return }
            var blockBuf: CMBlockBuffer?
            var audioBufList = AudioBufferList(
                mNumberBuffers: 1,
                mBuffers: AudioBuffer(mNumberChannels: 1, mDataByteSize: 0, mData: nil)
            )
            let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
                sampleBuffer,
                bufferListSizeNeededOut: nil,
                bufferListOut: &audioBufList,
                bufferListSize: MemoryLayout<AudioBufferList>.size,
                blockBufferAllocator: nil,
                blockBufferMemoryAllocator: nil,
                flags: 0,
                blockBufferOut: &blockBuf
            )
            guard status == noErr, let rawData = audioBufList.mBuffers.mData else { return }
            let byteCount = Int(audioBufList.mBuffers.mDataByteSize)
            if (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0 && asbd.mBitsPerChannel == 32 {
                let floatCount = byteCount / MemoryLayout<Float32>.size
                guard floatCount > 0 else { return }
                let floats = rawData.assumingMemoryBound(to: Float32.self)
                var pcm = [Int16](repeating: 0, count: floatCount)
                for i in 0..<floatCount {
                    let clamped = max(-1.0, min(1.0, floats[i]))
                    pcm[i] = Int16(clamped * 32767.0)
                }
                pcm.withUnsafeBufferPointer { buf in
                    if let base = buf.baseAddress {
                        onAudio(ctx, base, floatCount, UInt32(asbd.mSampleRate))
                    }
                }
            } else if asbd.mBitsPerChannel == 16 {
                let sampleCount = byteCount / MemoryLayout<Int16>.size
                guard sampleCount > 0 else { return }
                let ptr = rawData.assumingMemoryBound(to: Int16.self)
                onAudio(ctx, ptr, sampleCount, UInt32(asbd.mSampleRate))
            }
            return
        }
        guard type == .screen else { return }
        guard CMSampleBufferDataIsReady(sampleBuffer),
              let pixelBuffer = CMSampleBufferGetImageBuffer(sampleBuffer) else { return }

        lock.lock()
        if stopped {
            lock.unlock()
            return
        }
        let w = UInt32(CVPixelBufferGetWidth(pixelBuffer)) & ~1
        let h = UInt32(CVPixelBufferGetHeight(pixelBuffer)) & ~1
        guard w >= 2, h >= 2, let vt = ensureCompressionSession(width: w, height: h) else {
            lock.unlock()
            return
        }
        let shouldForce: Bool
        let nowWall = CFAbsoluteTimeGetCurrent()
        let resumedFromIdle = lastFrameWallTime > 0 && (nowWall - lastFrameWallTime) >= 1.5
        lastFrameWallTime = nowWall
        shouldForce = forceNextKeyframe || resumedFromIdle
        forceNextKeyframe = false
        lock.unlock()

        let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
        let dur = CMSampleBufferGetDuration(sampleBuffer)
        var frameProps: [CFString: Any]? = nil
        if shouldForce {
            frameProps = [kVTEncodeFrameOptionKey_ForceKeyFrame: true]
        }
        VTCompressionSessionEncodeFrame(
            vt,
            imageBuffer: pixelBuffer,
            presentationTimeStamp: pts,
            duration: dur,
            frameProperties: frameProps as CFDictionary?,
            sourceFrameRefcon: nil,
            infoFlagsOut: nil
        )
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        reportError("SCStream stopped: \(error.localizedDescription)")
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
    guard status == noErr, let refcon = refcon, let sampleBuffer = sampleBuffer else { return }
    let ctx = Unmanaged<CaptureVtContext>.fromOpaque(refcon).takeUnretainedValue()
    guard let dataBuffer = CMSampleBufferGetDataBuffer(sampleBuffer) else { return }

    let isKeyframe = isSampleBufferKeyframe(sampleBuffer)
    var annexB = Data()

    if isKeyframe, let fmt = CMSampleBufferGetFormatDescription(sampleBuffer) {
        if ctx.useHevc {
            var count = 0
            CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(fmt, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil, parameterSetCountOut: &count, nalUnitHeaderLengthOut: nil)
            for idx in 0..<count {
                var ptr: UnsafePointer<UInt8>?
                var size = 0
                if CMVideoFormatDescriptionGetHEVCParameterSetAtIndex(fmt, parameterSetIndex: idx, parameterSetPointerOut: &ptr, parameterSetSizeOut: &size, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr,
                   let ptr = ptr, size > 0 {
                    annexB.append(contentsOf: annexBStartCode)
                    annexB.append(ptr, count: size)
                }
            }
        } else {
            var count = 0
            CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmt, parameterSetIndex: 0, parameterSetPointerOut: nil, parameterSetSizeOut: nil, parameterSetCountOut: &count, nalUnitHeaderLengthOut: nil)
            for idx in 0..<count {
                var ptr: UnsafePointer<UInt8>?
                var size = 0
                if CMVideoFormatDescriptionGetH264ParameterSetAtIndex(fmt, parameterSetIndex: idx, parameterSetPointerOut: &ptr, parameterSetSizeOut: &size, parameterSetCountOut: nil, nalUnitHeaderLengthOut: nil) == noErr,
                   let ptr = ptr, size > 0 {
                    annexB.append(contentsOf: annexBStartCode)
                    annexB.append(ptr, count: size)
                }
            }
        }
    }

    var totalLen = 0
    var dataPtr: UnsafeMutablePointer<CChar>?
    guard CMBlockBufferGetDataPointer(dataBuffer, atOffset: 0, lengthAtOffsetOut: nil, totalLengthOut: &totalLen, dataPointerOut: &dataPtr) == kCMBlockBufferNoErr,
          let rawPtr = dataPtr else { return }

    var offset = 0
    while offset + 4 <= totalLen {
        var naluLen: UInt32 = 0
        memcpy(&naluLen, rawPtr.advanced(by: offset), 4)
        naluLen = CFSwapInt32BigToHost(naluLen)
        offset += 4
        if Int(naluLen) <= 0 || offset + Int(naluLen) > totalLen {
            break
        }
        annexB.append(contentsOf: annexBStartCode)
        annexB.append(UnsafeRawPointer(rawPtr.advanced(by: offset)).assumingMemoryBound(to: UInt8.self), count: Int(naluLen))
        offset += Int(naluLen)
    }

    let pts = CMSampleBufferGetPresentationTimeStamp(sampleBuffer)
    let ptsUs = Int64(CMTimeGetSeconds(pts) * 1_000_000.0)
    let w = ctx.width
    let h = ctx.height

    annexB.withUnsafeBytes { buf in
        if let base = buf.bindMemory(to: UInt8.self).baseAddress, buf.count > 0 {
            ctx.onNalu(ctx.ctx, base, buf.count, ptsUs, isKeyframe, w, h)
        }
    }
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
    onAudio: ZtermVtAudioCallback?
) -> UnsafeMutableRawPointer? {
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
    context.onAudio = onAudio
    let ptr = Unmanaged.passRetained(context).toOpaque()
    context.startup.enter()
    Task {
        defer { context.startup.leave() }
        await context.start()
    }
    return ptr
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

@_cdecl("zterm_vt_force_keyframe")
public func zterm_vt_force_keyframe(handle: UnsafeMutableRawPointer?) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.requestKeyframe()
}

@_cdecl("zterm_vt_set_source_rect")
public func zterm_vt_set_source_rect(
    handle: UnsafeMutableRawPointer?,
    x: Double,
    y: Double,
    w: Double,
    h: Double
) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.setSourceRect(x: x, y: y, w: w, h: h)
}

@_cdecl("zterm_vt_refresh_capture")
public func zterm_vt_refresh_capture(handle: UnsafeMutableRawPointer?) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.refreshCapture()
}

@_cdecl("zterm_vt_switch_target")
public func zterm_vt_switch_target(
    handle: UnsafeMutableRawPointer?,
    targetPid: Int32,
    targetWindowId: UInt32
) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeUnretainedValue()
    context.switchTarget(targetPid: targetPid, targetWindowId: targetWindowId)
}

@_cdecl("zterm_vt_stop")
public func zterm_vt_stop(handle: UnsafeMutableRawPointer?) {
    guard let handle = handle else { return }
    let context = Unmanaged<CaptureVtContext>.fromOpaque(handle).takeRetainedValue()
    context.stop()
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
    guard ztermCatalogOnlineDisplays().contains(displayId) else { return false }
    let rect = CGDisplayBounds(displayId)
    guard !rect.isEmpty, !rect.isNull else { return false }
    bounds[0] = rect.minX
    bounds[1] = rect.minY
    bounds[2] = rect.width
    bounds[3] = rect.height
    return true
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
    // Stream-owned displays are resolved by their owner, never advertised
    // as a second physical desktop while the stream is alive.
    let displays = ztermCatalogOnlineDisplays().filter {
        !(CGDisplayVendorNumber($0) == 0x5A54 && CGDisplayModelNumber($0) == 1)
    }
    // Use `.optionAll` instead of `.optionOnScreenOnly` so minimized apps (including
    // unrelated apps minimized by desktop stage noise reduction) remain enumerable
    // on phones and can be selected and un-minimized on demand.
    let windowInfoList = CGWindowListCopyWindowInfo([.optionAll, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    var windows: [[String: Any]] = []
    var seenWindowIds = Set<String>()

    for (index, displayId) in displays.enumerated() {
        let bounds = CGDisplayBounds(displayId)
        let label = displayId == CGMainDisplayID() ? "主显示器" : "显示器 \(index + 1)"
        windows.append([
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
        ]
        if let display = ztermCatalogBestDisplay(for: frameRect, displays: displays) {
            entry["displayId"] = String(display.id)
            entry["displayBoundsTopLeftPx"] = ztermCatalogRectDict(display.bounds)
        }
        windows.append(entry)
    }

    guard let data = try? JSONSerialization.data(withJSONObject: ["windows": windows], options: []),
          let str = String(data: data, encoding: .utf8)
    else {
        return strdup("{\"windows\":[]}")
    }
    return strdup(str)
}

@_cdecl("zterm_free_cstring")
public func zterm_free_cstring(ptr: UnsafeMutablePointer<CChar>?) {
    if let ptr = ptr {
        free(ptr)
    }
}
