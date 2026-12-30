import 'dart:collection';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';

import 'audio_bridge.dart';
import 'config.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  if (!kIsWeb && kDebugMode && defaultTargetPlatform == TargetPlatform.android) {
    await InAppWebViewController.setWebContentsDebuggingEnabled(true);
  }
  runApp(const AynShellApp());
}

class AynShellApp extends StatelessWidget {
  const AynShellApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Ayn',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF0B5A43),
          surface: const Color(0xFFF8F4E8),
        ),
      ),
      darkTheme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF8FD3B3),
          brightness: Brightness.dark,
          surface: const Color(0xFF0A1813),
        ),
      ),
      home: const AynWebShellPage(),
    );
  }
}

class AynWebShellPage extends StatefulWidget {
  const AynWebShellPage({super.key});

  @override
  State<AynWebShellPage> createState() => _AynWebShellPageState();
}

class _AynWebShellPageState extends State<AynWebShellPage> {
  final NativeAudioBridge _bridge = NativeAudioBridge();
  InAppWebViewController? _controller;
  String _currentUrl = kDefaultAppUrl;
  String? _loadError;
  double _progress = 0;
  double _lastSafeTop = -1;
  double _lastSafeBottom = -1;

  Future<void> _syncSafeInsets(EdgeInsets padding) async {
    final controller = _controller;
    if (controller == null) return;
    final top = padding.top;
    final bottom = padding.bottom;
    _lastSafeTop = top;
    _lastSafeBottom = bottom;
    await controller.evaluateJavascript(
      source: '''
        document.documentElement.style.setProperty('--ayn-safe-top', '${top.toStringAsFixed(1)}px');
        document.documentElement.style.setProperty('--ayn-safe-bottom', '${bottom.toStringAsFixed(1)}px');
      ''',
    );
  }

  @override
  void dispose() {
    _bridge.dispose();
    super.dispose();
  }

  Future<void> _promptForUrl() async {
    final textController = TextEditingController(text: _currentUrl);
    final next = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Ayn server URL'),
        content: TextField(
          controller: textController,
          autofocus: true,
          keyboardType: TextInputType.url,
          decoration: const InputDecoration(
            hintText: 'http://192.168.1.10:3000 or https://...',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(ctx, textController.text.trim()),
            child: const Text('Open'),
          ),
        ],
      ),
    );
    if (next == null || next.isEmpty) return;
    setState(() {
      _currentUrl = next;
      _loadError = null;
    });
    await _controller?.loadUrl(
      urlRequest: URLRequest(url: WebUri(next)),
    );
  }

  @override
  Widget build(BuildContext context) {
    final padding = MediaQuery.paddingOf(context);
    if (_controller != null &&
        (padding.top != _lastSafeTop || padding.bottom != _lastSafeBottom)) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) _syncSafeInsets(padding);
      });
    }
    return Scaffold(
      body: Stack(
        children: [
          InAppWebView(
            initialUrlRequest: URLRequest(url: WebUri(_currentUrl)),
            initialUserScripts: UnmodifiableListView<UserScript>([
              _bridge.initialCapabilitiesScript(),
            ]),
            initialSettings: InAppWebViewSettings(
              javaScriptEnabled: true,
              mediaPlaybackRequiresUserGesture: false,
              allowsInlineMediaPlayback: true,
              supportZoom: false,
              allowsBackForwardNavigationGestures: false,
              transparentBackground: true,
              disallowOverScroll: true,
            ),
            onWebViewCreated: (controller) {
              _controller = controller;
              _bridge.attach(controller);
            },
            onProgressChanged: (_, progress) {
              setState(() => _progress = progress / 100);
            },
            onLoadStart: (_, _) {
              if (_loadError != null) setState(() => _loadError = null);
            },
            onLoadStop: (_, _) {
              _syncSafeInsets(MediaQuery.paddingOf(context));
            },
            onReceivedError: (_, request, error) {
              if (request.isForMainFrame ?? true) {
                setState(() => _loadError = error.description);
              }
            },
            onPermissionRequest: (_, request) async {
              return PermissionResponse(
                resources: request.resources,
                action: PermissionResponseAction.GRANT,
              );
            },
          ),
          if (_progress > 0 && _progress < 1)
            Positioned(
              top: 0,
              left: 0,
              right: 0,
              child: SafeArea(
                bottom: false,
                child: LinearProgressIndicator(value: _progress, minHeight: 2),
              ),
            ),
          if (_loadError != null)
            Positioned.fill(
              child: Material(
                color: Theme.of(context).colorScheme.surface,
                child: SafeArea(
                  child: Center(
                    child: Padding(
                      padding: const EdgeInsets.all(24),
                      child: ConstrainedBox(
                        constraints: const BoxConstraints(maxWidth: 420),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          children: [
                            Text(
                              'Could not reach Ayn',
                              style: Theme.of(context).textTheme.headlineSmall,
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 8),
                            Text(
                              '$_currentUrl\n($_loadError)',
                              style: Theme.of(context).textTheme.bodyMedium,
                              textAlign: TextAlign.center,
                            ),
                            const SizedBox(height: 20),
                            Wrap(
                              spacing: 12,
                              runSpacing: 12,
                              alignment: WrapAlignment.center,
                              children: [
                                FilledButton(
                                  onPressed: () {
                                    setState(() => _loadError = null);
                                    _controller?.reload();
                                  },
                                  child: const Text('Try again'),
                                ),
                                if (kDebugMode)
                                  OutlinedButton(
                                    onPressed: _promptForUrl,
                                    child: const Text('Change URL'),
                                  ),
                              ],
                            ),
                          ],
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            ),
        ],
      ),
    );
  }
}
