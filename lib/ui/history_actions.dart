import 'package:flutter/material.dart';

import '../agent/agent_controller.dart';
import '../agent/models.dart';
import 'i18n.dart';
import 'theme.dart';

/// "Clear all history" and single-chat deletion: the confirmation dialogs and
/// the run-then-report flow, shared by the Chats tab, the drawer and Settings.

/// Asks before clearing everything. True when the user confirmed; Cancel is
/// the default action and tapping outside cancels too.
Future<bool> confirmClearHistory(BuildContext context) async {
  final text = Theme.of(context).textTheme;
  final ok = await showDialog<bool>(
    context: context,
    builder: (context) {
      final danger = context.palette.danger;
      return AlertDialog(
        title: Text(tr('Clear all history?')),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(tr('This will permanently delete all your chats. Project files are not affected.')),
            const SizedBox(height: 8),
            Text(
              tr(
                'Quick chats and chats in every project, browser screenshots and checkpoints are removed. '
                'Settings, API keys, skills and MCP servers are kept.',
              ),
              style: text.bodySmall,
            ),
          ],
        ),
        actions: [
          TextButton(autofocus: true, onPressed: () => Navigator.pop(context, false), child: Text(tr('Cancel'))),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            style: TextButton.styleFrom(foregroundColor: danger),
            child: Text(tr('Clear all')),
          ),
        ],
      );
    },
  );
  return ok == true;
}

/// Confirms, clears, reports, and leaves any open chat for a fresh one.
Future<void> clearAllHistory(BuildContext context, AgentController agent) async {
  if (!await confirmClearHistory(context)) return;
  if (!context.mounted) return;
  final messenger = ScaffoldMessenger.of(context);
  final nav = Navigator.of(context, rootNavigator: true);
  // Progress while the host stops the turn and deletes; nothing else is tappable.
  showDialog<void>(
    context: context,
    barrierDismissible: false,
    builder: (context) => AlertDialog(
      content: Row(
        children: [
          const SizedBox.square(dimension: 20, child: CircularProgressIndicator(strokeWidth: 2)),
          const SizedBox(width: 16),
          Expanded(child: Text(tr('Clearing…'))),
        ],
      ),
    ),
  );
  Map<String, dynamic>? result;
  Object? failure;
  try {
    result = await agent.clearHistory();
  } catch (e) {
    failure = e;
  }
  nav.pop();
  if (!context.mounted) return;
  // Any open chat (and this page, when started from Settings) gives way to the fresh one.
  nav.popUntil((r) => r.isFirst);
  final r = result;
  if (r == null) {
    messenger.showSnackBar(SnackBar(content: Text('$failure')));
    return;
  }
  final errors = (r['errors'] as List? ?? const []).cast<String>();
  messenger.showSnackBar(
    SnackBar(
      content: Text(
        errors.isEmpty
            ? tr('History cleared')
            : trArgs('History cleared with {n} problem(s): {first}', {'n': errors.length, 'first': errors.first}),
      ),
    ),
  );
}

/// Asks before deleting one chat. True when the user confirmed.
Future<bool> confirmDeleteSession(BuildContext context, SessionSummary s) async {
  final text = Theme.of(context).textTheme;
  final ok = await showDialog<bool>(
    context: context,
    builder: (context) {
      final danger = context.palette.danger;
      return AlertDialog(
        title: Text(tr('Delete chat?')),
        content: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(s.title, style: text.titleSmall, maxLines: 2, overflow: TextOverflow.ellipsis),
            const SizedBox(height: 8),
            Text(tr('This chat is removed permanently. Project files are not affected.'), style: text.bodySmall),
          ],
        ),
        actions: [
          TextButton(autofocus: true, onPressed: () => Navigator.pop(context, false), child: Text(tr('Cancel'))),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            style: TextButton.styleFrom(foregroundColor: danger),
            child: Text(tr('Delete')),
          ),
        ],
      );
    },
  );
  return ok == true;
}
