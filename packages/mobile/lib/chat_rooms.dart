import 'dart:async';
import 'dart:convert';

import 'package:web_socket_channel/io.dart';

import 'api/client.dart';

/// 一条到聊天室服务的连接（只用来发房间的增删改名、读房间名单；生产里是 /ws/chat）。
class ChatSocket {
  final Stream<dynamic> stream;
  final void Function(String) send;
  final Future<void> Function() close;
  const ChatSocket(this.stream, this.send, this.close);
}

Future<ChatSocket> connectChatSocket(Connection conn) async {
  final ws = IOWebSocketChannel.connect(conn.ws('/ws/chat'), headers: conn.headers, pingInterval: const Duration(seconds: 20));
  return ChatSocket(ws.stream, (s) => ws.sink.add(s), () async => ws.sink.close());
}

/// 房间名：中文、字母、数字、- 和 _，不能有空格，最多 20 个字（和聊天室服务、网页一致）。
final roomNameRe = RegExp(r'^[\p{L}\p{N}][\p{L}\p{N}_\-]{0,19}$', unicode: true);
String normalizeRoomName(String raw) => raw.trim().toLowerCase();

/// 手机上管理聊天室房间：每次操作开一条连接，等服务端报回新的房间名单再关。
class ChatRoomOps {
  final Future<ChatSocket> Function() connect;
  final Duration timeout;
  ChatRoomOps(this.connect, {this.timeout = const Duration(seconds: 10)});

  static List<String>? _channelsOf(dynamic raw) {
    try {
      final e = jsonDecode('$raw') as Map<String, dynamic>;
      if (e['type'] != 'settings') return null;
      final c = (e['data'] as Map?)?['channels'];
      if (c is! List) return null;
      final list = [for (final x in c) if (x is String && x.isNotEmpty) x];
      if (!list.contains('general')) list.insert(0, 'general');
      return list;
    } catch (_) {
      return null;
    }
  }

  /// 打开连接，读到第一份房间名单后执行 [op]，再等一份满足 [done] 的名单；超时抛 TimeoutException。
  Future<List<String>> _session(void Function(ChatSocket s, List<String> initial)? op, bool Function(List<String>)? done) async {
    final s = await connect();
    final completer = Completer<List<String>>();
    List<String>? initial;
    var sent = false;
    final sub = s.stream.listen((raw) {
      final list = _channelsOf(raw);
      if (list == null || completer.isCompleted) return;
      if (initial == null) {
        initial = list;
        if (op == null) return completer.complete(list);
        try {
          op(s, list);
        } catch (e) {
          return completer.completeError(e);
        }
        sent = true;
        if (done == null) completer.complete(list);
        return;
      }
      if (sent && done != null && done(list)) completer.complete(list);
    }, onError: (Object e) => completer.isCompleted ? null : completer.completeError(e));
    try {
      return await completer.future.timeout(timeout);
    } finally {
      await sub.cancel();
      unawaited(s.close().catchError((_) {})); // 关连接不用等对端握手
    }
  }

  Future<List<String>> channels() => _session(null, null);

  Future<void> create(String name) async {
    final n = normalizeRoomName(name);
    if (!roomNameRe.hasMatch(n)) throw const FormatException('名字只能用中文、字母、数字、- 和 _，不能有空格，最多 20 个字');
    await _session((s, initial) {
      if (initial.contains(n)) throw StateError('已经有叫「$n」的聊天室了');
      s.send(jsonEncode({'type': 'channel_create', 'name': n}));
    }, (l) => l.contains(n));
  }

  Future<void> rename(String from, String to) async {
    final n = normalizeRoomName(to);
    if (!roomNameRe.hasMatch(n)) throw const FormatException('名字只能用中文、字母、数字、- 和 _，不能有空格，最多 20 个字');
    await _session((s, initial) {
      if (initial.contains(n)) throw StateError('已经有叫「$n」的聊天室了');
      s.send(jsonEncode({'type': 'channel_rename', 'old_name': from, 'new_name': n}));
    }, (l) => l.contains(n) && !l.contains(from));
  }

  Future<void> delete(String name) async {
    if (name == 'general') throw StateError('大厅不能删除');
    await _session((s, _) => s.send(jsonEncode({'type': 'channel_delete', 'name': name})), (l) => !l.contains(name));
  }
}
