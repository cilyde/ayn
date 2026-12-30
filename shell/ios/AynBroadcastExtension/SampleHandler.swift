import AVFoundation
import CoreMedia
import ReplayKit

final class SampleHandler: RPBroadcastSampleHandler {
  private static let appGroupId = "group.com.ayn.aynShell"
  private static let socketFileName = "ayn-replaykit.sock"
  private static let targetSampleRate: Double = 16000

  private var socketFd: Int32 = -1
  private var converter: AVAudioConverter?
  private var sourceFormat: AVAudioFormat?
  private var targetFormat = AVAudioFormat(
    commonFormat: .pcmFormatInt16,
    sampleRate: SampleHandler.targetSampleRate,
    channels: 1,
    interleaved: true
  )!

  override func broadcastStarted(withSetupInfo setupInfo: [String: NSObject]?) {
    connectSocket()
  }

  override func broadcastPaused() {}

  override func broadcastResumed() {}

  override func broadcastFinished() {
    closeSocket()
  }

  override func processSampleBuffer(
    _ sampleBuffer: CMSampleBuffer,
    with sampleBufferType: RPSampleBufferType
  ) {
    // Capture only internal app/device audio; ignore video frames and mic.
    guard sampleBufferType == .audioApp else { return }
    if socketFd < 0 { connectSocket() }
    guard socketFd >= 0 else { return }

    guard let formatDesc = CMSampleBufferGetFormatDescription(sampleBuffer),
      let asbd = CMAudioFormatDescriptionGetStreamBasicDescription(formatDesc)
    else { return }

    let numSamples = CMSampleBufferGetNumSamples(sampleBuffer)
    if numSamples == 0 { return }

    if sourceFormat == nil || sourceFormat?.streamDescription.pointee.mSampleRate != asbd.pointee.mSampleRate
      || sourceFormat?.streamDescription.pointee.mChannelsPerFrame != asbd.pointee.mChannelsPerFrame
    {
      if let fmt = AVAudioFormat(streamDescription: asbd) {
        sourceFormat = fmt
        converter = AVAudioConverter(from: fmt, to: targetFormat)
      }
    }
    guard let sourceFormat, let converter else { return }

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

    guard let inBuffer = AVAudioPCMBuffer(
      pcmFormat: sourceFormat,
      bufferListNoCopy: ablPtr,
      deallocator: nil
    ) else { return }

    let ratio = Self.targetSampleRate / sourceFormat.sampleRate
    let outCapacity = AVAudioFrameCount(ceil(Double(inBuffer.frameLength) * ratio)) + 16
    guard let outBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outCapacity) else {
      return
    }

    var consumed = false
    var err: NSError?
    converter.convert(to: outBuffer, error: &err) { _, outStatus in
      if consumed {
        outStatus.pointee = .noDataNow
        return nil
      }
      consumed = true
      outStatus.pointee = .haveData
      return inBuffer
    }
    guard err == nil, outBuffer.frameLength > 0, let int16Ptr = outBuffer.int16ChannelData?[0] else {
      return
    }

    let byteCount = Int(outBuffer.frameLength) * 2
    let sent = send(socketFd, int16Ptr, byteCount, 0)
    if sent < 0 {
      closeSocket()
    }
  }

  private func connectSocket() {
    guard let groupURL = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: Self.appGroupId
    ) else { return }
    let path = groupURL.appendingPathComponent(Self.socketFileName).path

    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { return }

    var noSigPipe: Int32 = 1
    _ = setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = path.utf8CString
    guard pathBytes.count <= MemoryLayout.size(ofValue: addr.sun_path) else {
      close(fd)
      return
    }
    withUnsafeMutablePointer(to: &addr.sun_path) { ptr in
      ptr.withMemoryRebound(to: CChar.self, capacity: pathBytes.count) { dst in
        for i in 0..<pathBytes.count {
          dst[i] = pathBytes[i]
        }
      }
    }

    let res = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sa in
        connect(fd, sa, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    if res == 0 {
      socketFd = fd
    } else {
      close(fd)
    }
  }

  private func closeSocket() {
    if socketFd >= 0 {
      close(socketFd)
      socketFd = -1
    }
  }
}
