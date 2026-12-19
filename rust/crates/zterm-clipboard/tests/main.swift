import AppKit
import Darwin

// Only this test module shadows the system board used by the Swift C entry points.
enum NSPasteboard {
    static let general = AppKit.NSPasteboard.withUniqueName()
}

enum Failure: Error {
    case isolation, memorySample, text, bitmap, png, retainedImages
}

func rss() throws -> Int {
    var info = mach_task_basic_info()
    var count = mach_msg_type_number_t(MemoryLayout.size(ofValue: info) / 4)
    let status = withUnsafeMutablePointer(to: &info) { p in
        p.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
            task_info(mach_task_self_, task_flavor_t(MACH_TASK_BASIC_INFO), $0, &count)
        }
    }
    guard status == KERN_SUCCESS else { throw Failure.memorySample }
    return Int(info.resident_size / 1024)
}

func readCopy(_ read: (UnsafeMutablePointer<Int>) -> UnsafeMutablePointer<UInt8>?) -> Data? {
    var length = 0
    guard let ptr = read(&length) else { return nil }
    defer { zterm_clipboard_free(ptr: ptr) }
    return Data(bytes: ptr, count: length)
}

func run() throws {
    let board = NSPasteboard.general
    guard board.name != AppKit.NSPasteboard.Name.general else { throw Failure.isolation }
    defer { board.releaseGlobally() }
    let text = Data("你好世界-Rust剪贴板-123".utf8)
    let before = zterm_clipboard_change_count()
    let written = text.withUnsafeBytes {
        zterm_clipboard_write_text(ptr: $0.bindMemory(to: UInt8.self).baseAddress, len: text.count)
    }
    guard written, zterm_clipboard_change_count() > before,
          readCopy(zterm_clipboard_read_text) == text else { throw Failure.text }
    guard let img = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: 1024, pixelsHigh: 768, bitsPerSample: 8, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0),
        let pixels = img.bitmapData else { throw Failure.bitmap }
    memset(pixels, 172, img.bytesPerRow * img.pixelsHigh)
    guard let data = img.representation(using: .png, properties: [:]) else { throw Failure.png }
    var baseline = 0
    for i in 1...(CommandLine.arguments.contains("--soak") ? 80 : 16) {
        let ok = data.withUnsafeBytes {
            zterm_clipboard_write_png(ptr: $0.bindMemory(to: UInt8.self).baseAddress, len: data.count)
        }
        guard ok, readCopy(zterm_clipboard_read_png) == data else { throw Failure.png }
        let formatsOK = autoreleasepool {
            board.data(forType: .png) == data && board.data(forType: .tiff) != nil
        }
        guard formatsOK else { throw Failure.png }
        if i == 4 { baseline = try rss() }
        if i % 4 == 0 { print(i, try rss(), "KiB") }
    }
    let delta = try rss() - baseline
    print("growthKiB", delta)
    // Allow allocator reuse and initialization, but not a retained 3 MiB bitmap per call.
    guard delta <= 32768 else { throw Failure.retainedImages }

    // Verify 16-bit non-sRGB PNGs and JPEGs normalize to 8-bit sRGB PNG without public.jpeg UTI.
    guard let hdrImg = NSBitmapImageRep(
        bitmapDataPlanes: nil, pixelsWide: 8, pixelsHigh: 8, bitsPerSample: 16, samplesPerPixel: 4,
        hasAlpha: true, isPlanar: false, colorSpaceName: .calibratedRGB, bytesPerRow: 0, bitsPerPixel: 0),
        let hdrPng = hdrImg.representation(using: .png, properties: [:]) else { throw Failure.bitmap }
    let hdrOk = hdrPng.withUnsafeBytes {
        zterm_clipboard_write_png(ptr: $0.bindMemory(to: UInt8.self).baseAddress, len: hdrPng.count)
    }
    guard hdrOk,
          let written16 = readCopy(zterm_clipboard_read_png),
          let src16 = CGImageSourceCreateWithData(written16 as CFData, nil),
          let cg16 = CGImageSourceCreateImageAtIndex(src16, 0, nil),
          cg16.bitsPerComponent == 8,
          cg16.colorSpace?.name == CGColorSpace.sRGB else { throw Failure.png }
    if let jpgData = img.representation(using: .jpeg, properties: [:]) {
        let jpgOk = jpgData.withUnsafeBytes {
            zterm_clipboard_write_png(ptr: $0.bindMemory(to: UInt8.self).baseAddress, len: jpgData.count)
        }
        let noJpegFlavor = autoreleasepool {
            board.data(forType: AppKit.NSPasteboard.PasteboardType("public.jpeg")) == nil
                && board.data(forType: .png) != nil
        }
        guard jpgOk, noJpegFlavor, readCopy(zterm_clipboard_read_png) != nil else { throw Failure.png }
    }
}

do { try run() } catch {
    print(error)
    exit(1)
}
