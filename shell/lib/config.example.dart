/// Configuration for the Ayn Flutter WebView shell.
///
/// Copy this file to `shell/lib/config.dart` and set your own deployment URL,
/// or override at build/run time with:
/// `flutter run --dart-define=AYN_URL=https://your-domain.com`
const String kDefaultAppUrl = String.fromEnvironment(
  'AYN_URL',
  defaultValue: '',
);
