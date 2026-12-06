import AppKit
import CoreGraphics
import ScreenCaptureKit

@MainActor
private final class RecordingPermissionRequest: NSObject, NSApplicationDelegate {
  private(set) var granted = false
  private var settled = false

  func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.activate()
    Task {
      do {
        _ = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        completeIfGranted()
      } catch {
        let code = error as NSError
        let message = "ScreenCaptureKit permission request returned \(code.domain) \(code.code)\n"
        FileHandle.standardError.write(Data(message.utf8))
      }
    }
    Task {
      let deadline = ContinuousClock.now + .seconds(120)
      while !settled && ContinuousClock.now < deadline {
        completeIfGranted()
        try? await Task.sleep(for: .milliseconds(250))
      }
      if !settled {
        finish(granted: false)
      }
    }
  }

  private func completeIfGranted() {
    if !settled && CGPreflightScreenCaptureAccess() {
      finish(granted: true)
    }
  }

  private func finish(granted: Bool) {
    self.granted = granted
    settled = true
    NSApp.stop(nil)
    // Deliver an event so AppKit notices stop even if the user did not interact.
    if let wake = NSEvent.otherEvent(
      with: .applicationDefined, location: .zero,
      modifierFlags: [], timestamp: 0, windowNumber: 0,
      context: nil, subtype: 0, data1: 0, data2: 0)
    {
      NSApp.postEvent(wake, atStart: true)
    }
  }
}

@_cdecl("zterm_macos_request_screen_recording")
public func requestScreenRecording() -> Bool {
  MainActor.assumeIsolated {
    if CGPreflightScreenCaptureAccess() {
      return true
    }
    let app = NSApplication.shared
    let request = RecordingPermissionRequest()
    app.setActivationPolicy(.regular)
    app.delegate = request
    app.run()
    return request.granted
  }
}
