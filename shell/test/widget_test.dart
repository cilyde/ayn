import 'package:flutter/foundation.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:ayn_shell/audio_bridge.dart';

void main() {
  test('NativeAudioBridge reports capabilities per platform', () {
    final bridge = NativeAudioBridge();
    debugDefaultTargetPlatformOverride = TargetPlatform.iOS;
    expect(bridge.capabilities()['platform'], 'ios');
    expect(bridge.capabilities()['deviceAudio'], true);

    debugDefaultTargetPlatformOverride = TargetPlatform.android;
    expect(bridge.capabilities()['platform'], 'android');
    expect(bridge.capabilities()['deviceAudioMode'], 'playback-capture');

    debugDefaultTargetPlatformOverride = TargetPlatform.macOS;
    expect(bridge.capabilities()['platform'], 'macos');
    expect(bridge.capabilities()['deviceAudioMode'], 'loopback');

    debugDefaultTargetPlatformOverride = TargetPlatform.windows;
    expect(bridge.capabilities()['platform'], 'windows');
    expect(bridge.capabilities()['deviceAudioMode'], 'loopback');

    debugDefaultTargetPlatformOverride = null;
  });
}
