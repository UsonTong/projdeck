import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:projdeck/api/models.dart';
import 'package:projdeck/theme.dart';
import 'package:projdeck/widgets/chat_extras.dart';
import 'package:projdeck/widgets/image_viewer.dart';

// 1x1 透明 PNG
final _png = base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==');

Widget _wrap(Widget child) => MaterialApp(
  theme: buildTheme(Palette.from(TerminalTheme.fallback)),
  home: Scaffold(body: SingleChildScrollView(child: child)),
);

ToolEntry _tool(Map<String, dynamic> extra) => TranscriptEntry.fromJson({'kind': 'tool', 'id': 't1', 'name': 'Bash', 'summary': 'ls', ...extra}) as ToolEntry;

void main() {
  group('合并', () {
    test('同 id 的 tool 条目被带结果的新条目替换，位置不变', () {
      final a = TranscriptEntry.fromJson({'kind': 'tool', 'id': 't1', 'name': 'Bash', 'summary': 'ls'});
      final u = TranscriptEntry.fromJson({'kind': 'user', 'id': 'u1', 'text': 'hi'});
      final b = TranscriptEntry.fromJson({
        'kind': 'tool', 'id': 't1', 'name': 'Bash', 'summary': 'ls',
        'result': {'text': 'ok', 'isError': false},
      });
      final c = TranscriptEntry.fromJson({'kind': 'assistant', 'id': 'a1', 'text': 'x'});
      final out = mergeEntries([a, u], [b, c]);
      expect(out.map((e) => e.id), ['t1', 'u1', 'a1']);
      expect((out[0] as ToolEntry).result?.text, 'ok');
    });

    test('旧服务端没有 result 字段也能解析', () {
      expect(_tool({}).result, isNull);
    });
  });

  group('工具输出', () {
    testWidgets('成功的默认折叠，点一下展开，再点收起', (t) async {
      final e = _tool({'result': {'text': 'hello-output'}});
      await t.pumpWidget(_wrap(ToolRow(entry: e, imageFor: (_) => MemoryImage(_png))));
      expect(find.byKey(const Key('tool-output')), findsNothing);
      await t.tap(find.byKey(const Key('tool-toggle')));
      await t.pump();
      expect(find.text('hello-output'), findsOneWidget);
      await t.tap(find.byKey(const Key('tool-toggle')));
      await t.pump();
      expect(find.byKey(const Key('tool-output')), findsNothing);
    });

    testWidgets('失败的默认展开', (t) async {
      final e = _tool({'result': {'text': 'boom', 'isError': true}});
      await t.pumpWidget(_wrap(ToolRow(entry: e, imageFor: (_) => MemoryImage(_png))));
      expect(find.text('boom'), findsOneWidget);
    });

    testWidgets('没有结果（调用中）的不可展开', (t) async {
      await t.pumpWidget(_wrap(ToolRow(entry: _tool({}), imageFor: (_) => MemoryImage(_png))));
      expect(find.byKey(const Key('tool-toggle')), findsNothing);
    });

    testWidgets('图片内联显示，点击打开放大查看', (t) async {
      final asked = <String>[];
      final e = _tool({'result': {'text': '', 'images': ['/api/sessions/p/media/1']}});
      await t.pumpWidget(_wrap(ToolRow(entry: e, imageFor: (p) { asked.add(p); return MemoryImage(_png); })));
      await t.runAsync(() => Future.delayed(const Duration(milliseconds: 200))); // 等图片解码
      await t.pump();
      expect(find.byKey(const Key('tool-image')), findsOneWidget);
      expect(asked, ['/api/sessions/p/media/1']);
      await t.tap(find.byKey(const Key('tool-image')), warnIfMissed: true);
      await t.pump();
      await t.pump(const Duration(milliseconds: 400));
      expect(find.byType(ImageViewer), findsOneWidget);
    });
  });

  group('选择提示卡片', () {
    ScreenPrompt prompt({required bool multi}) => ScreenPrompt.fromJson({
      'title': '你喜欢什么？',
      'detail': <String>[],
      'tabs': [],
      'multi': multi,
      'fingerprint': 'fp1',
      'options': [
        {'index': 0, 'number': 1, 'label': '红', 'kind': 'option'},
        {'index': 1, 'number': 2, 'label': '绿', 'kind': 'option'},
        {'index': 2, 'number': 3, 'label': 'Type something.', 'kind': 'other'},
        {'index': 3, 'label': 'Submit', 'kind': 'submit'},
      ],
    });

    testWidgets('单选：点一项立刻回答', (t) async {
      List<int>? got;
      await t.pumpWidget(_wrap(PromptCard(prompt: prompt(multi: false), onAnswer: (p) async => got = p, onCancel: () async {})));
      expect(find.text('Submit'), findsNothing);
      await t.tap(find.byKey(const Key('opt-1')));
      await t.pump();
      expect(got, [1]);
    });

    testWidgets('单选：需要自己输入的选项点不动', (t) async {
      List<int>? got;
      await t.pumpWidget(_wrap(PromptCard(prompt: prompt(multi: false), onAnswer: (p) async => got = p, onCancel: () async {})));
      await t.tap(find.byKey(const Key('opt-2')));
      await t.pump();
      expect(got, isNull);
    });

    testWidgets('多选：勾选后点确认才提交，排好序', (t) async {
      List<int>? got;
      await t.pumpWidget(_wrap(PromptCard(prompt: prompt(multi: true), onAnswer: (p) async => got = p, onCancel: () async {})));
      await t.tap(find.byKey(const Key('opt-1')));
      await t.tap(find.byKey(const Key('opt-0')));
      await t.pump();
      expect(got, isNull);
      await t.tap(find.byKey(const Key('prompt-confirm')));
      await t.pump();
      expect(got, [0, 1]);
    });

    testWidgets('取消', (t) async {
      var cancelled = false;
      await t.pumpWidget(_wrap(PromptCard(prompt: prompt(multi: false), onAnswer: (p) async {}, onCancel: () async => cancelled = true)));
      await t.tap(find.byKey(const Key('prompt-cancel')));
      await t.pump();
      expect(cancelled, true);
    });
  });

  test('LiveState 解析状态行和提示', () {
    final s = LiveState.fromJson({'activity': {'label': 'Clauding…', 'detail': '12s · ↓ 3 tokens'}, 'prompt': null});
    expect(s.activity, 'Clauding…  12s · ↓ 3 tokens');
    expect(s.prompt, isNull);
  });

  testWidgets('状态行显示文字', (t) async {
    await t.pumpWidget(_wrap(const ActivityLine(text: 'Clauding…  12s')));
    expect(find.text('Clauding…  12s'), findsOneWidget);
  });
}
