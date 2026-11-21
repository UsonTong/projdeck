import 'package:flutter_test/flutter_test.dart';
import 'package:projdeck/api/models.dart';
import 'package:projdeck/pages/session_page.dart';

TranscriptEntry u(String id) => TranscriptEntry.fromJson({'kind': 'user', 'id': id, 'text': 'hi'});
TranscriptEntry a(String id) => TranscriptEntry.fromJson({'kind': 'assistant', 'id': id, 'text': 'ok'});
TranscriptEntry t(String id) => TranscriptEntry.fromJson({'kind': 'tool', 'id': id, 'name': 'Bash', 'summary': 'ls'});

void main() {
  test('用户消息单独一块；连续的助手文字和工具调用合成一轮', () {
    final blocks = groupTurns([u('1'), t('2'), t('3'), a('4'), t('5'), a('6'), u('7'), a('8')]);
    expect(blocks.length, 4);
    expect(blocks[0], isA<UserEntry>());
    expect((blocks[1] as List).map((e) => (e as TranscriptEntry).id), ['2', '3', '4', '5', '6']);
    expect(blocks[2], isA<UserEntry>());
    expect((blocks[3] as List).length, 1);
  });

  test('没有消息就没有块；只有助手内容也能分组', () {
    expect(groupTurns([]), isEmpty);
    expect(groupTurns([a('1'), a('2')]).length, 1);
  });
}
