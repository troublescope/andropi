import 'dart:async';

import 'package:flutter/material.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../agent/browser_controller.dart';
import 'i18n.dart';
import 'theme.dart';

/// The agent's browser page, shown live while it drives it. The widget
/// adopts the headless session's native WebView, so this is the same page
/// `browser_*` tools act on — not a second copy.
class BrowserPreviewScreen extends StatefulWidget {
  const BrowserPreviewScreen({super.key, required this.browser, this.title});

  final BrowserController browser;

  /// Page title/URL shown in the app bar; falls back to the browser state.
  final String? title;

  static Future<void> open(BuildContext context, BrowserController browser) =>
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => BrowserPreviewScreen(browser: browser)));

  @override
  State<BrowserPreviewScreen> createState() => _BrowserPreviewScreenState();
}

class _BrowserPreviewScreenState extends State<BrowserPreviewScreen> {
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    widget.browser.markPreviewVisible();
    // The URL/title can change under the agent; refresh the app bar gently.
    _poll = Timer.periodic(const Duration(seconds: 2), (_) {
      if (mounted) setState(() {});
    });
  }

  @override
  void dispose() {
    _poll?.cancel();
    widget.browser.markPreviewHidden();
    super.dispose();
  }

  void _reload() {
    widget.browser.open(widget.browser.currentUrl ?? '', widget.browser.viewportName);
  }

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final b = widget.browser;
    final url = b.currentUrl;
    final label = widget.title ?? (url == null ? tr('Browser') : Uri.tryParse(url)?.host ?? url);
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Row(
          children: [
            Flexible(child: Text(label, overflow: TextOverflow.ellipsis)),
            const SizedBox(width: 10),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(99),
                border: Border.all(color: p.success.withValues(alpha: 0.5)),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(
                    width: 6,
                    height: 6,
                    decoration: const BoxDecoration(color: Color(0xFF30A46C), shape: BoxShape.circle),
                  ),
                  const SizedBox(width: 5),
                  Text(tr('Live'), style: TextStyle(fontSize: 11, color: p.success)),
                ],
              ),
            ),
          ],
        ),
        actions: [
          IconButton(tooltip: tr('Reload'), icon: const Icon(LucideIcons.refreshCw, size: 20), onPressed: _reload),
          const SizedBox(width: 4),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(2),
          child: b.pageLoading
              ? LinearProgressIndicator(minHeight: 2, color: p.muted, backgroundColor: p.border)
              : Divider(height: 2, thickness: 1, color: p.border),
        ),
      ),
      body: b.hasPage || b.currentUrl != null
          ? b.previewWidget()
          : Center(
              child: Padding(
                padding: const EdgeInsets.all(24),
                child: Text(
                  tr('No page is open yet. Ask the agent to open one with browser_open.'),
                  style: Theme.of(context).textTheme.bodyMedium?.copyWith(color: p.muted),
                  textAlign: TextAlign.center,
                ),
              ),
            ),
    );
  }
}
