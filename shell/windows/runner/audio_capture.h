#ifndef RUNNER_AUDIO_CAPTURE_H_
#define RUNNER_AUDIO_CAPTURE_H_

#include <windows.h>

#include <flutter/binary_messenger.h>
#include <flutter/encodable_value.h>
#include <flutter/event_channel.h>
#include <flutter/method_channel.h>

#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

inline constexpr UINT kMsgAynDrainAudio = WM_APP + 101;

class AudioCapturePlugin {
 public:
  AudioCapturePlugin(HWND hwnd, flutter::BinaryMessenger* messenger);
  ~AudioCapturePlugin();

  void DrainUiEvents();
  void StopCapture();

 private:
  void HandleMethodCall(
      const flutter::MethodCall<flutter::EncodableValue>& call,
      std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>> result);

  struct InitOutcome {
    std::mutex mutex;
    std::condition_variable cv;
    bool ready = false;
    bool ok = false;
    std::string error;
  };

  flutter::EncodableMap StartCapture(const std::string& mode,
                                     const std::string& device_id);
  flutter::EncodableList ListInputDevices();
  void CaptureLoop(std::string mode, std::string device_id,
                   std::shared_ptr<InitOutcome> init_outcome);
  void QueueError(const std::string& message);

  HWND hwnd_;
  std::unique_ptr<flutter::MethodChannel<flutter::EncodableValue>> method_channel_;
  std::unique_ptr<flutter::EventChannel<flutter::EncodableValue>> pcm_channel_;
  std::unique_ptr<flutter::EventChannel<flutter::EncodableValue>> event_channel_;

  std::unique_ptr<flutter::EventSink<flutter::EncodableValue>> pcm_sink_;
  std::unique_ptr<flutter::EventSink<flutter::EncodableValue>> event_sink_;

  std::atomic<bool> running_{false};
  std::atomic<bool> paused_{false};
  std::thread capture_thread_;

  std::mutex queue_mutex_;
  std::deque<std::vector<uint8_t>> pcm_queue_;
  std::deque<std::string> error_queue_;
};

#endif  // RUNNER_AUDIO_CAPTURE_H_
