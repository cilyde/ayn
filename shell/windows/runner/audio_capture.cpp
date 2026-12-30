#include "audio_capture.h"

#include <audioclient.h>
#include <functiondiscoverykeys_devpkey.h>
#include <mmdeviceapi.h>
#include <wrl/client.h>

#include <flutter/event_stream_handler_functions.h>
#include <flutter/standard_method_codec.h>

#include <cstring>

using Microsoft::WRL::ComPtr;

namespace {

constexpr DWORD kTargetSampleRate = 16000;
constexpr size_t kChunkBytes = 1280; // 40 ms @ 16 kHz Int16 mono

std::string WideToUtf8(const wchar_t* wide) {
  if (!wide || !*wide) return "";
  int needed = WideCharToMultiByte(CP_UTF8, 0, wide, -1, nullptr, 0, nullptr, nullptr);
  if (needed <= 1) return "";
  std::string out(static_cast<size_t>(needed - 1), '\0');
  WideCharToMultiByte(CP_UTF8, 0, wide, -1, out.data(), needed, nullptr, nullptr);
  return out;
}

std::wstring Utf8ToWide(const std::string& utf8) {
  if (utf8.empty()) return L"";
  int needed = MultiByteToWideChar(CP_UTF8, 0, utf8.c_str(), -1, nullptr, 0);
  if (needed <= 1) return L"";
  std::wstring out(static_cast<size_t>(needed - 1), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, utf8.c_str(), -1, out.data(), needed);
  return out;
}

}  // namespace

AudioCapturePlugin::AudioCapturePlugin(HWND hwnd,
                                       flutter::BinaryMessenger* messenger)
    : hwnd_(hwnd) {
  method_channel_ =
      std::make_unique<flutter::MethodChannel<flutter::EncodableValue>>(
          messenger, "com.ayn.audio/capture",
          &flutter::StandardMethodCodec::GetInstance());

  method_channel_->SetMethodCallHandler(
      [this](const flutter::MethodCall<flutter::EncodableValue>& call,
             std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>>
                 result) { HandleMethodCall(call, std::move(result)); });

  pcm_channel_ =
      std::make_unique<flutter::EventChannel<flutter::EncodableValue>>(
          messenger, "com.ayn.audio/pcm",
          &flutter::StandardMethodCodec::GetInstance());

  pcm_channel_->SetStreamHandler(
      std::make_unique<flutter::StreamHandlerFunctions<flutter::EncodableValue>>(
          [this](const flutter::EncodableValue*,
                 std::unique_ptr<flutter::EventSink<flutter::EncodableValue>>&&
                     events) {
            pcm_sink_ = std::move(events);
            return nullptr;
          },
          [this](const flutter::EncodableValue*) {
            pcm_sink_.reset();
            return nullptr;
          }));

  event_channel_ =
      std::make_unique<flutter::EventChannel<flutter::EncodableValue>>(
          messenger, "com.ayn.audio/events",
          &flutter::StandardMethodCodec::GetInstance());

  event_channel_->SetStreamHandler(
      std::make_unique<flutter::StreamHandlerFunctions<flutter::EncodableValue>>(
          [this](const flutter::EncodableValue*,
                 std::unique_ptr<flutter::EventSink<flutter::EncodableValue>>&&
                     events) {
            event_sink_ = std::move(events);
            return nullptr;
          },
          [this](const flutter::EncodableValue*) {
            event_sink_.reset();
            return nullptr;
          }));
}

AudioCapturePlugin::~AudioCapturePlugin() { StopCapture(); }

void AudioCapturePlugin::HandleMethodCall(
    const flutter::MethodCall<flutter::EncodableValue>& call,
    std::unique_ptr<flutter::MethodResult<flutter::EncodableValue>> result) {
  const auto& method = call.method_name();
  if (method == "startCapture") {
    std::string mode = "microphone";
    std::string device_id;
    if (const auto* args = std::get_if<flutter::EncodableMap>(call.arguments())) {
      auto m = args->find(flutter::EncodableValue("mode"));
      if (m != args->end()) {
        if (const auto* s = std::get_if<std::string>(&m->second)) mode = *s;
      }
      auto d = args->find(flutter::EncodableValue("deviceId"));
      if (d != args->end()) {
        if (const auto* s = std::get_if<std::string>(&d->second)) device_id = *s;
      }
    }
    result->Success(flutter::EncodableValue(StartCapture(mode, device_id)));
  } else if (method == "stopCapture") {
    StopCapture();
    result->Success();
  } else if (method == "pauseCapture") {
    paused_.store(true);
    result->Success();
  } else if (method == "resumeCapture") {
    paused_.store(false);
    result->Success();
  } else if (method == "listDevices") {
    result->Success(flutter::EncodableValue(ListInputDevices()));
  } else {
    result->NotImplemented();
  }
}

flutter::EncodableMap AudioCapturePlugin::StartCapture(
    const std::string& mode, const std::string& device_id) {
  StopCapture();
  paused_.store(false);
  {
    std::lock_guard<std::mutex> lock(queue_mutex_);
    pcm_queue_.clear();
    error_queue_.clear();
  }
  running_.store(true);
  auto init_outcome = std::make_shared<InitOutcome>();
  capture_thread_ =
      std::thread(&AudioCapturePlugin::CaptureLoop, this, mode, device_id, init_outcome);

  {
    std::unique_lock<std::mutex> lock(init_outcome->mutex);
    init_outcome->cv.wait(lock, [&init_outcome]() { return init_outcome->ready; });
  }

  flutter::EncodableMap res;
  res[flutter::EncodableValue("ok")] = flutter::EncodableValue(init_outcome->ok);
  if (init_outcome->ok) {
    res[flutter::EncodableValue("sampleRate")] =
        flutter::EncodableValue(static_cast<int>(kTargetSampleRate));
  } else {
    StopCapture();
    res[flutter::EncodableValue("error")] =
        flutter::EncodableValue(init_outcome->error);
  }
  return res;
}

void AudioCapturePlugin::StopCapture() {
  running_.store(false);
  if (capture_thread_.joinable()) {
    capture_thread_.join();
  }
  std::lock_guard<std::mutex> lock(queue_mutex_);
  pcm_queue_.clear();
}

void AudioCapturePlugin::QueueError(const std::string& message) {
  {
    std::lock_guard<std::mutex> lock(queue_mutex_);
    error_queue_.push_back(message);
  }
  PostMessage(hwnd_, kMsgAynDrainAudio, 0, 0);
}

void AudioCapturePlugin::DrainUiEvents() {
  std::deque<std::vector<uint8_t>> chunks;
  std::deque<std::string> errors;
  {
    std::lock_guard<std::mutex> lock(queue_mutex_);
    chunks.swap(pcm_queue_);
    errors.swap(error_queue_);
  }
  if (pcm_sink_) {
    for (auto& chunk : chunks) {
      pcm_sink_->Success(flutter::EncodableValue(std::move(chunk)));
    }
  }
  if (event_sink_) {
    for (const auto& msg : errors) {
      flutter::EncodableMap payload;
      payload[flutter::EncodableValue("type")] = flutter::EncodableValue("error");
      payload[flutter::EncodableValue("message")] = flutter::EncodableValue(msg);
      event_sink_->Success(flutter::EncodableValue(payload));
    }
  }
}

void AudioCapturePlugin::CaptureLoop(std::string mode, std::string device_id,
                                     std::shared_ptr<InitOutcome> init_outcome) {
  auto signal_init = [&init_outcome](bool ok, const std::string& error) {
    {
      std::lock_guard<std::mutex> lock(init_outcome->mutex);
      if (init_outcome->ready) return;
      init_outcome->ok = ok;
      init_outcome->error = error;
      init_outcome->ready = true;
    }
    init_outcome->cv.notify_all();
  };

  HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
  bool com_init = SUCCEEDED(hr);

  ComPtr<IMMDeviceEnumerator> enumerator;
  hr = CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL,
                        IID_PPV_ARGS(&enumerator));
  if (FAILED(hr)) {
    signal_init(false, "Windows audio enumerator could not start.");
    if (com_init) CoUninitialize();
    return;
  }

  ComPtr<IMMDevice> device;
  const bool loopback = (mode == "device");
  if (loopback) {
    hr = enumerator->GetDefaultAudioEndpoint(eRender, eConsole, &device);
  } else if (!device_id.empty()) {
    hr = enumerator->GetDevice(Utf8ToWide(device_id).c_str(), &device);
  } else {
    hr = enumerator->GetDefaultAudioEndpoint(eCapture, eConsole, &device);
  }

  if (FAILED(hr) || !device) {
    signal_init(false, loopback ? "No active playback audio device was found."
                                : "No microphone device was found.");
    if (com_init) CoUninitialize();
    return;
  }

  ComPtr<IAudioClient> client;
  hr = device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr,
                        reinterpret_cast<void**>(client.GetAddressOf()));
  if (FAILED(hr) || !client) {
    signal_init(false, "Could not open the Windows audio endpoint.");
    if (com_init) CoUninitialize();
    return;
  }

  WAVEFORMATEX fmt{};
  fmt.wFormatTag = WAVE_FORMAT_PCM;
  fmt.nChannels = 1;
  fmt.nSamplesPerSec = kTargetSampleRate;
  fmt.wBitsPerSample = 16;
  fmt.nBlockAlign = 2;
  fmt.nAvgBytesPerSec = kTargetSampleRate * 2;
  fmt.cbSize = 0;

  DWORD flags = AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
  if (loopback) flags |= AUDCLNT_STREAMFLAGS_LOOPBACK;

  hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 1000000, 0, &fmt,
                          nullptr);
  if (FAILED(hr)) {
    signal_init(false, loopback ? "Could not initialize Windows loopback audio."
                                : "Could not initialize Windows microphone capture.");
    if (com_init) CoUninitialize();
    return;
  }

  ComPtr<IAudioCaptureClient> capture;
  hr = client->GetService(IID_PPV_ARGS(&capture));
  if (FAILED(hr) || !capture) {
    signal_init(false, "Could not acquire Windows audio capture client.");
    if (com_init) CoUninitialize();
    return;
  }

  hr = client->Start();
  if (FAILED(hr)) {
    signal_init(false, "Windows audio capture failed to start.");
    if (com_init) CoUninitialize();
    return;
  }

  signal_init(true, "");

  std::vector<uint8_t> pending;
  pending.reserve(kChunkBytes * 2);

  while (running_.load()) {
    UINT32 packet_frames = 0;
    hr = capture->GetNextPacketSize(&packet_frames);
    if (FAILED(hr)) {
      QueueError("Audio device disconnected.");
      break;
    }

    if (packet_frames == 0) {
      Sleep(10);
      continue;
    }

    while (packet_frames > 0 && running_.load()) {
      BYTE* data = nullptr;
      UINT32 num_frames = 0;
      DWORD buf_flags = 0;
      hr = capture->GetBuffer(&data, &num_frames, &buf_flags, nullptr, nullptr);
      if (FAILED(hr)) break;

      if (!paused_.load() && num_frames > 0) {
        const size_t bytes = static_cast<size_t>(num_frames) * 2;
        if (buf_flags & AUDCLNT_BUFFERFLAGS_SILENT) {
          pending.insert(pending.end(), bytes, 0);
        } else if (data != nullptr) {
          pending.insert(pending.end(), data, data + bytes);
        }
        while (pending.size() >= kChunkBytes) {
          std::vector<uint8_t> chunk(pending.begin(),
                                     pending.begin() + kChunkBytes);
          pending.erase(pending.begin(), pending.begin() + kChunkBytes);
          {
            std::lock_guard<std::mutex> lock(queue_mutex_);
            pcm_queue_.push_back(std::move(chunk));
          }
          PostMessage(hwnd_, kMsgAynDrainAudio, 0, 0);
        }
      }

      capture->ReleaseBuffer(num_frames);
      hr = capture->GetNextPacketSize(&packet_frames);
      if (FAILED(hr)) break;
    }
  }

  client->Stop();
  if (com_init) CoUninitialize();
}

flutter::EncodableList AudioCapturePlugin::ListInputDevices() {
  flutter::EncodableList list;
  HRESULT hr = CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED);
  bool com_init = SUCCEEDED(hr);

  ComPtr<IMMDeviceEnumerator> enumerator;
  if (SUCCEEDED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr,
                                 CLSCTX_ALL, IID_PPV_ARGS(&enumerator)))) {
    ComPtr<IMMDeviceCollection> collection;
    if (SUCCEEDED(enumerator->EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE,
                                                 &collection))) {
      UINT count = 0;
      collection->GetCount(&count);
      for (UINT i = 0; i < count; ++i) {
        ComPtr<IMMDevice> dev;
        if (FAILED(collection->Item(i, &dev))) continue;
        LPWSTR raw_id = nullptr;
        if (FAILED(dev->GetId(&raw_id)) || !raw_id) continue;
        std::string id = WideToUtf8(raw_id);
        CoTaskMemFree(raw_id);

        std::string label = "Microphone";
        ComPtr<IPropertyStore> props;
        if (SUCCEEDED(dev->OpenPropertyStore(STGM_READ, &props))) {
          PROPVARIANT var;
          PropVariantInit(&var);
          if (SUCCEEDED(props->GetValue(PKEY_Device_FriendlyName, &var)) &&
              var.vt == VT_LPWSTR && var.pwszVal) {
            label = WideToUtf8(var.pwszVal);
          }
          PropVariantClear(&var);
        }
        flutter::EncodableMap entry;
        entry[flutter::EncodableValue("id")] = flutter::EncodableValue(id);
        entry[flutter::EncodableValue("label")] =
            flutter::EncodableValue(label);
        list.push_back(flutter::EncodableValue(entry));
      }
    }
  }

  if (com_init) CoUninitialize();
  return list;
}
