import AppKit
import Foundation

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
        let pb = NSPasteboard.general
        pb.clearContents()
        let item = NSPasteboardItem()
        item.setData(data, forType: .png)
        if let img = NSImage(data: data), let tiff = img.tiffRepresentation {
            item.setData(tiff, forType: .tiff)
        }
        if pb.writeObjects([item]) {
            return true
        }
        return pb.setData(data, forType: .png)
    }
}
