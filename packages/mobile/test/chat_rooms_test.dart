import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:projdeck/chat_rooms.dart';

/// 假的聊天室服务：连上先报房间名单，收到增删改名就改名单再报一次。
ChatRoomOps fakeServer(List<String> rooms, List<String> sent) => ChatRoomOps(() async {
  final c = StreamController<dynamic>();
  void push() => c.add(
    jsonEncode({
      'type': 'settings',
      'data': {'channels': rooms},
    }),
  );
  Future.microtask(push);
  return ChatSocket(c.stream, (m) {
    sent.add(m);
    final e = jsonDecode(m) as Map<String, dynamic>;
    switch (e['type']) {
      case 'channel_create':
        rooms.add(e['name'] as String);
      case 'channel_delete':
        rooms.remove(e['name']);
      case 'channel_rename':
        rooms[rooms.indexOf(e['old_name'] as String)] = e['new_name'] as String;
    }
    Future.microtask(push);
  }, () async {});
}, timeout: const Duration(seconds: 2));

void main() {
  test('列房间：大厅一定在', () async {
    expect(await fakeServer(['a'], []).channels(), ['general', 'a']);
  });

  test('新建：发 channel_create，名字转小写；房间出现才算成功', () async {
    final rooms = ['general'], sent = <String>[];
    await fakeServer(rooms, sent).create('支付-A');
    expect(rooms, contains('支付-a'));
    expect(jsonDecode(sent.single), {'type': 'channel_create', 'name': '支付-a'});
  });

  test('新建：名字不合规、已存在都报错，且不发消息', () async {
    final sent = <String>[];
    final ops = fakeServer(['general', 'x'], sent);
    await expectLater(ops.create('有 空格'), throwsA(isA<FormatException>()));
    await expectLater(ops.create('x'), throwsA(isA<StateError>()));
    expect(sent, isEmpty);
  });

  test('改名、删除；大厅不能删', () async {
    final rooms = ['general', 'a', 'b'], sent = <String>[];
    final ops = fakeServer(rooms, sent);
    await ops.rename('a', 'c');
    await ops.delete('b');
    expect(rooms, ['general', 'c']);
    await expectLater(ops.delete('general'), throwsA(isA<StateError>()));
  });

  test('服务没反应：超时报错，不是一直卡着', () async {
    final ops = ChatRoomOps(() async => ChatSocket(const Stream.empty(), (_) {}, () async {}), timeout: const Duration(milliseconds: 100));
    await expectLater(ops.channels(), throwsA(isA<TimeoutException>()));
  });
}
