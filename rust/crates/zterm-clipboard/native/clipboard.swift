import AppKit
import CoreGraphics
import Foundation
import ImageIO

private let pngSignature: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
private let jpegSignature: [UInt8] = [0xFF, 0xD8, 0xFF]

private func isPngData(_ data: Data) -> Bool {
    data.count >= pngSignature.count && data.prefix(pngSignature.count).elementsEqual(pngSignature)
}

private func isJpegData(_ data: Data) -> Bool {
    data.count >= jpegSignature.count && data.prefix(jpegSignature.count).elementsEqual(jpegSignature)
}

private func orientCGImage(_ cgImage: CGImage, exifOrientation: UInt32) -> CGImage {
    guard exifOrientation >= 2 && exifOrientation <= 8 else { return cgImage }
    let width = cgImage.width
    let height = cgImage.height
    let swapDims = exifOrientation >= 5
    let outW = swapDims ? height : width
    let outH = swapDims ? width : height
    let colorSpace = cgImage.colorSpace ?? CGColorSpaceCreateDeviceRGB()
    let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
    guard let ctx = CGContext(
        data: nil,
        width: outW,
        height: outH,
        bitsPerComponent: 8,
        bytesPerRow: 0,
        space: colorSpace,
        bitmapInfo: bitmapInfo.rawValue
    ) else {
        return cgImage
    }
    var transform = CGAffineTransform.identity
    switch exifOrientation {
    case 2:
        transform = transform.translatedBy(x: CGFloat(outW), y: 0).scaledBy(x: -1, y: 1)
    case 3:
        transform = transform.translatedBy(x: CGFloat(outW), y: CGFloat(outH)).rotated(by: .pi)
    case 4:
        transform = transform.translatedBy(x: 0, y: CGFloat(outH)).scaledBy(x: 1, y: -1)
    case 5:
        transform = transform.translatedBy(x: CGFloat(outW), y: 0).scaledBy(x: -1, y: 1).rotated(by: .pi / 2)
    case 6:
        transform = transform.translatedBy(x: 0, y: CGFloat(outH)).rotated(by: -.pi / 2)
    case 7:
        transform = transform.translatedBy(x: 0, y: CGFloat(outH)).scaledBy(x: 1, y: -1).rotated(by: -.pi / 2)
    case 8:
        transform = transform.translatedBy(x: CGFloat(outW), y: 0).rotated(by: .pi / 2)
    default:
        break
    }
    ctx.concatenate(transform)
    ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: width, height: height))
    return ctx.makeImage() ?? cgImage
}

private func normalizeToPngData(_ data: Data) -> Data? {
    if isPngData(data) {
        return data
    }
    guard let source = CGImageSourceCreateWithData(data as CFData, nil),
          let cgImage = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        return nil
    }
    let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
    let orientation = (props?[kCGImagePropertyOrientation] as? NSNumber)?.uint32Value ?? 1
    let normalized = orientCGImage(cgImage, exifOrientation: orientation)
    let out = NSMutableData()
    guard let dest = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil) else {
        return nil
    }
    CGImageDestinationAddImage(dest, normalized, nil)
    guard CGImageDestinationFinalize(dest) else {
        return nil
    }
    let result = out as Data
    return isPngData(result) ? result : nil
}

private func allocCopy(_ data: Data, outLen: UnsafeMutablePointer<Int>) -> UnsafeMutablePointer<UInt8>? {
    guard !data.isEmpty else {
        outLen.pointee = 0
        return nil
    }
    let ptr = UnsafeMutablePointer<UInt8>.allocate(capacity: data.count)
    data.copyBytes(to: ptr, count: data.count)
    outLen.pointee = data.count
    return ptr
}

@_cdecl("zterm_clipboard_free")
public func zterm_clipboard_free(ptr: UnsafeMutablePointer<UInt8>?) {
    ptr?.deallocate()
}

@_cdecl("zterm_clipboard_change_count")
public func zterm_clipboard_change_count() -> Int64 {
    autoreleasepool { Int64(NSPasteboard.general.changeCount) }
}

@_cdecl("zterm_clipboard_read_text")
public func zterm_clipboard_read_text(outLen: UnsafeMutablePointer<Int>) -> UnsafeMutablePointer<UInt8>? {
    autoreleasepool {
        guard let str = NSPasteboard.general.string(forType: .string),
              let data = str.data(using: .utf8) else {
            outLen.pointee = 0
            return nil
        }
        return allocCopy(data, outLen: outLen)
    }
}

@_cdecl("zterm_clipboard_write_text")
public func zterm_clipboard_write_text(ptr: UnsafePointer<UInt8>?, len: Int) -> Bool {
    guard let ptr = ptr, len >= 0 else { return false }
    return autoreleasepool {
        let data = Data(bytes: ptr, count: len)
        guard let str = String(data: data, encoding: .utf8) else { return false }
        let pb = NSPasteboard.general
        pb.clearContents()
        return pb.setString(str, forType: .string)
    }
}

@_cdecl("zterm_clipboard_read_png")
public func zterm_clipboard_read_png(outLen: UnsafeMutablePointer<Int>) -> UnsafeMutablePointer<UInt8>? {
    autoreleasepool {
        let pb = NSPasteboard.general
        if let pngData = pb.data(forType: .png) {
            return allocCopy(pngData, outLen: outLen)
        }
        if let tiffData = pb.data(forType: .tiff),
           let rep = NSBitmapImageRep(data: tiffData),
           let pngData = rep.representation(using: .png, properties: [:]) {
            return allocCopy(pngData, outLen: outLen)
        }
        outLen.pointee = 0
        return nil
    }
}

@_cdecl("zterm_clipboard_write_png")
public func zterm_clipboard_write_png(ptr: UnsafePointer<UInt8>?, len: Int) -> Bool {
    guard let ptr = ptr, len > 0 else { return false }
    // Rust worker threads have no AppKit event loop to drain image temporaries.
    return autoreleasepool {
        let data = Data(bytes: ptr, count: len)
        guard let pngData = normalizeToPngData(data) else { return false }
        let pb = NSPasteboard.general
        pb.clearContents()
        let item = NSPasteboardItem()
        item.setData(pngData, forType: .png)
        if isJpegData(data) {
            item.setData(data, forType: AppKit.NSPasteboard.PasteboardType("public.jpeg"))
        }
        if let img = NSImage(data: pngData), let tiff = img.tiffRepresentation {
            item.setData(tiff, forType: .tiff)
        }
        if pb.writeObjects([item]) {
            return true
        }
        return pb.setData(pngData, forType: .png)
    }
}
