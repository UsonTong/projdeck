import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:projdeck/api/models.dart';
import 'package:projdeck/slash.dart';
import 'package:projdeck/theme.dart';
import 'package:projdeck/widgets/chat_extras.dart';

const list = [
  SlashCommand('compact', '压缩对话', '内置'),
  SlashCommand('context', '查看上下文用量', '内置'),
  SlashCommand('model', '切换模型', '内置'),
  SlashCommand('myplug:compare', '对比两个文件', '插件'),
];

Widget _wrap(Widget child) => MaterialApp(theme: buildTheme(Palette.from(TerminalTheme.fallback)), home: Scaffold(body: child));

void main() {
  test('slashQuery：只有敲命令名时才有查询', () {
    expect(slashQuery('/'), '');
    expect(slashQuery('/mo'), 'mo');
    expect(slashQuery('/myplug:co'), 'myplug:co');
    expect(slashQuery('/model '), isNull);
    expect(slashQuery('/model opus'), isNull);
    expect(slashQuery('hello /model'), isNull);
    expect(slashQuery('/home/x'), isNull);
  });

  test('isSlashCommand：命令不是路径', () {
    expect(isSlashCommand('/model'), true);
    expect(isSlashCommand('  /compact 保留结论'), true);
    expect(isSlashCommand('/myplug:hello world'), true);
    expect(isSlashCommand('/home/xiaji/a.txt 看看'), false);
    expect(isSlashCommand('请运行 /model'), false);
    expect(isSlashCommand('/'), false);
  });

  test('filterCommands：前缀优先，其次名字包含，再次说明', () {
    expect(filterCommands(list, '').map((c) => c.name), ['compact', 'context', 'model', 'myplug:compare']);
    expect(filterCommands(list, 'co').map((c) => c.name), ['compact', 'context', 'myplug:compare']);
    expect(filterCommands(list, 'mod').map((c) => c.name), ['model']);
    expect(filterCommands(list, '切换').map((c) => c.name), ['model']);
    expect(filterCommands(list, 'zzz'), isEmpty);
  });

  test('LiveState 解析面板文字；旧服务端没有这些字段也行', () {
    final s = LiveState.fromJson({'activity': null, 'prompt': null, 'needsTerminal': true, 'screenText': 'Session\nTotal cost: \$0'});
    expect(s.needsTerminal, true);
    expect(s.screenText, startsWith('Session'));
    final old = LiveState.fromJson({'activity': null, 'prompt': null});
    expect(old.needsTerminal, false);
    expect(old.screenText, isNull);
  });

  testWidgets('命令列表：点一项把它交给 onPick', (t) async {
    SlashCommand? picked;
    await t.pumpWidget(_wrap(SlashMenu(items: list, onPick: (c) => picked = c)));
    await t.tap(find.byKey(const Key('slash-model')));
    await t.pump();
    expect(picked?.name, 'model');
  });

  testWidgets('面板：显示文字，点「关闭面板」调用 onClose', (t) async {
    var closed = 0;
    await t.pumpWidget(_wrap(TerminalPanel(text: 'Session\nTotal cost: \$0.0000', onClose: () async => closed++)));
    expect(find.textContaining('Total cost'), findsOneWidget);
    await t.tap(find.byKey(const Key('panel-close')));
    await t.pump();
    expect(closed, 1);
  });

  test('工具条目：斜杠命令的输出能解析（/cost 显示成可展开的条目）', () {
    final e = TranscriptEntry.fromJson({'kind': 'tool', 'id': 'u2', 'name': '/model', 'summary': 'Set model', 'result': {'text': 'Set model to Opus'}}) as ToolEntry;
    expect(e.name, '/model');
    expect(e.result?.text, 'Set model to Opus');
  });
}
