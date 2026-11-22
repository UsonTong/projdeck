import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:markdown/markdown.dart' as md;

import '../api/models.dart';
import '../theme.dart';
import 'image_viewer.dart';

/// 工具调用行：点开看输出；失败的默认展开并标红；输出里的图片内联显示，点击放大。
class ToolRow extends StatefulWidget {
  final ToolEntry entry;

  /// 图片的 ImageProvider（带认证头）；测试里可替换。
  final ImageProvider Function(String path) imageFor;
  const ToolRow({super.key, required this.entry, required this.imageFor});

  @override
  State<ToolRow> createState() => _ToolRowState();
}

class _ToolRowState extends State<ToolRow> {
  bool? _open; // null = 跟随默认（失败展开）

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final e = widget.entry;
    final r = e.result;
    final hasOutput = r != null && (r.text.isNotEmpty || r.images.isNotEmpty);
    final open = hasOutput && (_open ?? r.isError);
    final color = r != null && r.isError ? p.destructive : p.mutedFg;
    final head = Row(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.only(top: 2),
          child: Icon(r != null && r.isError ? Icons.error_outline_rounded : Icons.build_outlined, size: 14, color: color),
        ),
        const SizedBox(width: 8),
        Expanded(
          child: Text.rich(
            TextSpan(
              children: [
                TextSpan(
                  text: e.name,
                  style: TextStyle(color: r != null && r.isError ? p.destructive : p.fg.withValues(alpha: 0.8), fontWeight: FontWeight.w500),
                ),
                if (e.summary.isNotEmpty) TextSpan(text: '  ${e.summary}'),
              ],
            ),
            maxLines: open ? 6 : 2,
            overflow: TextOverflow.ellipsis,
            style: TextStyle(fontSize: 12.5, color: color, fontFamily: mono),
          ),
        ),
        if (hasOutput) Icon(open ? Icons.expand_less_rounded : Icons.expand_more_rounded, size: 16, color: p.mutedFg),
      ],
    );
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 3),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          hasOutput ? InkWell(key: const Key('tool-toggle'), onTap: () => setState(() => _open = !open), child: head) : head,
          if (open) ...[
            if (r.text.isNotEmpty)
              Container(
                key: const Key('tool-output'),
                margin: const EdgeInsets.only(left: 22, top: 4),
                padding: const EdgeInsets.all(8),
                constraints: const BoxConstraints(maxHeight: 220),
                width: double.infinity,
                decoration: BoxDecoration(
                  color: p.muted,
                  borderRadius: BorderRadius.circular(8),
                  border: r.isError ? Border.all(color: p.destructive.withValues(alpha: 0.5)) : null,
                ),
                child: Stack(
                  children: [
                    SingleChildScrollView(
                      padding: const EdgeInsets.only(right: 28),
                      child: SelectableText(
                        r.text,
                        style: TextStyle(fontSize: 12, height: 1.4, fontFamily: mono, color: p.fg.withValues(alpha: 0.85)),
                      ),
                    ),
                    Positioned(
                      top: -6,
                      right: -6,
                      child: CopyIconButton(key: const Key('copy-output'), text: r.text, tooltip: '复制输出', size: 15),
                    ),
                  ],
                ),
              ),
          ],
          // 图片不依赖展开：AI 产出的图直接露出来
          if (r != null && r.images.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(left: 22, top: 6),
              child: Wrap(
                spacing: 6,
                runSpacing: 6,
                children: [
                  for (final path in r.images)
                    Builder(
                      builder: (context) {
                        final img = widget.imageFor(path);
                        return GestureDetector(
                          key: const Key('tool-image'),
                          onTap: () => ImageViewer.open(context, img, title: path.split('/').last),
                          child: ClipRRect(
                            borderRadius: BorderRadius.circular(10),
                            child: Image(
                              image: img,
                              width: 220,
                              fit: BoxFit.cover,
                              errorBuilder: (_, _, _) => Container(
                                width: 220,
                                height: 100,
                                color: p.muted,
                                child: Icon(Icons.broken_image_outlined, color: p.mutedFg),
                              ),
                            ),
                          ),
                        );
                      },
                    ),
                ],
              ),
            ),
        ],
      ),
    );
  }
}

/// 终端里的选择提示：单选点一下就回答，多选勾选后点「确认」。
class PromptCard extends StatefulWidget {
  final ScreenPrompt prompt;
  final Future<void> Function(List<int> picks) onAnswer;
  final Future<void> Function() onCancel;
  const PromptCard({super.key, required this.prompt, required this.onAnswer, required this.onCancel});

  @override
  State<PromptCard> createState() => _PromptCardState();
}

class _PromptCardState extends State<PromptCard> {
  late Set<int> _picks = _initial();
  bool _busy = false;

  Set<int> _initial() => {
    for (final o in widget.prompt.options)
      if (o.kind != 'submit' && o.checked) o.index,
  };

  @override
  void didUpdateWidget(PromptCard old) {
    super.didUpdateWidget(old);
    if (old.prompt.fingerprint != widget.prompt.fingerprint) {
      _picks = _initial();
      _busy = false;
    }
  }

  Future<void> _run(Future<void> Function() f) async {
    setState(() => _busy = true);
    try {
      await f();
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final pr = widget.prompt;
    final options = pr.options.where((o) => o.kind != 'submit').toList();
    return Container(
      key: const Key('prompt-card'),
      margin: const EdgeInsets.fromLTRB(12, 4, 12, 8),
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(
        color: p.blocked.withValues(alpha: 0.08),
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: p.blocked.withValues(alpha: 0.4)),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        mainAxisSize: MainAxisSize.min,
        children: [
          Row(
            children: [
              Icon(Icons.help_outline_rounded, size: 16, color: p.blocked),
              const SizedBox(width: 6),
              Text(
                '需要你选择',
                style: TextStyle(color: p.blocked, fontWeight: FontWeight.w600),
              ),
              if (pr.multi) Text('（可多选）', style: TextStyle(fontSize: 12, color: p.mutedFg)),
            ],
          ),
          if (pr.tabs.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Wrap(
                spacing: 6,
                children: [
                  for (final t in pr.tabs)
                    Chip(
                      visualDensity: VisualDensity.compact,
                      label: Text('${t.done ? '✓ ' : ''}${t.label}', style: const TextStyle(fontSize: 11)),
                    ),
                ],
              ),
            ),
          if (pr.detail.isNotEmpty)
            Container(
              margin: const EdgeInsets.only(top: 8),
              padding: const EdgeInsets.all(8),
              constraints: const BoxConstraints(maxHeight: 140),
              width: double.infinity,
              decoration: BoxDecoration(color: p.muted, borderRadius: BorderRadius.circular(8)),
              child: SingleChildScrollView(
                child: Text(pr.detail.join('\n'), style: TextStyle(fontSize: 12, fontFamily: mono)),
              ),
            ),
          if (pr.title.isNotEmpty)
            Padding(
              padding: const EdgeInsets.only(top: 8, bottom: 4),
              child: Text(pr.title, style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w500)),
            ),
          for (final o in options)
            Padding(
              padding: const EdgeInsets.only(top: 6),
              child: Material(
                color: p.card,
                shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(10),
                  side: BorderSide(color: pr.multi && _picks.contains(o.index) ? p.fg.withValues(alpha: 0.6) : p.border),
                ),
                child: InkWell(
                  key: Key('opt-${o.index}'),
                  borderRadius: BorderRadius.circular(10),
                  onTap: _busy || o.kind == 'other'
                      ? null
                      : () {
                          if (pr.multi) {
                            setState(() => _picks.contains(o.index) ? _picks.remove(o.index) : _picks.add(o.index));
                          } else {
                            _run(() => widget.onAnswer([o.index]));
                          }
                        },
                  child: Opacity(
                    opacity: _busy || o.kind == 'other' ? 0.5 : 1,
                    child: Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                      child: Row(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          if (pr.multi)
                            Icon(_picks.contains(o.index) ? Icons.check_box_rounded : Icons.check_box_outline_blank_rounded, size: 18, color: p.mutedFg)
                          else
                            Text('${o.number ?? ''}', style: TextStyle(color: p.mutedFg, fontSize: 12)),
                          const SizedBox(width: 10),
                          Expanded(
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(o.label, style: const TextStyle(fontSize: 14)),
                                if (o.kind == 'other')
                                  Text('需要自己输入文字，请去终端处理', style: TextStyle(fontSize: 11, color: p.mutedFg))
                                else if (o.description != null && o.description!.isNotEmpty && o.description != o.label)
                                  Text(o.description!, style: TextStyle(fontSize: 12, color: p.mutedFg)),
                              ],
                            ),
                          ),
                        ],
                      ),
                    ),
                  ),
                ),
              ),
            ),
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                TextButton(key: const Key('prompt-cancel'), onPressed: _busy ? null : () => _run(widget.onCancel), child: const Text('取消')),
                if (pr.multi)
                  FilledButton(
                    key: const Key('prompt-confirm'),
                    onPressed: _busy || _picks.isEmpty ? null : () => _run(() => widget.onAnswer(_picks.toList()..sort())),
                    child: Text('确认${_picks.isEmpty ? '' : '（${_picks.length}）'}'),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

/// 工作中的状态行：「Clauding… 12s · ↓ 300 tokens」。
class ActivityLine extends StatelessWidget {
  final String text;
  const ActivityLine({super.key, required this.text});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Padding(
      key: const Key('activity-line'),
      padding: const EdgeInsets.fromLTRB(16, 4, 16, 6),
      child: Row(
        children: [
          SizedBox.square(dimension: 12, child: CircularProgressIndicator(strokeWidth: 1.5, color: p.mutedFg)),
          const SizedBox(width: 8),
          Expanded(
            child: Text(
              text,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12, color: p.mutedFg, fontFamily: mono),
            ),
          ),
        ],
      ),
    );
  }
}

/// 输入框上方的斜杠命令列表：点一下填进输入框。
class SlashMenu extends StatelessWidget {
  final List<SlashCommand> items;
  final void Function(SlashCommand) onPick;
  const SlashMenu({super.key, required this.items, required this.onPick});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Container(
      key: const Key('slash-menu'),
      constraints: const BoxConstraints(maxHeight: 240),
      margin: const EdgeInsets.fromLTRB(8, 0, 8, 6),
      decoration: BoxDecoration(
        color: p.popover,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: p.border),
      ),
      child: ListView.builder(
        shrinkWrap: true,
        padding: const EdgeInsets.symmetric(vertical: 4),
        itemCount: items.length,
        itemBuilder: (context, i) {
          final c = items[i];
          return InkWell(
            key: Key('slash-${c.name}'),
            onTap: () => onPick(c),
            child: Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.baseline,
                textBaseline: TextBaseline.alphabetic,
                children: [
                  Text('/${c.name}', style: const TextStyle(fontFamily: mono, fontSize: 13.5)),
                  const SizedBox(width: 8),
                  Expanded(
                    child: Text(
                      c.description,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(fontSize: 12, color: p.mutedFg),
                    ),
                  ),
                  const SizedBox(width: 6),
                  Text(c.source, style: TextStyle(fontSize: 10, color: p.mutedFg.withValues(alpha: 0.7))),
                ],
              ),
            ),
          );
        },
      ),
    );
  }
}

/// 终端里打开了一个信息面板（/cost、/status…）：直接显示文字，「关闭面板」相当于按 Esc。
class TerminalPanel extends StatefulWidget {
  final String text;
  final Future<void> Function() onClose;
  final VoidCallback? onTerminal;
  const TerminalPanel({super.key, required this.text, required this.onClose, this.onTerminal});

  @override
  State<TerminalPanel> createState() => _TerminalPanelState();
}

class _TerminalPanelState extends State<TerminalPanel> {
  bool _busy = false;

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Container(
      key: const Key('terminal-panel'),
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
      decoration: BoxDecoration(
        color: p.muted.withValues(alpha: 0.5),
        border: Border(top: BorderSide(color: p.border)),
      ),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 180),
            child: SingleChildScrollView(
              child: SelectableText(
                widget.text,
                style: TextStyle(fontSize: 12, height: 1.4, fontFamily: mono, color: p.fg.withValues(alpha: 0.9)),
              ),
            ),
          ),
          Row(
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              if (widget.onTerminal != null) TextButton(onPressed: widget.onTerminal, child: const Text('去终端')),
              OutlinedButton(
                key: const Key('panel-close'),
                onPressed: _busy
                    ? null
                    : () async {
                        setState(() => _busy = true);
                        try {
                          await widget.onClose();
                        } finally {
                          if (mounted) setState(() => _busy = false);
                        }
                      },
                child: const Text('关闭面板'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// 复制按钮（和 Claude 客户端一样：点一下复制，图标变成对勾，1.5 秒后恢复）。
class CopyIconButton extends StatefulWidget {
  final String text;
  final String tooltip;
  final double size;
  const CopyIconButton({super.key, required this.text, this.tooltip = '复制', this.size = 16});

  @override
  State<CopyIconButton> createState() => _CopyIconButtonState();
}

class _CopyIconButtonState extends State<CopyIconButton> {
  bool _done = false;
  Timer? _timer;

  @override
  void dispose() {
    _timer?.cancel();
    super.dispose();
  }

  Future<void> _copy() async {
    await Clipboard.setData(ClipboardData(text: widget.text));
    if (!mounted) return;
    setState(() => _done = true);
    _timer?.cancel();
    _timer = Timer(const Duration(milliseconds: 1500), () {
      if (mounted) setState(() => _done = false);
    });
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return IconButton(
      tooltip: _done ? '已复制' : widget.tooltip,
      visualDensity: VisualDensity.compact,
      padding: const EdgeInsets.all(4),
      constraints: BoxConstraints(minWidth: widget.size + 12, minHeight: widget.size + 12),
      iconSize: widget.size,
      color: _done ? p.done : p.mutedFg,
      icon: Icon(_done ? Icons.check_rounded : Icons.content_copy_rounded),
      onPressed: _copy,
    );
  }
}

/// Markdown 里的代码块：等宽字体 + 右上角复制按钮。
class CodeBlockBuilder extends MarkdownElementBuilder {
  final Palette p;
  CodeBlockBuilder(this.p);

  @override
  Widget? visitElementAfterWithContext(BuildContext context, md.Element element, TextStyle? preferredStyle, TextStyle? parentStyle) {
    final code = element.textContent.replaceFirst(RegExp(r'\n$'), '');
    return Container(
      key: const Key('code-block'),
      width: double.infinity,
      margin: const EdgeInsets.symmetric(vertical: 4),
      decoration: BoxDecoration(
        color: p.muted,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: p.border),
      ),
      child: Stack(
        children: [
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.fromLTRB(12, 12, 40, 12),
            child: SelectableText(
              code,
              style: TextStyle(fontFamily: mono, fontSize: 13, height: 1.5, color: p.fg),
            ),
          ),
          Positioned(
            top: 2,
            right: 2,
            child: CopyIconButton(key: const Key('copy-code'), text: code, tooltip: '复制代码'),
          ),
        ],
      ),
    );
  }
}
