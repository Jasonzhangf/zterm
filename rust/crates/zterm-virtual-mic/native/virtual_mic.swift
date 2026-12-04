import AudioToolbox
import CoreAudio
import Foundation

private final class VirtualMicSinkContext {
    let lock = NSLock()
    var ring = [Int16](repeating: 0, count: 48_000)
    var readPos = 0
    var writePos = 0
    var available = 0
    var unit: AudioComponentInstance?
    var channels: UInt32 = 1

    func enqueue(samples: UnsafePointer<Int16>, count: Int) {
        lock.lock()
        for i in 0..<count {
            if available == ring.count {
                readPos = (readPos + 1) % ring.count
                available -= 1
            }
            ring[writePos] = samples[i]
            writePos = (writePos + 1) % ring.count
            available += 1
        }
        lock.unlock()
    }

    func fill(out: UnsafeMutablePointer<Float>, frames: Int, outChannels: Int) {
        lock.lock()
        for f in 0..<frames {
            let sampleF: Float
            if available > 0 {
                sampleF = Float(ring[readPos]) / 32768.0
                readPos = (readPos + 1) % ring.count
                available -= 1
            } else {
                sampleF = 0.0
            }
            for ch in 0..<outChannels {
                out[f * outChannels + ch] = sampleF
            }
        }
        lock.unlock()
    }
}

private func findOutputDeviceId(matching query: String) -> AudioDeviceID? {
    var addr = AudioObjectPropertyAddress(
        mSelector: kAudioHardwarePropertyDevices,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
    )
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr,
          size > 0 else { return nil }
    let count = Int(size) / MemoryLayout<AudioDeviceID>.size
    var devices = [AudioDeviceID](repeating: 0, count: count)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &devices) == noErr else {
        return nil
    }
    let lowered = query.lowercased()
    for dev in devices {
        var nameAddr = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceNameCFString,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var cfName: Unmanaged<CFString>?
        var nameSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        if AudioObjectGetPropertyData(dev, &nameAddr, 0, nil, &nameSize, &cfName) == noErr,
           let name = cfName?.takeRetainedValue() as String? {
            if name.lowercased().contains(lowered) {
                return dev
            }
        }
    }
    return nil
}

private let renderCallback: AURenderCallback = { inRefCon, _, _, _, inNumberFrames, ioData in
    let ctx = Unmanaged<VirtualMicSinkContext>.fromOpaque(inRefCon).takeUnretainedValue()
    guard let ioData = ioData else { return noErr }
    let abl = UnsafeMutableAudioBufferListPointer(ioData)
    let frames = Int(inNumberFrames)
    if let first = abl.first, let ptr = first.mData?.assumingMemoryBound(to: Float.self) {
        let ch = max(1, Int(first.mNumberChannels))
        ctx.fill(out: ptr, frames: frames, outChannels: ch)
    }
    return noErr
}

@_cdecl("zterm_vmic_is_available")
public func zterm_vmic_is_available() -> Bool {
    return findOutputDeviceId(matching: "BlackHole") != nil
}

@_cdecl("zterm_vmic_open")
public func zterm_vmic_open(sampleRate: UInt32, channels: UInt32) -> UnsafeMutableRawPointer? {
    guard var devId = findOutputDeviceId(matching: "BlackHole") else { return nil }
    var desc = AudioComponentDescription(
        componentType: kAudioUnitType_Output,
        componentSubType: kAudioUnitSubType_HALOutput,
        componentManufacturer: kAudioUnitManufacturer_Apple,
        componentFlags: 0,
        componentFlagsMask: 0
    )
    guard let comp = AudioComponentFindNext(nil, &desc) else { return nil }
    var unit: AudioComponentInstance?
    guard AudioComponentInstanceNew(comp, &unit) == noErr, let audioUnit = unit else { return nil }

    guard AudioUnitSetProperty(
        audioUnit,
        kAudioOutputUnitProperty_CurrentDevice,
        kAudioUnitScope_Global,
        0,
        &devId,
        UInt32(MemoryLayout<AudioDeviceID>.size)
    ) == noErr else {
        AudioComponentInstanceDispose(audioUnit)
        return nil
    }

    let outChannels = max(1, min(2, channels))
    var asbd = AudioStreamBasicDescription(
        mSampleRate: Float64(max(8000, sampleRate)),
        mFormatID: kAudioFormatLinearPCM,
        mFormatFlags: kAudioFormatFlagIsFloat | kAudioFormatFlagIsPacked,
        mBytesPerPacket: 4 * outChannels,
        mFramesPerPacket: 1,
        mBytesPerFrame: 4 * outChannels,
        mChannelsPerFrame: outChannels,
        mBitsPerChannel: 32,
        mReserved: 0
    )
    guard AudioUnitSetProperty(
        audioUnit,
        kAudioUnitProperty_StreamFormat,
        kAudioUnitScope_Input,
        0,
        &asbd,
        UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
    ) == noErr else {
        AudioComponentInstanceDispose(audioUnit)
        return nil
    }

    let ctx = VirtualMicSinkContext()
    ctx.unit = audioUnit
    ctx.channels = outChannels
    let ptr = Unmanaged.passRetained(ctx).toOpaque()

    var cb = AURenderCallbackStruct(inputProc: renderCallback, inputProcRefCon: ptr)
    guard AudioUnitSetProperty(
        audioUnit,
        kAudioUnitProperty_SetRenderCallback,
        kAudioUnitScope_Input,
        0,
        &cb,
        UInt32(MemoryLayout<AURenderCallbackStruct>.size)
    ) == noErr else {
        Unmanaged<VirtualMicSinkContext>.fromOpaque(ptr).release()
        AudioComponentInstanceDispose(audioUnit)
        return nil
    }

    guard AudioUnitInitialize(audioUnit) == noErr, AudioOutputUnitStart(audioUnit) == noErr else {
        Unmanaged<VirtualMicSinkContext>.fromOpaque(ptr).release()
        AudioComponentInstanceDispose(audioUnit)
        return nil
    }

    return ptr
}

@_cdecl("zterm_vmic_write_pcm16")
public func zterm_vmic_write_pcm16(handle: UnsafeMutableRawPointer?, samples: UnsafePointer<Int16>?, count: Int) {
    guard let handle = handle, let samples = samples, count > 0 else { return }
    let ctx = Unmanaged<VirtualMicSinkContext>.fromOpaque(handle).takeUnretainedValue()
    ctx.enqueue(samples: samples, count: count)
}

@_cdecl("zterm_vmic_close")
public func zterm_vmic_close(handle: UnsafeMutableRawPointer?) {
    guard let handle = handle else { return }
    let ctx = Unmanaged<VirtualMicSinkContext>.fromOpaque(handle).takeRetainedValue()
    if let unit = ctx.unit {
        AudioOutputUnitStop(unit)
        AudioUnitUninitialize(unit)
        AudioComponentInstanceDispose(unit)
        ctx.unit = nil
    }
}
