import AVFoundation
import Cocoa
import CoreAudio
import CoreMedia
import FlutterMacOS
import ScreenCaptureKit

public final class AudioCapturePlugin: NSObject, FlutterPlugin {
  private static let targetSampleRate: Double = 16000
  private static let chunkBytes = 1280 // 40 ms @ 16 kHz Int16 mono

  private let pcmStream = PcmStreamHandler()
  private let eventStream = EventStreamHandler()

  private let lock = NSLock()
  private var engine: AVAudioEngine?
  private var converter: AVAudioConverter?
  private var scStream: NSObject?
  private var stoppingStreamTask: Task<Void, Never>?
  private var activeMode: String?
  private var paused = false
  private var pendingBytes = Data()

  public static func register(with registrar: FlutterPluginRegistrar) {
    let channel = FlutterMethodChannel(
      name: "com.ayn.audio/capture",
      binaryMessenger: registrar.messenger
    )
    let instance = AudioCapturePlugin()
    registrar.addMethodCallDelegate(instance, channel: channel)

    let pcmChannel = FlutterEventChannel(
      name: "com.ayn.audio/pcm",
      binaryMessenger: registrar.messenger
    )
    pcmChannel.setStreamHandler(instance.pcmStream)

    let eventChannel = FlutterEventChannel(
      name: "com.ayn.audio/events",
      binaryMessenger: registrar.messenger
    )
    eventChannel.setStreamHandler(instance.eventStream)
  }

  public func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "startCapture":
      let args = call.arguments as? [String: Any]
      let mode = args?["mode"] as? String ?? "microphone"
      let deviceId = args?["deviceId"] as? String ?? ""
      startCapture(mode: mode, deviceId: deviceId, result: result)
    case "stopCapture":
      stopCapture()
      result(nil)
    case "pauseCapture":
      lock.lock()
      paused = true
      lock.unlock()
      result(nil)
    case "resumeCapture":
      lock.lock()
      paused = false
      lock.unlock()
      result(nil)
    case "listDevices":
      result(listInputDevices())
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func startCapture(mode: String, deviceId: String, result: @escaping FlutterResult) {
    stopCapture()
    lock.lock()
    paused = false
    pendingBytes.removeAll(keepingCapacity: true)
    activeMode = mode
    lock.unlock()

    if mode == "device" {
      if #available(macOS 13.0, *) {
        startSystemAudio(result: result)
      } else {
        result([
          "ok": false,
          "error": "Device audio capture requires macOS 13 or later.",
        ])
      }
      return
    }

    switch AVCaptureDevice.authorizationStatus(for: .audio) {
    case .authorized:
      startMicrophone(deviceId: deviceId, result: result)
    case .notDetermined:
      AVCaptureDevice.requestAccess(for: .audio) { [weak self] granted in
        DispatchQueue.main.async {
          guard let self else { return }
          if granted {
            self.startMicrophone(deviceId: deviceId, result: result)
          } else {
            result([
              "ok": false,
              "error": "Microphone access is blocked. Allow it in System Settings > Privacy & Security > Microphone.",
            ])
          }
        }
      }
    default:
      result([
        "ok": false,
        "error": "Microphone access is blocked. Allow it in System Settings > Privacy & Security > Microphone.",
      ])
    }
  }

  private func startMicrophone(deviceId: String, result: @escaping FlutterResult) {
    let engine = AVAudioEngine()
    if !deviceId.isEmpty, let coreId = findAudioDeviceID(uid: deviceId), let unit = engine.inputNode.audioUnit {
      var devId = coreId
      AudioUnitSetProperty(
        unit,
        kAudioOutputUnitProperty_CurrentDevice,
        kAudioUnitScope_Global,
        0,
        &devId,
        UInt32(MemoryLayout<AudioDeviceID>.size)
      )
    }

    let inputNode = engine.inputNode
    let inputFormat = inputNode.outputFormat(forBus: 0)
    guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0,
      let targetFormat = AVAudioFormat(
        commonFormat: .pcmFormatInt16,
        sampleRate: Self.targetSampleRate,
        channels: 1,
        interleaved: true
      ),
      let converter = AVAudioConverter(from: inputFormat, to: targetFormat)
    else {
      result(["ok": false, "error": "Could not configure the macOS audio input format."])
      return
    }

    self.engine = engine
    self.converter = converter

    let bufferSize = AVAudioFrameCount(inputFormat.sampleRate * 0.04)
    inputNode.installTap(onBus: 0, bufferSize: bufferSize, format: inputFormat) {
      [weak self] buffer, _ in
      self?.processMicBuffer(buffer, targetFormat: targetFormat, converter: converter)
    }

    do {
      try engine.start()
      result(["ok": true, "sampleRate": Int(Self.targetSampleRate)])
    } catch {
      stopCapture()
      result(["ok": false, "error": "The microphone could not be started: \(error.localizedDescription)"])
    }
  }

  private func processMicBuffer(
    _ buffer: AVAudioPCMBuffer,
    targetFormat: AVAudioFormat,
    converter: AVAudioConverter
  ) {
    lock.lock()
    let isPaused = paused
    lock.unlock()
    if isPaused { return }

    let ratio = Self.targetSampleRate / buffer.format.sampleRate
    let outCapacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * ratio)) + 16
    guard let outBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outCapacity) else {
      return
    }

    var consumed = false
    var error: NSError?
    converter.convert(to: outBuffer, error: &error) { _, outStatus in
      if consumed {
        outStatus.pointee = .noDataNow
        return nil
      }
      consumed = true
      outStatus.pointee = .haveData
      return buffer
    }

    if error != nil || outBuffer.frameLength == 0 { return }
    guard let int16Ptr = outBuffer.int16ChannelData?[0] else { return }
    let byteCount = Int(outBuffer.frameLength) * 2
    appendAndEmitPcm(Data(bytes: int16Ptr, count: byteCount))
  }

  @available(macOS 13.0, *)
  private func startSystemAudio(result: @escaping FlutterResult) {
    let pendingStop = stoppingStreamTask
    Task { [weak self] in
      await pendingStop?.value
      guard let self else { return }
      do {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
        guard let display = content.displays.first else {
          await MainActor.run {
            result(["ok": false, "error": "No display found for system audio capture."])
          }
          return
        }
        let myPid = ProcessInfo.processInfo.processIdentifier
        let excludedApps = content.applications.filter { $0.processID == myPid }
        let filter = SCContentFilter(
          display: display,
          excludingApplications: excludedApps,
          exceptingWindows: []
        )

        let config = SCStreamConfiguration()
        config.capturesAudio = true
        config.excludesCurrentProcessAudio = true
        config.sampleRate = Int(Self.targetSampleRate)
        config.channelCount = 1
        config.width = 2
        config.height = 2
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1)

        let delegate = SystemAudioOutput(owner: self)
        let stream = SCStream(filter: filter, configuration: config, delegate: delegate)
        let audioQueue = DispatchQueue(label: "com.ayn.audio.macos.system", qos: .userInteractive)
        try stream.addStreamOutput(delegate, type: .audio, sampleHandlerQueue: audioQueue)
        try await stream.startCapture()

        await MainActor.run {
          self.scStream = stream
          self.scDelegate = delegate
          result(["ok": true, "sampleRate": Int(Self.targetSampleRate)])
        }
      } catch {
        await MainActor.run {
          self.stopCapture()
          result([
            "ok": false,
            "error": "Allow Screen & System Audio Recording for Ayn in System Settings > Privacy & Security, then try again. (\(error.localizedDescription))",
          ])
        }
      }
    }
  }

  private var scDelegate: AnyObject?

  @available(macOS 13.0, *)
  fileprivate func handleSystemSampleBuffer(_ sampleBuffer: CMSampleBuffer) {
    lock.lock()
    let isPaused = paused
    lock.unlock()
    if isPaused { return }

    guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
      let asbdPtr = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc)
    else { return }
    let asbd = asbdPtr.pointee
    let numSamples = CMSampleBufferGetNumSamples(sampleBuffer)
    if numSamples == 0 { return }

    var bufferListSize = 0
    CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
      sampleBuffer,
      bufferListSizeNeededOut: &bufferListSize,
      bufferListOut: nil,
      bufferListSize: 0,
      blockBufferAllocator: nil,
      blockBufferMemoryAllocator: nil,
      flags: 0,
      blockBufferOut: nil
    )

    let rawPtr = UnsafeMutableRawPointer.allocate(
      byteCount: bufferListSize,
      alignment: MemoryLayout<AudioBufferList>.alignment
    )
    defer { rawPtr.deallocate() }
    let ablPtr = rawPtr.assumingMemoryBound(to: AudioBufferList.self)
    var blockBuffer: CMBlockBuffer?
    let status = CMSampleBufferGetAudioBufferListWithRetainedBlockBuffer(
      sampleBuffer,
      bufferListSizeNeededOut: nil,
      bufferListOut: ablPtr,
      bufferListSize: bufferListSize,
      blockBufferAllocator: nil,
      blockBufferMemoryAllocator: nil,
      flags: kCMSampleBufferFlag_AudioBufferList_Assure16ByteAlignment,
      blockBufferOut: &blockBuffer
    )
    guard status == noErr else { return }

    let buffers = UnsafeMutableAudioBufferListPointer(ablPtr)
    guard let first = buffers.first, let data = first.mData else { return }
    let isFloat = (asbd.mFormatFlags & kAudioFormatFlagIsFloat) != 0
    let channels = max(1, Int(asbd.mChannelsPerFrame))

    if isFloat {
      let floatCount = Int(first.mDataByteSize) / MemoryLayout<Float>.size
      let frames = floatCount / channels
      let floats = data.assumingMemoryBound(to: Float.self)
      var out = Data(count: frames * 2)
      out.withUnsafeMutableBytes { outRaw in
        let dst = outRaw.bindMemory(to: Int16.self)
        for i in 0..<frames {
          var sum: Float = 0
          for c in 0..<channels {
            sum += floats[i * channels + c]
          }
          let clamped = max(-1.0, min(1.0, sum / Float(channels)))
          dst[i] = Int16(clamped * 32767.0)
        }
      }
      appendAndEmitPcm(out)
    } else if asbd.mBitsPerChannel == 16 && channels == 1 {
      appendAndEmitPcm(Data(bytes: data, count: Int(first.mDataByteSize)))
    }
  }

  private func appendAndEmitPcm(_ data: Data) {
    var chunks: [Data] = []
    lock.lock()
    pendingBytes.append(data)
    while pendingBytes.count >= Self.chunkBytes {
      chunks.append(pendingBytes.prefix(Self.chunkBytes))
      pendingBytes.removeFirst(Self.chunkBytes)
    }
    lock.unlock()

    for chunk in chunks {
      pcmStream.send(chunk)
    }
  }

  fileprivate func notifyStreamStopped(error: Error?) {
    stopCapture()
    if let error {
      eventStream.send(["type": "error", "message": error.localizedDescription])
    } else {
      eventStream.send(["type": "ended"])
    }
  }

  private func stopCapture() {
    lock.lock()
    activeMode = nil
    paused = false
    pendingBytes.removeAll(keepingCapacity: false)
    lock.unlock()

    if let engine {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
      self.engine = nil
    }
    converter = nil

    if #available(macOS 13.0, *), let stream = scStream as? SCStream {
      scStream = nil
      scDelegate = nil
      stoppingStreamTask = Task {
        try? await stream.stopCapture()
      }
    }
  }

  private func listInputDevices() -> [[String: String]] {
    let types: [AVCaptureDevice.DeviceType]
    if #available(macOS 14.0, *) {
      types = [.microphone, .external]
    } else {
      types = [.builtInMicrophone, .externalUnknown]
    }
    let session = AVCaptureDevice.DiscoverySession(
      deviceTypes: types,
      mediaType: .audio,
      position: .unspecified
    )
    return session.devices.map { ["id": $0.uniqueID, "label": $0.localizedName] }
  }

  private func findAudioDeviceID(uid: String) -> AudioDeviceID? {
    var addr = AudioObjectPropertyAddress(
      mSelector: kAudioHardwarePropertyDevices,
      mScope: kAudioObjectPropertyScopeGlobal,
      mElement: kAudioObjectPropertyElementMain
    )
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size) == noErr else {
      return nil
    }
    let count = Int(size) / MemoryLayout<AudioDeviceID>.size
    var ids = [AudioDeviceID](repeating: 0, count: count)
    guard AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &ids) == noErr else {
      return nil
    }
    for id in ids {
      var uidAddr = AudioObjectPropertyAddress(
        mSelector: kAudioDevicePropertyDeviceUID,
        mScope: kAudioObjectPropertyScopeGlobal,
        mElement: kAudioObjectPropertyElementMain
      )
      var cfUid: CFString?
      var uidSize = UInt32(MemoryLayout<CFString?>.size)
      let status = withUnsafeMutablePointer(to: &cfUid) { ptr in
        AudioObjectGetPropertyData(id, &uidAddr, 0, nil, &uidSize, ptr)
      }
      if status == noErr, let cfUid, (cfUid as String) == uid {
        return id
      }
    }
    return nil
  }
}

@available(macOS 13.0, *)
private final class SystemAudioOutput: NSObject, SCStreamOutput, SCStreamDelegate {
  private weak var owner: AudioCapturePlugin?

  init(owner: AudioCapturePlugin) {
    self.owner = owner
  }

  func stream(
    _ stream: SCStream,
    didOutputSampleBuffer sampleBuffer: CMSampleBuffer,
    of type: SCStreamOutputType
  ) {
    if type == .audio {
      owner?.handleSystemSampleBuffer(sampleBuffer)
    }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    owner?.notifyStreamStopped(error: error)
  }
}

private final class PcmStreamHandler: NSObject, FlutterStreamHandler {
  private var sink: FlutterEventSink?

  func onListen(withArguments arguments: Any?, eventSink events: @escaping FlutterEventSink) -> FlutterError? {
    sink = events
    return nil
  }

  func onCancel(withArguments arguments: Any?) -> FlutterError? {
    sink = nil
    return nil
  }

  func send(_ data: Data) {
    DispatchQueue.main.async { [weak self] in
      self?.sink?(FlutterStandardTypedData(bytes: data))
    }
  }
}

private final class EventStreamHandler: NSObject, FlutterStreamHandler {
  private var sink: FlutterEventSink?

  func onListen(withArguments arguments: Any?, eventSink events: @escaping FlutterEventSink) -> FlutterError? {
    sink = events
    return nil
  }

  func onCancel(withArguments arguments: Any?) -> FlutterError? {
    sink = nil
    return nil
  }

  func send(_ payload: [String: Any]) {
    DispatchQueue.main.async { [weak self] in
      self?.sink?(payload)
    }
  }
}
