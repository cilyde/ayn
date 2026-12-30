import 'dart:async';
import 'dart:convert';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';

/// Bridges JavaScript calls from `RecitationController` to native OS audio capture.
class NativeAudioBridge {
  static const _method = MethodChannel('com.ayn.audio/capture');
  static const _pcmEvent = EventChannel('com.ayn.audio/pcm');
  static const _statusEvent = EventChannel('com.ayn.audio/events');

  InAppWebViewController? _controller;
  StreamSubscription<dynamic>? _pcmSub;
  StreamSubscription<dynamic>? _statusSub;
  bool _checkingMic = false;
  bool _disposed = false;
  void Function(Uint8List bytes)? _micCheckSink;

  Map<String, dynamic> capabilities() {
    switch (defaultTargetPlatform) {
      case TargetPlatform.android:
        return {
          'platform': 'android',
          'microphone': true,
          'deviceAudio': true,
          'deviceAudioMode': 'playback-capture',
        };
      case TargetPlatform.iOS:
        return {
          'platform': 'ios',
          'microphone': true,
          'deviceAudio': true,
          'replayKit': true,
          'deviceAudioMode': 'replaykit',
        };
      case TargetPlatform.macOS:
        return {
          'platform': 'macos',
          'microphone': true,
          'deviceAudio': true,
          'deviceAudioMode': 'loopback',
        };
      case TargetPlatform.windows:
        return {
          'platform': 'windows',
          'microphone': true,
          'deviceAudio': true,
          'deviceAudioMode': 'loopback',
        };
      case TargetPlatform.linux:
        return {
          'platform': 'linux',
          'microphone': true,
          'deviceAudio': false,
        };
      case TargetPlatform.fuchsia:
        return {
          'platform': 'unknown',
          'microphone': false,
          'deviceAudio': false,
        };
    }
  }

  UserScript initialCapabilitiesScript() {
    final json = jsonEncode(capabilities());
    return UserScript(
      source: '''
        window.__AYN_NATIVE_SHELL__ = $json;
        window.dispatchEvent(new Event('ayn-native-ready'));
      ''',
      injectionTime: UserScriptInjectionTime.AT_DOCUMENT_START,
    );
  }

  void attach(InAppWebViewController controller) {
    _controller = controller;
    _ensureEventStreams();

    controller.addJavaScriptHandler(
      handlerName: 'aynAudio',
      callback: (args) async {
        final action = args.isNotEmpty ? args[0]?.toString() ?? '' : '';
        final payload = args.length > 1 && args[1] is Map
            ? Map<String, dynamic>.from(args[1] as Map)
            : <String, dynamic>{};
        return _handleAction(action, payload);
      },
    );
  }

  void _ensureEventStreams() {
    _pcmSub ??= _pcmEvent.receiveBroadcastStream().listen(
      (dynamic event) {
        Uint8List? bytes;
        var sampleRate = 16000;
        if (event is Uint8List) {
          bytes = event;
        } else if (event is Map) {
          final raw = event['bytes'];
          if (raw is Uint8List) bytes = raw;
          final sr = event['sampleRate'];
          if (sr is int && sr > 0) sampleRate = sr;
        }
        if (bytes == null || bytes.isEmpty) return;

        if (_checkingMic) {
          _micCheckSink?.call(bytes);
          return;
        }

        final controller = _controller;
        if (controller == null) return;
        final b64 = base64Encode(bytes);
        controller.evaluateJavascript(
          source: "window.__aynNativeAudio?.pushPcm16('$b64',$sampleRate)",
        );
      },
      onError: (Object error) {
        _emitError(error.toString());
      },
    );

    _statusSub ??= _statusEvent.receiveBroadcastStream().listen(
      (dynamic event) {
        if (event is! Map) return;
        final type = event['type']?.toString();
        final message = event['message']?.toString();
        final controller = _controller;
        if (controller == null) return;

        if (type == 'ended') {
          final arg = message != null ? jsonEncode(message) : 'undefined';
          controller.evaluateJavascript(
            source: 'window.__aynNativeAudio?.onEnded($arg)',
          );
        } else if (type == 'error' && message != null) {
          _emitError(message);
        } else if (type == 'capabilities' && event['data'] is Map) {
          final caps = jsonEncode(event['data']);
          controller.evaluateJavascript(
            source: 'window.__aynNativeAudio?.onCapabilities($caps)',
          );
        }
      },
      onError: (_) {},
    );
  }

  void _emitError(String message) {
    final encoded = jsonEncode(message);
    _controller?.evaluateJavascript(
      source: 'window.__aynNativeAudio?.onError($encoded)',
    );
  }

  Future<dynamic> _handleAction(String action, Map<String, dynamic> payload) async {
    switch (action) {
      case 'capabilities':
        return capabilities();
      case 'start':
        final mode = payload['mode']?.toString() ?? 'microphone';
        final deviceId = payload['deviceId']?.toString() ?? '';
        try {
          final result = await _method.invokeMapMethod<String, dynamic>(
            'startCapture',
            {'mode': mode, 'deviceId': deviceId},
          );
          return result ?? {'ok': true, 'sampleRate': 16000};
        } on PlatformException catch (e) {
          return {
            'ok': false,
            'error': e.message ?? 'Audio capture could not start.',
          };
        } on MissingPluginException {
          return {
            'ok': false,
            'error': 'Native audio capture is not available on this platform yet.',
          };
        }
      case 'stop':
        await _safeInvoke('stopCapture');
        return {'ok': true};
      case 'pause':
        await _safeInvoke('pauseCapture');
        return {'ok': true};
      case 'resume':
        await _safeInvoke('resumeCapture');
        return {'ok': true};
      case 'devices':
        try {
          final list = await _method.invokeListMethod<dynamic>('listDevices');
          if (list == null) return <Map<String, String>>[];
          return list
              .whereType<Map>()
              .map(
                (item) => {
                  'id': item['id']?.toString() ?? '',
                  'label': item['label']?.toString() ?? 'Microphone',
                },
              )
              .toList();
        } catch (_) {
          return <Map<String, String>>[];
        }
      case 'checkMic':
        return _runMicCheck(payload['deviceId']?.toString() ?? '');
      default:
        return {'ok': false, 'error': 'Unknown audio action: $action'};
    }
  }

  Future<void> _safeInvoke(String method) async {
    try {
      await _method.invokeMethod<void>(method);
    } catch (_) {}
  }

  Future<Map<String, dynamic>> _runMicCheck(String deviceId) async {
    if (_checkingMic) {
      return {
        'ok': false,
        'peakDb': null,
        'message': 'Microphone check is already running.',
      };
    }
    _checkingMic = true;
    var peak = 0.0;
    _micCheckSink = (Uint8List bytes) {
      final bd = ByteData.sublistView(bytes);
      for (var i = 0; i + 1 < bytes.length; i += 2) {
        final s = bd.getInt16(i, Endian.little).abs() / 32768.0;
        if (s > peak) peak = s;
      }
    };

    try {
      final res = await _method.invokeMapMethod<String, dynamic>(
        'startCapture',
        {'mode': 'microphone', 'deviceId': deviceId},
      );
      if (res == null || res['ok'] != true) {
        return {
          'ok': false,
          'peakDb': null,
          'message':
              res?['error']?.toString() ??
              'The microphone could not be opened.',
        };
      }
      await Future<void>.delayed(const Duration(milliseconds: 3500));
      if (_disposed) {
        return {
          'ok': false,
          'peakDb': null,
          'message': 'Microphone check cancelled.',
        };
      }
      final peakDb = peak > 0 ? 20 * (math.log(peak) / math.ln10) : null;
      if (peakDb == null || peakDb < -50) {
        return {
          'ok': false,
          'peakDb': peakDb,
          'message':
              'No sound reached the app. Check the selected microphone, volume, and privacy settings.',
        };
      }
      return {
        'ok': true,
        'peakDb': peakDb,
        'message':
            'The microphone is working. Peak level ${peakDb.toStringAsFixed(0)} dBFS.',
      };
    } on PlatformException catch (e) {
      return {
        'ok': false,
        'peakDb': null,
        'message': e.message ?? 'The microphone could not be opened.',
      };
    } finally {
      _checkingMic = false;
      _micCheckSink = null;
      await _safeInvoke('stopCapture');
    }
  }

  void dispose() {
    _disposed = true;
    _pcmSub?.cancel();
    _statusSub?.cancel();
    _pcmSub = null;
    _statusSub = null;
    _controller = null;
    _safeInvoke('stopCapture');
  }
}
