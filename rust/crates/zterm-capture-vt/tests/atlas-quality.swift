
// Compile with the native implementation using tests/atlas-quality.sh.
// No desktop capture, permission requests or user windows.
private extension CaptureVtContext {
    func verifyFocusChanges() throws {
        try createAtlasPool()
        for i in 0..<2 {
            let rect = CGRect(x: i * 130, y: 1, width: 129, height: 95)
            tiles.append(AtlasTile(pid: 10, windowID: UInt32(i + 1), rect: rect))
            var buffer: CVPixelBuffer?
            precondition(CVPixelBufferCreate(nil, 129, 95, kCVPixelFormatType_32BGRA, nil, &buffer) == kCVReturnSuccess)
            let frame = buffer!
            CVPixelBufferLockBaseAddress(frame, [])
            for y in 0..<95 {
                let row = CVPixelBufferGetBaseAddress(frame)!.advanced(by: y * CVPixelBufferGetBytesPerRow(frame))
                    .assumingMemoryBound(to: UInt32.self)
                for x in 0..<129 { row[x] = x.isMultiple(of: 2) ? 0xffffffff : 0xff000000 }
            }
            CVPixelBufferUnlockBaseAddress(frame, [])
            frames[i] = frame
        }
        let handle = Unmanaged.passUnretained(self).toOpaque()
        let full = [UInt32.max, 1]
        let slow: [UInt32] = [3, 2]
        func verify(_ focus: UInt32, _ plan: [UInt32], _ reduced: Int?) {
            precondition(plan.withUnsafeBufferPointer { zterm_vt_set_atlas_focus(handle, focus, $0.baseAddress, 2) })
            sampleQueue.sync {
                let frame = composeAtlas()!
                precondition(CVPixelBufferGetWidth(frame) == 260 && CVPixelBufferGetHeight(frame) == 96)
                CVPixelBufferLockBaseAddress(frame, .readOnly)
                defer { CVPixelBufferUnlockBaseAddress(frame, .readOnly) }
                let row = CVPixelBufferGetBaseAddress(frame)!.advanced(by: 24 * CVPixelBufferGetBytesPerRow(frame))
                    .assumingMemoryBound(to: UInt8.self)
                for i in 0..<2 {
                    let cfg = tileConfig(tiles[i])
                    precondition(cfg.width == 129 && cfg.height == 95)
                    precondition(cfg.minimumFrameInterval.timescale == (reduced == i ? 3 : 30))
                    let start = i * 130
                    let difference = abs(Int(row[(start + 60) * 4]) - Int(row[(start + 61) * 4]))
                    precondition(reduced == i ? difference < 40 : difference > 235)
                    precondition(row[(start + 129) * 4] < 8)
                    if reduced != i { precondition(row[(start + 128) * 4] > 245) }
                }
                precondition(previews.count == (reduced == nil ? 0 : 1))
                print("PASS 260x96 focus", focus, "preview index", reduced as Any)
            }
        }
        verify(1, full + full, nil)
        verify(1, full + slow, 1)
        verify(2, slow + full, 0)
        verify(1, full + slow, 1)
        verify(1, full + full, nil)
        guard let vt = ensureCompressionSession(width: 260, height: 96) else { throw NSError(domain: "Encoder", code: 1) }
        applyEncoderProperties(vt, bitrateBps: 18_700_000, fps: 30, keyframeIntervalSec: 2)
        var limits: CFTypeRef?
        guard VTSessionCopyProperty(vt, key: kVTCompressionPropertyKey_DataRateLimits,
            allocator: nil, valueOut: &limits) == noErr, let limits = limits as? [NSNumber],
            limits.count == 2, limits[0].doubleValue * 8 >= 18_700_000 * limits[1].doubleValue else {
            throw NSError(domain: "AtlasBitrateLimit", code: 1)
        }
        print("PASS high bitrate VT limits", limits)
        stop()
    }
}

private let fixture = CaptureVtContext(ctx: nil, onNalu: { _,_,_,_,_,_,_ in fatalError() },
    onError: { _,err,_ in fatalError(String(cString: err!)) }, useHevc: false, width: 260, height: 96,
    fps: 30, bitrateBps: 1000000, keyframeIntervalSec: 2, targetPid: 0, targetWindowId: 0)
try fixture.verifyFocusChanges()
