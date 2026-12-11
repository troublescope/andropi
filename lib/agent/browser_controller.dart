import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';

/// Viewport presets for the browser tool. The headless WebView is created at
/// the preset size, so screenshots render exactly as laid out there.
const browserViewports = <String, Size>{
  'mobile': Size(390, 844),
  'tablet': Size(768, 1024),
  'desktop': Size(1280, 800),
};

/// One page load in flight, completed by the WebView callbacks.
class _Load {
  bool started = false;
  final completer = Completer<String?>();
}

/// Drives the single headless WebView behind the browser_* agent tools.
///
/// The host (agent/src/browser.ts) sends `browser_request` records; the
/// AgentController dispatches them here and replies with `browser_reply`.
/// Every failure is returned as `{ok: false, error}` — nothing throws.
class BrowserController extends ChangeNotifier {
  BrowserController(this._workspacePath);

  /// Tool workspace; screenshots land in `<workspace>/.andropi/browser/`.
  final String Function() _workspacePath;

  HeadlessInAppWebView? _headless;
  InAppWebViewController? _controller;
  String _viewport = 'mobile';
  bool _visible = false;
  bool _pageLoading = false;
  String? _currentUrl;
  int _scrollY = 0;
  _Load? _load;

  /// Console entries since the page was opened, oldest first.
  final List<Map<String, Object?>> consoleLog = [];
  static const _maxConsole = 500;

  /// Serializes operations so loads and interactions never race.
  Future<void> _queue = Future.value();

  bool get hasPage => _controller != null && _currentUrl != null;
  bool get isVisible => _visible;
  String? get currentUrl => _currentUrl;
  String get viewportName => _viewport;

  /// True while a page is loading; drives the preview's progress bar.
  bool get pageLoading => _pageLoading;

  void _setPageLoading(bool v) {
    if (_pageLoading == v) return;
    _pageLoading = v;
    notifyListeners();
  }
  Size get viewportSize => browserViewports[_viewport] ?? browserViewports['mobile']!;

  void _log(String level, String message) {
    consoleLog.add({'level': level, 'message': message, 'time': DateTime.now().millisecondsSinceEpoch});
    if (consoleLog.length > _maxConsole) consoleLog.removeRange(0, consoleLog.length - _maxConsole);
  }

  // ---------------------------------------------------------------------------
  // Lifecycle

  /// Creates (or recreates) the headless instance at [viewport]. The initial
  /// size is fixed at creation, so a preset change rebuilds the instance and
  /// reloads the current page.
  Future<InAppWebViewController> _ensure({String? viewport}) async {
    final want = viewport ?? _viewport;
    final needSize = _headless != null && browserViewports[want] != viewportSize;
    if (_controller != null && !needSize && want == _viewport) return _controller!;
    await _disposeInstance(clearUrl: false);
    _viewport = want;
    final size = viewportSize;
    final headless = HeadlessInAppWebView(
      initialSize: size,
      initialSettings: InAppWebViewSettings(
        javaScriptEnabled: true,
        useHybridComposition: true,
      ),
      onWebViewCreated: (c) {
        _controller = c;
      },
      onLoadStart: (_, url) {
        _load?.started = true;
        _currentUrl = url?.toString();
        _setPageLoading(true);
      },
      onLoadStop: (_, url) {
        _load?.started = true;
        _setPageLoading(false);
        final l = _load;
        if (l != null && !l.completer.isCompleted) l.completer.complete(url?.toString());
      },
      onReceivedError: (_, request, error) {
        _setPageLoading(false);
        final l = _load;
        if (l != null && !l.completer.isCompleted) {
          l.completer.completeError(BrowserFailure('Failed to load ${request.url}: ${error.description}'));
        }
      },
      onReceivedHttpError: (_, request, error) {
        _log('error', 'HTTP ${error.statusCode} for ${request.url}');
      },
      onConsoleMessage: (_, msg) {
        _log(msg.messageLevel.toString().split('.').last.toLowerCase(), msg.message);
      },
      initialUserScripts: UnmodifiableListView<UserScript>([
        // JS errors that never reach the console handler still land in the
        // buffer, with source and line.
        UserScript(
          source: '''
            window.addEventListener('error', function (e) {
              try {
                console.error('[js error] ' + (e.message || '') +
                  ' @ ' + (e.filename || '') + ':' + (e.lineno || '') + ':' + (e.colno || ''));
              } catch (_) {}
            });
            window.addEventListener('unhandledrejection', function (e) {
              try {
                var r = e.reason;
                console.error('[unhandled rejection] ' + (r && r.stack ? r.stack : String(r)));
              } catch (_) {}
            });
          ''',
          injectionTime: UserScriptInjectionTime.AT_DOCUMENT_START,
        ),
      ]),
    );
    _headless = headless;
    await headless.run();
    for (var i = 0; i < 50 && _controller == null; i++) {
      await Future<void>.delayed(const Duration(milliseconds: 100));
    }
    final c = _controller;
    if (c == null) throw const BrowserFailure('The browser failed to start');
    if (_currentUrl != null) {
      // Console history from before the rebuild is kept; the new page's
      // errors append to it. _loadUrl clears it, so restore afterwards.
      final savedLog = List<Map<String, Object?>>.from(consoleLog);
      await _loadUrl(c, _currentUrl!, timeout: const Duration(seconds: 20));
      if (savedLog.isNotEmpty) {
        consoleLog.insertAll(0, savedLog);
        while (consoleLog.length > _maxConsole) {
          consoleLog.removeAt(0);
        }
      }
      if (_scrollY > 0) {
        await _eval(c, 'window.scrollTo(0, $_scrollY);');
      }
    }
    return c;
  }

  Future<void> _disposeInstance({required bool clearUrl}) async {
    await _headless?.dispose();
    _headless = null;
    _controller = null;
    final l = _load;
    if (l != null && !l.completer.isCompleted) {
      l.completer.completeError(const BrowserFailure('Browser was closed'));
    }
    _load = null;
    if (clearUrl) {
      _currentUrl = null;
      _scrollY = 0;
    }
  }

  /// Disposes the WebView entirely (session change, tool toggled off).
  Future<void> disposeBrowser() async {
    await _run(() async {
      await _disposeInstance(clearUrl: true);
      consoleLog.clear();
      if (_visible) {
        _visible = false;
        notifyListeners();
      }
      return const {'ok': true};
    });
  }

  @override
  void dispose() {
    unawaited(_disposeInstance(clearUrl: true));
    super.dispose();
  }

  // ---------------------------------------------------------------------------
  // Live preview: the visible widget adopts the same native WebView instance
  // (headlessWebViewId), so the user and the agent see one page.

  /// Shows the live preview. The screen renders the widget; this just makes
  /// sure the instance exists. The native WebView is adopted in place.
  void markPreviewVisible() {
    _visible = true;
    notifyListeners();
  }

  void markPreviewHidden() {
    _visible = false;
    notifyListeners();
  }

  /// The visible WebView for the live preview screen. Passing [headlessWebView]
  /// makes the widget adopt the headless session's native view in place
  /// (same page, no reload).
  Widget previewWidget() {
    final headless = _headless;
    return InAppWebView(
      headlessWebView: headless,
      initialSettings: InAppWebViewSettings(javaScriptEnabled: true, useHybridComposition: true),
      onWebViewCreated: (c) {
        _controller = c;
      },
      onLoadStart: (_, url) {
        _load?.started = true;
        _currentUrl = url?.toString();
        _setPageLoading(true);
      },
      onLoadStop: (_, url) {
        _setPageLoading(false);
        final l = _load;
        if (l != null && !l.completer.isCompleted) l.completer.complete(url?.toString());
      },
      onReceivedError: (_, request, error) {
        _setPageLoading(false);
        final l = _load;
        if (l != null && !l.completer.isCompleted) {
          l.completer.completeError(BrowserFailure('Failed to load ${request.url}: ${error.description}'));
        }
      },
      onConsoleMessage: (_, msg) {
        _log(msg.messageLevel.toString().split('.').last.toLowerCase(), msg.message);
      },
    );
  }

  // ---------------------------------------------------------------------------
  // Operations (called from the host bridge, serialized)

  /// Runs [op] after everything queued so far; errors become result maps.
  Future<Map<String, Object?>> _run(Future<Map<String, Object?>> Function() op) async {
    final done = Completer<Map<String, Object?>>();
    _queue = _queue.then((_) async {
      try {
        done.complete(await op());
      } catch (e) {
        done.complete({'ok': false, 'error': _cleanError(e)});
      }
    });
    return done.future;
  }

  String _cleanError(Object e) {
    if (e is BrowserFailure) return e.message;
    final s = e.toString();
    return s.startsWith('Exception: ') ? s.substring(11) : s;
  }

  InAppWebViewController _requireController() {
    final c = _controller;
    if (c == null || _currentUrl == null) {
      throw const BrowserFailure('No page is open. Call browser_open first.');
    }
    return c;
  }

  Future<String?> _loadUrl(InAppWebViewController c, String url, {required Duration timeout}) async {
    final load = _Load();
    _load = load;
    consoleLog.clear();
    await c.loadUrl(urlRequest: URLRequest(url: WebUri(url)));
    return load.completer.future.timeout(timeout, onTimeout: () {
      if (!load.started) throw BrowserFailure('Timed out loading $url');
      return _currentUrl;
    }).whenComplete(() {
      if (identical(_load, load)) _load = null;
    });
  }

  /// JS evaluation that returns null-safe values and surfaces page errors.
  Future<Object?> _eval(InAppWebViewController c, String source) async {
    final result = await c.callAsyncJavaScript(functionBody: source);
    if (result?.error != null) throw BrowserFailure('JS error: ${result!.error}');
    return result?.value;
  }

  Future<Map<String, Object?>> open(String url, String? viewport) =>
      _run(() async {
        // Mobile unless the call names a preset; omitting it never inherits the last choice.
        final vp = browserViewports.containsKey(viewport) ? viewport! : 'mobile';
        final c = await _ensure(viewport: vp);
        final loaded = await _loadUrl(c, url, timeout: const Duration(seconds: 30));
        _currentUrl = loaded ?? url;
        final title = await c.getTitle() ?? '';
        return {
          'ok': true,
          'url': _currentUrl,
          'title': title,
          'viewport': vp,
          'width': viewportSize.width.toInt(),
          'height': viewportSize.height.toInt(),
          'consoleErrors': consoleLog.where((e) => e['level'] == 'error').length,
        };
      });

  Future<Map<String, Object?>> screenshot() => _run(() async {
        final c = _requireController();
        final busy = await _eval(c, 'return document.readyState;');
        if (busy != 'complete') {
          await Future<void>.delayed(const Duration(milliseconds: 350));
        }
        final bytes = await c.takeScreenshot();
        if (bytes == null || bytes.isEmpty) throw const BrowserFailure('Screenshot failed (no image returned)');
        final dir = Directory('${_workspacePath()}/.andropi/browser');
        if (!dir.existsSync()) dir.createSync(recursive: true);
        final stamp = DateTime.now().toIso8601String().replaceAll(RegExp(r'[:.]'), '-');
        final file = File('${dir.path}/screenshot-$stamp.png');
        await file.writeAsBytes(bytes);
        return {
          'ok': true,
          'path': file.path,
          'url': _currentUrl,
          'width': viewportSize.width.toInt(),
          'height': viewportSize.height.toInt(),
          'bytes': bytes.length,
          'base64': base64Encode(bytes),
        };
      });

  Future<Map<String, Object?>> click(String selector) => _run(() async {
        final c = _requireController();
        final r = await _eval(
          c,
          '''
          const el = document.querySelector(${jsonEncode(selector)});
          if (!el) return { found: false };
          el.scrollIntoView({block: 'center'});
          el.click();
          return { found: true, tag: el.tagName.toLowerCase(), text: (el.innerText || el.value || '').slice(0, 120) };
          ''',
        );
        if (r is! Map || r['found'] != true) throw BrowserFailure('Selector not found: $selector');
        await Future<void>.delayed(const Duration(milliseconds: 300));
        return {'ok': true, 'selector': selector, 'tag': r['tag'], 'text': r['text']};
      });

  Future<Map<String, Object?>> type(String selector, String text) => _run(() async {
        final c = _requireController();
        final r = await _eval(
          c,
          '''
          const el = document.querySelector(${jsonEncode(selector)});
          if (!el) return { found: false };
          el.focus();
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, ${jsonEncode(text)}); else el.value = ${jsonEncode(text)};
          el.dispatchEvent(new Event('input', {bubbles: true}));
          el.dispatchEvent(new Event('change', {bubbles: true}));
          return { found: true };
          ''',
        );
        if (r is! Map || r['found'] != true) throw BrowserFailure('Selector not found: $selector');
        await Future<void>.delayed(const Duration(milliseconds: 200));
        return {'ok': true, 'selector': selector};
      });

  /// Scrolls the page to a vertical offset and notes it, so a recreated
  /// instance (see [_ensure]) lands back in the same place.
  Future<Map<String, Object?>> scroll(int y) => _run(() async {
        final target = y.clamp(0, 100000000);
        final actual = await _eval(_requireController(), 'window.scrollTo(0, $target); return window.scrollY;');
        _scrollY = actual is num ? actual.toInt() : target;
        await Future<void>.delayed(const Duration(milliseconds: 250));
        return {'ok': true, 'scrollY': _scrollY};
      });

  Future<Map<String, Object?>> getDom(String? selector) => _run(() async {
        final c = _requireController();
        final sel = selector == null ? 'document.body' : 'document.querySelector(${jsonEncode(selector)})';
        final r = await _eval(
          c,
          '''
          const root = $sel;
          if (!root) return { found: false };
          const clone = root.cloneNode(true);
          clone.querySelectorAll('script,style,noscript,svg').forEach(n => n.remove());
          let html = clone.outerHTML || '';
          if (html.length > 12000) html = html.slice(0, 12000) + '…[truncated]';
          let text = (root.innerText || '').replace(/\\s+/g, ' ').trim();
          if (text.length > 4000) text = text.slice(0, 4000) + '…[truncated]';
          return { found: true, html: html, text: text };
          ''',
        );
        if (r is! Map || r['found'] != true) {
          throw BrowserFailure(selector == null ? 'No content found on the page' : 'Selector not found: $selector');
        }
        return {
          'ok': true,
          'url': _currentUrl,
          'title': await c.getTitle() ?? '',
          'viewport': _viewport,
          'html': r['html'],
          'text': r['text'],
        };
      });

  Future<Map<String, Object?>> evalJs(String js) => _run(() async {
        final c = _requireController();
        final value = await _eval(c, js);
        var text = value == null ? 'undefined' : value is String ? value : jsonEncode(value);
        if (text.length > 12000) text = '${text.substring(0, 12000)}…[truncated]';
        return {'ok': true, 'result': text};
      });

  Future<Map<String, Object?>> consoleOutput() => _run(() async {
        return {
          'ok': true,
          'url': _currentUrl,
          'viewport': _viewport,
          'entries': List<Map<String, Object?>>.from(consoleLog),
        };
      });

  Future<Map<String, Object?>> wait(String selector, int timeoutMs) async {
    final eff = timeoutMs.clamp(100, 30000);
    return _run(() async {
      final c = _requireController();
      final deadline = DateTime.now().add(Duration(milliseconds: eff));
      while (true) {
        final found = await _eval(c, 'return !!document.querySelector(${jsonEncode(selector)});');
        if (found == true) return {'ok': true, 'selector': selector, 'waitedMs': eff - deadline.difference(DateTime.now()).inMilliseconds};
        if (DateTime.now().isAfter(deadline)) throw BrowserFailure('Timed out after ${eff}ms waiting for selector: $selector');
        await Future<void>.delayed(const Duration(milliseconds: 100));
      }
    });
  }

  /// Routes one host `browser_request` to the matching operation.
  Future<Map<String, Object?>> handle(String action, Map<String, dynamic> params) {
    switch (action) {
      case 'open':
        return open(params['url'] as String? ?? '', params['viewport'] as String?);
      case 'screenshot':
        return screenshot();
      case 'click':
        return click(params['selector'] as String? ?? '');
      case 'type':
        return type(params['selector'] as String? ?? '', params['text'] as String? ?? '');
      case 'scroll':
        final y = (params['y'] as num?)?.toInt() ?? 0;
        return scroll(y);
      case 'get_dom':
        return getDom(params['selector'] as String?);
      case 'eval':
        return evalJs(params['js'] as String? ?? '');
      case 'console':
        return consoleOutput();
      case 'wait':
        final t = (params['timeout'] as num?)?.toInt() ?? 10000;
        return wait(params['selector'] as String? ?? '', t);
      default:
        return Future.value({'ok': false, 'error': 'Unknown browser action: $action'});
    }
  }
}

class BrowserFailure implements Exception {
  const BrowserFailure(this.message);
  final String message;
  @override
  String toString() => message;
}
