import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:lucide_icons_flutter/lucide_icons.dart';

import '../agent/agent_controller.dart';
import '../agent/models.dart';
import 'theme.dart';

/// Adds or edits an endpoint that speaks a protocol Pi implements.
/// Resolves true once the endpoint was saved or removed.
Future<bool?> showCustomProviderSheet(BuildContext context, AgentController agent, {CustomProviderInfo? provider}) {
  return showModalBottomSheet<bool>(
    context: context,
    isScrollControlled: true,
    builder: (context) => _CustomProviderSheet(agent: agent, provider: provider),
  );
}

/// Human labels for the protocols pi implements, used until [CustomApiInfo]
/// entries arrive (and for an id the list somehow does not contain). Display
/// only: the id is still what gets saved.
const _apiFallbackLabels = <String, String>{
  'openai-completions': 'OpenAI Chat Completions',
  'anthropic-messages': 'Anthropic Messages (Claude)',
  'openai-responses': 'OpenAI Responses',
  'google-generative-ai': 'Google Gemini',
  'mistral-conversations': 'Mistral conversations',
};

class _CustomProviderSheet extends StatefulWidget {
  const _CustomProviderSheet({required this.agent, required this.provider});
  final AgentController agent;
  final CustomProviderInfo? provider;

  @override
  State<_CustomProviderSheet> createState() => _CustomProviderSheetState();
}

class _CustomProviderSheetState extends State<_CustomProviderSheet> {
  final name = TextEditingController();
  final baseUrl = TextEditingController();
  final apiKey = TextEditingController();
  final models = TextEditingController();
  final contextWindow = TextEditingController();
  final maxTokens = TextEditingController();

  final nameFocus = FocusNode();
  final baseUrlFocus = FocusNode();
  final apiKeyFocus = FocusNode();
  final contextWindowFocus = FocusNode();
  final maxTokensFocus = FocusNode();
  final _protocolMenu = MenuController();

  String api = 'openai-completions';
  List<CustomApiInfo> apis = const [];
  bool images = false;
  bool obscure = true;
  bool busy = false;
  bool fetching = false;
  String? error;
  ({bool ok, String message})? fetchStatus;
  double _protocolWidth = 0;

  // A required field only complains once the user has left it (or tried to save).
  bool nameTouched = false;
  bool baseUrlTouched = false;
  bool apiKeyTouched = false;
  bool contextWindowTouched = false;
  bool maxTokensTouched = false;

  @override
  void initState() {
    super.initState();
    final provider = widget.provider;
    api = provider?.api ?? 'openai-completions';
    images = provider?.images ?? false;
    if (provider != null) {
      name.text = provider.name;
      baseUrl.text = provider.baseUrl;
      models.text = _modelLines(provider.models);
    }
    for (final c in [name, baseUrl, apiKey, contextWindow, maxTokens]) {
      c.addListener(_onTextChanged);
    }
    nameFocus.addListener(() => _markTouched(nameFocus));
    baseUrlFocus.addListener(() => _markTouched(baseUrlFocus));
    apiKeyFocus.addListener(() => _markTouched(apiKeyFocus));
    contextWindowFocus.addListener(() => _markTouched(contextWindowFocus));
    maxTokensFocus.addListener(() => _markTouched(maxTokensFocus));
    widget.agent.loadCustomApis().then((list) {
      if (mounted) setState(() => apis = list);
    }, onError: (_) {});
  }

  @override
  void dispose() {
    for (final c in [name, baseUrl, apiKey, models, contextWindow, maxTokens]) {
      c.removeListener(_onTextChanged);
      c.dispose();
    }
    for (final f in [nameFocus, baseUrlFocus, apiKeyFocus, contextWindowFocus, maxTokensFocus]) {
      f.dispose();
    }
    _protocolMenu.dispose();
    super.dispose();
  }

  void _onTextChanged() {
    if (mounted) setState(() {});
  }

  void _markTouched(FocusNode node) {
    if (node.hasFocus || !mounted) return;
    setState(() {
      if (identical(node, nameFocus)) {
        nameTouched = true;
      } else if (identical(node, baseUrlFocus)) {
        baseUrlTouched = true;
      } else if (identical(node, apiKeyFocus)) {
        apiKeyTouched = true;
      } else if (identical(node, contextWindowFocus)) {
        contextWindowTouched = true;
      } else if (identical(node, maxTokensFocus)) {
        maxTokensTouched = true;
      }
    });
  }

  static bool _positiveOrEmpty(String value) {
    final trimmed = value.trim();
    if (trimmed.isEmpty) return true;
    final parsed = int.tryParse(trimmed);
    return parsed != null && parsed > 0;
  }

  bool get _nameValid => name.text.trim().isNotEmpty;
  bool get _baseUrlValid => baseUrl.text.trim().isNotEmpty;

  // Editing an endpoint that already has a key keeps it when the field stays
  // blank, so the key is only required for a new endpoint.
  bool get _apiKeyValid => apiKey.text.trim().isNotEmpty || widget.provider?.hasKey == true;
  bool get _contextWindowValid => _positiveOrEmpty(contextWindow.text);
  bool get _maxTokensValid => _positiveOrEmpty(maxTokens.text);

  bool get _formValid =>
      _nameValid && _baseUrlValid && _apiKeyValid && _contextWindowValid && _maxTokensValid;

  String? get _nameError => _nameValid || !nameTouched ? null : 'Name is required';
  String? get _baseUrlError => _baseUrlValid || !baseUrlTouched ? null : 'Base URL is required';
  String? get _apiKeyError =>
      _apiKeyValid || !apiKeyTouched ? null : 'An API key is required for this endpoint';
  String? get _contextWindowError =>
      !_contextWindowValid && contextWindowTouched ? 'Enter a positive whole number' : null;
  String? get _maxTokensError =>
      !_maxTokensValid && maxTokensTouched ? 'Enter a positive whole number' : null;

  List<CustomApiInfo> get _apiChoices => apis.isNotEmpty
      ? apis
      : [CustomApiInfo({'id': api, 'label': _apiFallbackLabels[api] ?? api})];

  String _apiLabel(String id) {
    for (final a in apis) {
      if (a.id == id) return a.label;
    }
    return _apiFallbackLabels[id] ?? id;
  }

  String _modelLines(List<Map<String, dynamic>> entries) {
    return entries.map((model) {
      final id = model['id'] as String;
      final label = model['name'] as String?;
      return label == null || label.isEmpty || label == id ? id : '$id | $label';
    }).join('\n');
  }

  List<Map<String, String>> _parsedModels() {
    final out = <Map<String, String>>[];
    final seen = <String>{};
    for (final line in models.text.split(RegExp(r'[\n,]+'))) {
      final trimmed = line.trim();
      if (trimmed.isEmpty) continue;
      final parts = trimmed.split('|');
      final id = parts.first.trim();
      if (id.isEmpty || !seen.add(id)) continue;
      final label = parts.length > 1 ? parts.sublist(1).join('|').trim() : '';
      out.add({if (label.isNotEmpty) 'name': label, 'id': id});
    }
    return out;
  }

  Future<void> _save() async {
    if (!_formValid) {
      // The button stays disabled while the form is invalid; this is a guard
      // for keyboard submission and reveals every outstanding problem at once.
      setState(() {
        nameTouched = true;
        baseUrlTouched = true;
        apiKeyTouched = true;
        contextWindowTouched = true;
        maxTokensTouched = true;
      });
      return;
    }
    final parsed = _parsedModels();
    if (name.text.trim().isEmpty || baseUrl.text.trim().isEmpty || parsed.isEmpty) {
      setState(() => error = 'Name, base URL and at least one model are required.');
      return;
    }
    final window = int.tryParse(contextWindow.text.trim());
    final output = int.tryParse(maxTokens.text.trim());
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await widget.agent.saveCustomProvider({
        // Round-tripping the id keeps an edit in place of the original entry.
        if (widget.provider != null) 'id': widget.provider!.id,
        'name': name.text.trim(),
        'baseUrl': baseUrl.text.trim(),
        'api': api,
        'apiKey': apiKey.text.trim(),
        'images': images,
        if (window != null && window > 0) 'contextWindow': window,
        if (output != null && output > 0) 'maxTokens': output,
        'models': parsed,
      });
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => error = '$e');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _remove() async {
    final confirm = await showModalBottomSheet<bool>(
      context: context,
      builder: (context) => SafeArea(
        child: Padding(
          padding: const EdgeInsets.fromLTRB(20, 4, 20, 20),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text('Remove ${widget.provider!.name}?', style: Theme.of(context).textTheme.titleLarge),
              const SizedBox(height: 8),
              Text(
                'Only this endpoint is deleted; its models disappear from the model list. Nothing else on the device changes.',
                style: Theme.of(context).textTheme.bodySmall,
              ),
              const SizedBox(height: 20),
              FilledButton(
                style: FilledButton.styleFrom(backgroundColor: context.palette.danger),
                onPressed: () => Navigator.of(context).pop(true),
                child: const Text('Remove endpoint'),
              ),
            ],
          ),
        ),
      ),
    );
    if (confirm != true || !mounted) return;
    setState(() => busy = true);
    try {
      await widget.agent.deleteCustomProvider(widget.provider!.id);
      if (mounted) Navigator.of(context).pop(true);
    } catch (e) {
      if (mounted) setState(() => error = '$e');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<void> _fetch() async {
    final url = baseUrl.text.trim();
    if (url.isEmpty) {
      setState(() {
        baseUrlTouched = true;
        fetchStatus = (ok: false, message: 'Enter the base URL first.');
      });
      return;
    }
    setState(() {
      fetching = true;
      error = null;
      fetchStatus = null;
    });
    try {
      final found = await widget.agent.discoverModels(
        baseUrl: url,
        api: api,
        apiKey: apiKey.text.trim(),
        providerId: widget.provider?.id,
      );
      if (!mounted) return;
      models.text = _modelLines(found);
      setState(() {
        fetchStatus = found.isEmpty
            ? (ok: false, message: 'The server returned no models.')
            : (
                ok: true,
                message: 'Found ${found.length} model${found.length == 1 ? '' : 's'} on the server.',
              );
      });
    } catch (e) {
      if (mounted) setState(() => fetchStatus = (ok: false, message: '$e'));
    } finally {
      if (mounted) setState(() => fetching = false);
    }
  }

  Widget _protocolMenuItem(CustomApiInfo choice) {
    final p = context.palette;
    final text = Theme.of(context).textTheme;
    final selected = choice.id == api;
    return MenuItemButton(
      onPressed: () {
        if (busy || fetching) return;
        setState(() => api = choice.id);
      },
      style: ButtonStyle(
        padding: const WidgetStatePropertyAll(EdgeInsets.symmetric(horizontal: 18, vertical: 12)),
        minimumSize: WidgetStatePropertyAll(Size(_protocolWidth, 48)),
        backgroundColor: WidgetStatePropertyAll(
          selected ? p.accent.withValues(alpha: 0.12) : Colors.transparent,
        ),
        foregroundColor: WidgetStatePropertyAll(p.text),
        overlayColor: const WidgetStatePropertyAll(Colors.transparent),
        shape: const WidgetStatePropertyAll(
          RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(8))),
        ),
      ),
      leadingIcon: selected
          ? Icon(LucideIcons.check, size: 18, color: p.accent)
          : const SizedBox(width: 18),
      child: Text(
        choice.label,
        maxLines: 2,
        overflow: TextOverflow.ellipsis,
        style: text.bodyMedium?.copyWith(
          color: p.text,
          fontWeight: selected ? FontWeight.w600 : FontWeight.w400,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = context.palette;
    final text = Theme.of(context).textTheme;
    final editing = widget.provider != null;
    final waiting = busy || fetching;
    final isAnthropic = api == 'anthropic-messages';
    final canSave = _formValid && !waiting;
    final navBottom = MediaQuery.viewPaddingOf(context).bottom;

    Widget sectionLabel(String label) => Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Text(label.toUpperCase(), style: text.labelSmall),
    );

    // Every field shares one look: a static label above a filled box. No
    // floating labels, so nothing can clip at the top edge or drift apart
    // between fields. maxLines 0 grows with the content (Models).
    Widget field(
      TextEditingController c,
      String label, {
      String? hint,
      String? helper,
      String? errorText,
      int minLines = 1,
      int maxLines = 1,
      bool simple = false,
      bool secret = false,
      TextInputType? type,
      FocusNode? focusNode,
      List<TextInputFormatter>? formatters,
    }) => Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.only(left: 4, bottom: 6),
            child: Text(label, style: text.bodyMedium?.copyWith(color: p.muted)),
          ),
          TextField(
            controller: c,
            focusNode: focusNode,
            enabled: !waiting,
            minLines: minLines,
            maxLines: maxLines == 0 ? null : maxLines,
            keyboardType: type,
            inputFormatters: formatters,
            autocorrect: false,
            enableSuggestions: false,
            obscureText: secret && obscure,
            style: simple ? const TextStyle(fontFamily: mono, fontSize: 13.5) : null,
            decoration: InputDecoration(
              hintText: hint,
              helperText: helper,
              errorText: errorText,
              suffixIcon: secret
                  ? IconButton(
                      icon: Icon(obscure ? LucideIcons.eye : LucideIcons.eyeOff, size: 18),
                      onPressed: () => setState(() => obscure = !obscure),
                    )
                  : null,
            ),
          ),
        ],
      ),
    );

    final protocolField = Padding(
      padding: const EdgeInsets.only(bottom: 16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.only(left: 4, bottom: 6),
            child: Text('Protocol', style: text.bodyMedium?.copyWith(color: p.muted)),
          ),
          MenuAnchor(
            controller: _protocolMenu,
            crossAxisUnconstrained: false,
            alignmentOffset: const Offset(0, 4),
            style: MenuStyle(
              backgroundColor: WidgetStatePropertyAll(p.bg),
              surfaceTintColor: const WidgetStatePropertyAll(Colors.transparent),
              elevation: const WidgetStatePropertyAll(6),
              shadowColor: WidgetStatePropertyAll(Colors.black.withValues(alpha: 0.18)),
              padding: const WidgetStatePropertyAll(EdgeInsets.symmetric(vertical: 4)),
              shape: const WidgetStatePropertyAll(
                RoundedRectangleBorder(borderRadius: BorderRadius.all(Radius.circular(12))),
              ),
            ),
            menuChildren: [for (final choice in _apiChoices) _protocolMenuItem(choice)],
            builder: (context, controller, child) => LayoutBuilder(
              builder: (context, constraints) {
                _protocolWidth = constraints.maxWidth;
                final open = controller.isOpen;
                return Material(
                  color: p.surface,
                  borderRadius: BorderRadius.circular(16),
                  clipBehavior: Clip.antiAlias,
                  child: InkWell(
                    onTap: waiting
                        ? null
                        : () => controller.isOpen ? controller.close() : controller.open(),
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 18, vertical: 15),
                      decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(16),
                        border: Border.all(
                          color: open ? p.text.withValues(alpha: 0.25) : Colors.transparent,
                          width: open ? 1.2 : 1,
                        ),
                      ),
                      child: Row(
                        children: [
                          Expanded(
                            child: Text(
                              _apiLabel(api),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: text.bodyMedium?.copyWith(
                                color: waiting ? p.faint : p.text,
                              ),
                            ),
                          ),
                          Icon(
                            open ? LucideIcons.chevronUp : LucideIcons.chevronDown,
                            size: 18,
                            color: p.muted,
                          ),
                        ],
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
        ],
      ),
    );

    return Padding(
      padding: EdgeInsets.only(bottom: MediaQuery.viewInsetsOf(context).bottom),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Flexible(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 16),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(editing ? 'Edit endpoint' : 'Add endpoint', style: text.titleLarge),
                  const SizedBox(height: 4),
                  Text(
                    'Connect your own gateway or local server. Choose the API it exposes, not the model family.',
                    style: text.bodySmall,
                  ),
                  const SizedBox(height: 16),
                  sectionLabel('Connection'),
                  field(
                    name,
                    'Name',
                    hint: 'My gateway',
                    focusNode: nameFocus,
                    errorText: _nameError,
                  ),
                  protocolField,
                  field(
                    baseUrl,
                    'Base URL',
                    hint: isAnthropic ? 'https://api.anthropic.com' : 'https://gateway.example.com/v1',
                    focusNode: baseUrlFocus,
                    errorText: _baseUrlError,
                    simple: true,
                    type: TextInputType.url,
                  ),
                  field(
                    apiKey,
                    'API key',
                    hint: editing && widget.provider?.hasKey == true
                        ? 'Leave blank to keep the key for this endpoint'
                        : 'Leave empty for a server that needs none',
                    helper: 'Stored on this device in models.json and never included in backups.',
                    focusNode: apiKeyFocus,
                    errorText: _apiKeyError,
                    secret: true,
                  ),
                  sectionLabel('Model'),
                  field(
                    models,
                    'Models',
                    hint: isAnthropic ? 'claude-model-id | Claude' : 'qwen2.5-coder:7b | Qwen Coder\nllama3.1:8b',
                    helper: 'One model per line — id, or id | display name.',
                    minLines: 2,
                    maxLines: 0,
                    simple: true,
                    type: TextInputType.multiline,
                  ),
                  Padding(
                    padding: const EdgeInsets.only(bottom: 16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        FilledButton.tonalIcon(
                          onPressed: waiting ? null : _fetch,
                          icon: fetching
                              ? const SizedBox.square(
                                  dimension: 16,
                                  child: CircularProgressIndicator(strokeWidth: 2),
                                )
                              : const Icon(LucideIcons.download, size: 18),
                          label: Text(fetching ? 'Asking the server…' : 'Fetch models from the server'),
                        ),
                        if (fetchStatus != null) ...[
                          const SizedBox(height: 8),
                          Text(
                            fetchStatus!.message,
                            style: text.bodySmall?.copyWith(
                              color: fetchStatus!.ok ? p.success : p.danger,
                            ),
                          ),
                        ],
                      ],
                    ),
                  ),
                  Row(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Expanded(
                        child: field(
                          contextWindow,
                          'Context window',
                          hint: '128000',
                          helper: 'Optional — default if empty',
                          focusNode: contextWindowFocus,
                          errorText: _contextWindowError,
                          formatters: [FilteringTextInputFormatter.digitsOnly],
                          simple: true,
                          type: TextInputType.number,
                        ),
                      ),
                      const SizedBox(width: 16),
                      Expanded(
                        child: field(
                          maxTokens,
                          'Max output',
                          hint: '16384',
                          helper: 'Optional — default if empty',
                          focusNode: maxTokensFocus,
                          errorText: _maxTokensError,
                          formatters: [FilteringTextInputFormatter.digitsOnly],
                          simple: true,
                          type: TextInputType.number,
                        ),
                      ),
                    ],
                  ),
                  Padding(
                    padding: const EdgeInsets.only(bottom: 8),
                    child: Material(
                      color: Colors.transparent,
                      child: InkWell(
                        borderRadius: BorderRadius.circular(12),
                        onTap: waiting ? null : () => setState(() => images = !images),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 8),
                          child: Row(
                            children: [
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text('Image input', style: text.titleSmall),
                                    const SizedBox(height: 2),
                                    Text(
                                      'Let attachments and screenshots reach this endpoint',
                                      style: text.bodySmall,
                                    ),
                                  ],
                                ),
                              ),
                              const SizedBox(width: 16),
                              Switch(
                                value: images,
                                onChanged: waiting ? null : (v) => setState(() => images = v),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ),
                ],
              ),
            ),
          ),
          ColoredBox(
            color: p.bg,
            child: Padding(
              padding: EdgeInsets.fromLTRB(20, 12, 20, 12 + navBottom),
              child: Column(
                mainAxisSize: MainAxisSize.min,
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  if (error != null) ...[
                    Text(error!, style: text.bodySmall?.copyWith(color: p.danger)),
                    const SizedBox(height: 8),
                  ],
                  FilledButton(
                    onPressed: canSave ? _save : null,
                    child: busy ? const _Busy() : Text(editing ? 'Save' : 'Add endpoint'),
                  ),
                  if (editing) ...[
                    const SizedBox(height: 8),
                    TextButton(
                      style: TextButton.styleFrom(foregroundColor: p.danger),
                      onPressed: waiting ? null : _remove,
                      child: const Text('Remove endpoint'),
                    ),
                  ],
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _Busy extends StatelessWidget {
  const _Busy();

  @override
  Widget build(BuildContext context) => const SizedBox.square(
    dimension: 16,
    child: CircularProgressIndicator(strokeWidth: 2),
  );
}
