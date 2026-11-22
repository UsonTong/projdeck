import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:projdeck/api/models.dart';
import 'package:projdeck/theme.dart';
import 'package:projdeck/widgets/chat_extras.dart';

Widget _wrap(Widget child) => MaterialApp(
  theme: buildTheme(Palette.from(TerminalTheme.fallback)),
  home: Scaffold(body: SingleChildScrollView(child: child)),
);

/// 假剪贴板：记下 Clipboard.setData 写进去的文字。
String? _clip;
void _mockClipboard(WidgetTester t) {
  _clip = null;
  t.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (call) async {
    if (call.method == 'Clipboard.setData') _clip = (call.arguments as Map)['text'] as String?;
    return null;
  });
  addTearDown(() => t.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null));
}

void main() {
  testWidgets('复制按钮：点一下把文字写进剪贴板，图标变对勾，1.5 秒后恢复', (t) async {
    _mockClipboard(t);
    await t.pumpWidget(_wrap(const CopyIconButton(text: '要复制的话')));
    expect(find.byIcon(Icons.content_copy_rounded), findsOneWidget);
    await t.tap(find.byType(IconButton));
    await t.pump();
    expect(_clip, '要复制的话');
    expect(find.byIcon(Icons.check_rounded), findsOneWidget);
    await t.pump(const Duration(milliseconds: 1600));
    expect(find.byIcon(Icons.content_copy_rounded), findsOneWidget);
  });

  testWidgets('Markdown 代码块：有复制按钮，复制的是代码本身（不含围栏和末尾空行）', (t) async {
    _mockClipboard(t);
    final p = Palette.from(TerminalTheme.fallback);
    await t.pumpWidget(
      _wrap(MarkdownBody(data: '先装依赖：\n\n```bash\nnpm install\nnpm run build\n```\n\n然后 `inline` 不受影响', builders: {'pre': CodeBlockBuilder(p)})),
    );
    expect(find.byKey(const Key('code-block')), findsOneWidget);
    await t.tap(find.byKey(const Key('copy-code')));
    await t.pump();
    expect(_clip, 'npm install\nnpm run build');
  });

  testWidgets('工具输出展开后：有复制输出按钮，复制完整输出', (t) async {
    _mockClipboard(t);
    final e = TranscriptEntry.fromJson({
      'kind': 'tool',
      'id': 't1',
      'name': 'Bash',
      'summary': 'ls',
      'result': {'text': 'a.txt\nb.txt', 'isError': true},
    }) as ToolEntry;
    await t.pumpWidget(_wrap(ToolRow(entry: e, imageFor: (_) => MemoryImage(Uint8List(0)))));
    await t.pump();
    await t.tap(find.byKey(const Key('copy-output')));
    await t.pump();
    expect(_clip, 'a.txt\nb.txt');
  });
}
