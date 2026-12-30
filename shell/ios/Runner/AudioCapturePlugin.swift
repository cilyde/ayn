import AVFoundation
import Flutter
import ReplayKit
import UIKit

public final class AudioCapturePlugin: NSObject, FlutterPlugin {
  private static let targetSampleRate: Double = 16000
  private static let chunkBytes = 1280 // 40 ms @ 16 kHz Int16 mono
  private static let appGroupId = "group.com.ayn.aynShell"
  private static let broadcastExtensionId = "com.ayn.aynShell.BroadcastExtension"
  private static let socketFileName = "ayn-replaykit.sock"

  private let pcmStream = PcmStreamHandler()
  private let eventStream = EventStreamHandler()

  private let lock = NSLock()
  private var engine: AVAudioEngine?
  private var activeMode: String?
  private var paused = false
  private var pendingBytes = Data()

  // ReplayKit App Group socket state
  private var listenFd: Int32 = -1
  private var clientFd: Int32 = -1
  private var acceptSource: DispatchSourceRead?
  private var readSource: DispatchSourceRead?
  private var broadcastTimeout: DispatchWorkItem?
  private var pendingStartResult: FlutterResult?

  public static func register(with registrar: FlutterPluginRegistrar) {
    let channel = FlutterMethodChannel(
      name: "com.ayn.audio/capture",
      binaryMessenger: registrar.messenger()
    )
    let instance = AudioCapturePlugin()
    registrar.addMethodCallDelegate(instance, channel: channel)

    let pcmChannel = FlutterEventChannel(
      name: "com.ayn.audio/pcm",
      binaryMessenger: registrar.messenger()
    )
    pcmChannel.setStreamHandler(instance.pcmStream)

    let eventChannel = FlutterEventChannel(
      name: "com.ayn.audio/events",
      binaryMessenger: registrar.messenger()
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
      startReplayKitDeviceAudio(result: result)
      return
    }

    requestMicPermission { [weak self] granted in
      guard let self else { return }
      if !granted {
        result([
          "ok": false,
          "error": "Microphone access is blocked. Allow it in iPhone Settings > Ayn.",
        ])
        return
      }
      self.startMicrophone(deviceId: deviceId, result: result)
    }
  }

  private func requestMicPermission(_ completion: @escaping (Bool) -> Void) {
    if #available(iOS 17.0, *) {
      AVAudioApplication.requestRecordPermission { granted in
        DispatchQueue.main.async { completion(granted) }
      }
    } else {
      AVAudioSession.sharedInstance().requestRecordPermission { granted in
        DispatchQueue.main.async { completion(granted) }
      }
    }
  }

  private func startMicrophone(deviceId: String, result: @escaping FlutterResult) {
    let session = AVAudioSession.sharedInstance()
    do {
      // `.mixWithOthers` ensures audio playing from other apps on the iPhone
      // continues playing while Ayn listens through the microphone.
      try session.setCategory(
        .playAndRecord,
        mode: .measurement,
        options: [.mixWithOthers, .defaultToSpeaker, .allowBluetoothA2DP]
      )
      if !deviceId.isEmpty,
        let port = session.availableInputs?.first(where: { $0.uid == deviceId })
      {
        try session.setPreferredInput(port)
      }
      try session.setActive(true, options: [])
    } catch {
      result([
        "ok": false,
        "error": "Could not configure the iPhone audio session: \(error.localizedDescription)",
      ])
      return
    }

    let engine = AVAudioEngine()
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
      result(["ok": false, "error": "Could not configure the iPhone microphone format."])
      return
    }

    self.engine = engine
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
      result([
        "ok": false,
        "error": "The microphone could not be started: \(error.localizedDescription)",
      ])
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
    appendAndEmitPcm(Data(bytes: int16Ptr, count: Int(outBuffer.frameLength) * 2))
  }

  // MARK: - ReplayKit Device Audio (via App Group socket)

  private func startReplayKitDeviceAudio(result: @escaping FlutterResult) {
    guard let groupURL = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: Self.appGroupId
    ) else {
      result([
        "ok": false,
        "error":
          "Enable App Group (\(Self.appGroupId)) in Xcode Signing & Capabilities for device audio with headphones, or use 'Listen via mic' when playing out loud.",
      ])
      return
    }

    let socketPath = groupURL.appendingPathComponent(Self.socketFileName).path
    guard startUnixSocketServer(at: socketPath) else {
      result(["ok": false, "error": "Could not prepare the iOS ReplayKit audio channel."])
      return
    }

    pendingStartResult = result
    let timeout = DispatchWorkItem { [weak self] in
      guard let self, let pending = self.pendingStartResult else { return }
      self.pendingStartResult = nil
      self.stopCapture()
      pending([
        "ok": false,
        "error": "Screen broadcast was not started. Tap Start Broadcast to listen to device audio.",
      ])
    }
    broadcastTimeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 25, execute: timeout)

    presentBroadcastPicker()
  }

  private func presentBroadcastPicker() {
    DispatchQueue.main.async {
      let picker = RPSystemBroadcastPickerView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
      picker.preferredExtension = Self.broadcastExtensionId
      picker.showsMicrophoneButton = false
      for subview in picker.subviews {
        if let button = subview as? UIButton {
          button.sendActions(for: .allTouchEvents)
          break
        }
      }
    }
  }

  private func startUnixSocketServer(at path: String) -> Bool {
    unlink(path)
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return false }

    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = path.utf8CString
    guard pathBytes.count <= MemoryLayout.size(ofValue: addr.sun_path) else {
      close(fd)
      return false
    }
    withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
      ptr.withMemoryRebound(to: CChar.self, capacity: pathBytes.count) { dst in
        for i in 0..<pathBytes.count {
          dst[i] = pathBytes[i]
        }
      }
    }

    let addrLen = socklen_t(MemoryLayout<sockaddr_un>.size)
    let bindRes = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
        bind(fd, sa, addrLen)
      }
    }
    guard bindRes == 0, listen(fd, 2) == 0 else {
      close(fd)
      return false
    }

    listenFd = fd
    let queue = DispatchQueue(label: "com.ayn.audio.ios.replaykit", qos: .userInteractive)
    let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: queue)
    source.setEventHandler { [weak self] in
      self?.acceptReplayKitClient()
    }
    source.setCancelHandler { [weak self] in
      if let lfd = self?.listenFd, lfd >= 0 {
        close(lfd)
        self?.listenFd = -1
      }
    }
    acceptSource = source
    source.resume()
    return true
  }

  private func acceptReplayKitClient() {
    lock.lock()
    let lfd = listenFd
    lock.unlock()
    guard lfd >= 0 else { return }
    let accepted = accept(lfd, nil, nil)
    guard accepted >= 0 else { return }

    lock.lock()
    let oldReadSource = readSource
    readSource = nil
    clientFd = accepted
    lock.unlock()
    oldReadSource?.cancel()

    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      self.broadcastTimeout?.cancel()
      self.broadcastTimeout = nil
      if let pending = self.pendingStartResult {
        self.pendingStartResult = nil
        pending(["ok": true, "sampleRate": Int(Self.targetSampleRate)])
      }
    }

    let queue = DispatchQueue(label: "com.ayn.audio.ios.replaykit.read", qos: .userInteractive)
    let reader = DispatchSource.makeReadSource(fileDescriptor: accepted, queue: queue)
    reader.setEventHandler { [weak self] in
      guard let self else { return }
      var buf = [UInt8](repeating: 0, count: 4096)
      let n = read(accepted, &buf, buf.count)
      if n <= 0 {
        self.handleReplayKitDisconnected()
        return
      }
      self.lock.lock()
      let isPaused = self.paused
      self.lock.unlock()
      if !isPaused {
        self.appendAndEmitPcm(Data(buf[0..<n]))
      }
    }
    reader.setCancelHandler { [weak self] in
      close(accepted)
      guard let self else { return }
      self.lock.lock()
      if self.clientFd == accepted {
        self.clientFd = -1
      }
      self.lock.unlock()
    }
    lock.lock()
    readSource = reader
    lock.unlock()
    reader.resume()
  }

  private func handleReplayKitDisconnected() {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      if self.activeMode == "device" {
        self.stopCapture()
        self.eventStream.send(["type": "ended"])
      }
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

  private func stopCapture() {
    lock.lock()
    activeMode = nil
    paused = false
    pendingBytes.removeAll(keepingCapacity: false)
    lock.unlock()

    broadcastTimeout?.cancel()
    broadcastTimeout = nil
    if let pending = pendingStartResult {
      pendingStartResult = nil
      pending(["ok": false, "error": "Capture stopped."])
    }

    if let engine {
      engine.inputNode.removeTap(onBus: 0)
      engine.stop()
      self.engine = nil
    }
    try? AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])

    lock.lock()
    let currentReadSource = readSource
    readSource = nil
    let currentAcceptSource = acceptSource
    acceptSource = nil
    lock.unlock()

    currentReadSource?.cancel()
    currentAcceptSource?.cancel()
  }

  private func listInputDevices() -> [[String: String]] {
    let inputs = AVAudioSession.sharedInstance().availableInputs ?? []
    return inputs.map { ["id": $0.uid, "label": $0.portName] }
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
