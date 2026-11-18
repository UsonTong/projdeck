import 'dart:async';
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:web_socket_channel/io.dart';

import '../api/models.dart';
import '../state.dart';
import '../theme.dart';
import '../widgets/agent_icon.dart';
import '../widgets/common.dart';

/// 聊天室里的一条消息（agentchattr 的消息格式）。
class _Msg {
  final int id;
  final String sender;
  final String text;
  final String time;
  final String type;
  /// 所在的聊天室（agentchattr 的频道）；聊天室改名时跟着改。
  String channel;
  _Msg(this.id, this.sender, this.text, this.time, this.type, this.channel);

  static _Msg? fromJson(Object? j) {
    if (j is! Map) return null;
    final id = j['id'];
    if (id is! int) return null;
    final channel = j['channel'] is String && (j['channel'] as String).isNotEmpty ? j['channel'] as String : _general;
    final time = j['time'] is String ? j['time'] as String : '';
    return _Msg(id, '${j['sender'] ?? ''}', '${j['text'] ?? ''}', time.length >= 5 ? time.substring(0, 5) : time, '${j['type'] ?? 'chat'}', channel);
  }
}

/// 聊天室里的一个 agent：颜色、名字、在不在线、在不在干活。
class _Agent {
  final String name;
  final String label;
  final Color color;
  final bool online;
  final bool busy;
  _Agent(this.name, this.label, this.color, this.online, this.busy);
}

/// 默认的聊天室，删不掉也改不了名。
const _general = 'general';
const _roomPref = 'chatRoom';

/// 和聊天室服务端的校验一致：任何文字的字母或数字开头，后面可以有 _ 和 -，最多 20 个字。
final _roomName = RegExp(r'^[\p{L}\p{N}][\p{L}\p{N}_\-]{0,19}$', unicode: true);

String _roomLabel(String room) => room == _general ? '大厅' : room;

Color _parseColor(Object? hex, Color fallback) {
  if (hex is! String) return fallback;
  final h = hex.replaceFirst('#', '');
  final v = int.tryParse(h.length == 6 ? 'ff$h' : h, radix: 16);
  return v == null ? fallback : Color(v);
}

/// 聊天室里的名字对应 App 里的哪种 agent 图标（认不出的用首字母圆点）。
SessionKind? _kindOf(String name) {
  final n = name.toLowerCase().replaceAll(RegExp(r'-\d+$'), '');
  return switch (n) {
    'claude' => SessionKind.claude,
    'codex' => SessionKind.codex,
    'pi' => SessionKind.pi,
    'agy' || 'antigravity' => SessionKind.agy,
    'deepseek' || 'harness' => SessionKind.harness,
    _ => null,
  };
}

/// AI 聊天室：电脑上的 agentchattr（经 agentd 的 /ws/chat 中转）。
/// 在这里 @ 某个 agent，它会在自己的会话里读到消息并回复；agent 之间也能互相 @。
/// 可以开多个聊天室（agentchattr 的频道），每个聊天室的消息和「连续对话轮数」各自独立；
/// agent 是共用的，同一个 agent 在哪个聊天室被 @ 就回到哪个聊天室。
class ChatRoomPage extends StatefulWidget {
  const ChatRoomPage({super.key});

  static void open(BuildContext context) =>
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => const ChatRoomPage()));

  @override
  State<ChatRoomPage> createState() => _ChatRoomPageState();
}

class _ChatRoomPageState extends State<ChatRoomPage> {
  final _input = TextEditingController();
  final _focus = FocusNode();
  final List<_Msg> _msgs = [];
  final Set<int> _ids = {};
  final Map<String, _Agent> _agents = {};
  /// 不在线的 agent 的颜色和名字（聊天记录里还会出现）。
  final Map<String, ({String label, Color color})> _known = {};
  final Set<String> _typing = {};
  List<String> _rooms = const [_general];
  late String _room = AppScope.read(context).prefs.getString(_roomPref) ?? _general;
  final Map<String, int> _unread = {};
  /// 刚新建 / 改名的聊天室：服务端确认后切过去。
  String? _pendingRoom;
  bool _paused = false;
  bool _connected = false;
  bool _loading = true;
  String? _error;

  IOWebSocketChannel? _ws;
  StreamSubscription? _sub;
  Timer? _retry;
  Duration _backoff = const Duration(seconds: 1);
  bool _disposed = false;

  @override
  void initState() {
    super.initState();
    _connect();
  }

  @override
  void dispose() {
    _disposed = true;
    _retry?.cancel();
    _sub?.cancel();
    _ws?.sink.close();
    _input.dispose();
    _focus.dispose();
    super.dispose();
  }

  void _connect() {
    if (_disposed) return;
    final conn = AppScope.read(context).conn;
    final ws = IOWebSocketChannel.connect(conn.ws('/ws/chat'), headers: conn.headers, pingInterval: const Duration(seconds: 20));
    _ws = ws;
    _sub = ws.stream.listen(
      (raw) {
        if (!_connected) {
          _backoff = const Duration(seconds: 1);
          setState(() {
            _connected = true;
            _error = null;
          });
        }
        try {
          _onEvent(jsonDecode(raw as String));
        } catch (_) {
          // 认不出的事件跳过
        }
      },
      onDone: _onClosed,
      onError: (_) => _onClosed(),
      cancelOnError: true,
    );
  }

  void _onClosed() {
    if (_disposed) return;
    setState(() => _connected = false);
    _sub?.cancel();
    _retry?.cancel();
    _retry = Timer(_backoff, () {
      // 重连会重新收到全部历史，先清掉
      _msgs.clear();
      _ids.clear();
      _loading = true;
      _connect();
    });
    _backoff = Duration(milliseconds: (_backoff.inMilliseconds * 2).clamp(1000, 30000));
  }

  void _add(Object? j) {
    final m = _Msg.fromJson(j);
    if (m == null || !_ids.add(m.id)) return;
    _msgs.add(m);
  }

  void _onEvent(Object? e) {
    if (e is! Map) return;
    switch (e['type']) {
      case 'history':
        for (final m in (e['messages'] as List? ?? const [])) {
          _add(m);
        }
        _msgs.sort((a, b) => a.id.compareTo(b.id));
      case 'history_complete':
        _loading = false;
      case 'message':
        final before = _msgs.length;
        _add(e['data']);
        if (_msgs.length > before) {
          final m = _msgs.last;
          _typing.remove(m.sender);
          if (m.channel != _room && m.sender != 'user' && m.sender != 'system') _unread[m.channel] = (_unread[m.channel] ?? 0) + 1;
        }
      case 'clear':
        final ch = e['channel'];
        _msgs.removeWhere((m) {
          final drop = ch == null || m.channel == ch;
          if (drop) _ids.remove(m.id);
          return drop;
        });
      case 'settings':
        final channels = (e['data'] as Map?)?['channels'];
        if (channels is List) {
          _rooms = [for (final c in channels) if (c is String && c.isNotEmpty) c];
          if (!_rooms.contains(_general)) _rooms.insert(0, _general);
          if (_pendingRoom != null && _rooms.contains(_pendingRoom)) {
            _switchTo(_pendingRoom!);
            _pendingRoom = null;
          } else if (!_rooms.contains(_room)) {
            _switchTo(_general);
          }
          _unread.removeWhere((k, _) => !_rooms.contains(k));
        }
      case 'channel_renamed':
        final from = '${e['old_name'] ?? ''}';
        final to = '${e['new_name'] ?? ''}';
        for (final m in _msgs) {
          if (m.channel == from) m.channel = to;
        }
        final n = _unread.remove(from);
        if (n != null) _unread[to] = n;
        if (_room == from) _switchTo(to);
      case 'base_colors':
        final data = e['data'];
        if (data is Map) {
          data.forEach((name, v) {
            if (v is Map) _known['$name'] = (label: '${v['label'] ?? name}', color: _parseColor(v['color'], Colors.grey));
          });
        }
      case 'status':
        final data = e['data'];
        if (data is Map) {
          _paused = data['paused'] == true;
          _agents.clear();
          data.forEach((name, v) {
            if (v is! Map) return;
            final color = _parseColor(v['color'], _known['$name']?.color ?? Colors.grey);
            _agents['$name'] = _Agent('$name', '${v['label'] ?? name}', color, v['available'] == true, v['busy'] == true);
            _known['$name'] = (label: '${v['label'] ?? name}', color: color);
          });
        }
      case 'typing':
        final agent = '${e['agent'] ?? ''}';
        if (e['active'] == true) {
          _typing.add(agent);
        } else {
          _typing.remove(agent);
        }
      case 'relay_error':
        _error = '${e['message'] ?? '连不上聊天室'}';
        _loading = false;
      default:
        return;
    }
    if (mounted) setState(() {});
  }

  void _send([String? override]) {
    final text = (override ?? _input.text).trim();
    if (text.isEmpty || !_connected) return;
    _ws?.sink.add(jsonEncode({'type': 'message', 'text': text, 'channel': _room}));
    if (override == null) _input.clear();
  }

  /// 「新 agent」：选 Claude / Codex、起个名字，agentd 会在 herdr 里启动一个并加进聊天室。
  Future<void> _addAgent() async {
    final app = AppScope.read(context);
    final result = await showDialog<({String base, String name})>(
      context: context,
      builder: (context) => const _NewAgentDialog(),
    );
    if (result == null || !mounted) return;
    try {
      await app.api.createChatAgent(result.base, result.name);
      if (mounted) toast(context, '正在启动，几秒后出现在上面的在线列表里');
    } catch (e) {
      if (mounted) toast(context, '启动失败：$e', error: true);
    }
  }

  void _switchTo(String room) {
    _room = room;
    _unread.remove(room);
    AppScope.read(context).prefs.setString(_roomPref, room);
  }

  /// 输入并校验聊天室名字；不合法时提示并返回 null。
  Future<String?> _askName({required String title, String initial = ''}) async {
    final raw = await promptText(context, title: title, initial: initial, hint: '中文、字母或数字，可以用 - 和 _，最多 20 个字');
    if (raw == null || !mounted) return null;
    final name = raw.trim().toLowerCase();
    if (name.isEmpty) return null;
    if (!_roomName.hasMatch(name)) {
      toast(context, '名字只能用中文、字母、数字、- 和 _，不能有空格，最多 20 个字', error: true);
      return null;
    }
    if (_rooms.contains(name)) {
      if (name != initial) toast(context, '已经有叫「$name」的聊天室了', error: true);
      return null;
    }
    return name;
  }

  Future<void> _createRoom() async {
    final name = await _askName(title: '新建聊天室');
    if (name == null) return;
    _pendingRoom = name;
    _ws?.sink.add(jsonEncode({'type': 'channel_create', 'name': name}));
  }

  void _roomActions(String room) {
    if (room == _general) return;
    showActions(context, title: _roomLabel(room), actions: [
      SheetAction(Icons.edit_outlined, '改名', () async {
        final name = await _askName(title: '聊天室改名', initial: room);
        if (name == null) return;
        _ws?.sink.add(jsonEncode({'type': 'channel_rename', 'old_name': room, 'new_name': name}));
      }),
      SheetAction(Icons.delete_outline_rounded, '删除聊天室', () async {
        final ok = await confirm(context,
            title: '删除聊天室「$room」？', body: '这个聊天室里的聊天记录会一起删除。agent 自己会话里的内容不受影响。', action: '删除', destructive: true);
        if (!ok) return;
        _ws?.sink.add(jsonEncode({'type': 'channel_delete', 'name': room}));
      }, destructive: true),
    ]);
  }

  /// 在光标处插入「@名字 」。
  void _mention(String name) {
    final v = _input.value;
    final sel = v.selection.isValid ? v.selection : TextSelection.collapsed(offset: v.text.length);
    final before = v.text.substring(0, sel.start);
    final pad = before.isEmpty || before.endsWith(' ') || before.endsWith('\n') ? '' : ' ';
    final insert = '$pad@$name ';
    _input.value = TextEditingValue(
      text: before + insert + v.text.substring(sel.end),
      selection: TextSelection.collapsed(offset: sel.start + insert.length),
    );
    _focus.requestFocus();
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final agents = _agents.values.toList()..sort((a, b) => a.name.compareTo(b.name));
    final online = agents.where((a) => a.online).toList();
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Text('AI 聊天室', style: TextStyle(fontSize: 17)),
            Text(
              !_connected
                  ? (_error != null ? '未连接' : '连接中…')
                  : '${_roomLabel(_room)} · ${online.isEmpty ? '没有 agent 在线' : '${online.length} 个 agent 在线'}',
              style: TextStyle(fontSize: 12, color: p.mutedFg),
            ),
          ],
        ),
      ),
      body: SafeArea(
        top: false,
        child: Column(
          children: [
            if (_connected)
              _RoomBar(
                rooms: _rooms,
                current: _room,
                unread: _unread,
                onSelect: (r) => setState(() => _switchTo(r)),
                onLongPress: _roomActions,
                onCreate: _createRoom,
              ),
            _AgentStrip(agents: agents, typing: _typing, onAdd: _addAgent),
            if (_paused)
              Container(
                width: double.infinity,
                color: p.blocked.withValues(alpha: 0.12),
                padding: const EdgeInsets.fromLTRB(16, 6, 8, 6),
                child: Row(
                  children: [
                    Icon(Icons.pause_circle_outline_rounded, size: 18, color: p.blocked),
                    const SizedBox(width: 8),
                    const Expanded(child: Text('agent 之间连续对话太多轮，已自动暂停', style: TextStyle(fontSize: 13))),
                    TextButton(onPressed: () => _send('/continue'), child: const Text('继续')),
                  ],
                ),
              ),
            Expanded(child: _body(p)),
            _composer(p, online),
          ],
        ),
      ),
    );
  }

  Widget _body(Palette p) {
    if (_error != null && !_connected) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(Icons.forum_outlined, size: 40, color: p.mutedFg),
              const SizedBox(height: 12),
              Text(_error!, textAlign: TextAlign.center, style: TextStyle(color: p.mutedFg, height: 1.5)),
            ],
          ),
        ),
      );
    }
    if (_loading) return const Center(child: CircularProgressIndicator(strokeWidth: 2));
    final msgs = _msgs.where((m) => m.channel == _room).toList();
    if (msgs.isEmpty) {
      return Center(child: Text('还没有消息。@ 一个 agent 开始讨论', style: TextStyle(color: p.mutedFg)));
    }
    // 倒序列表：新消息在底部，键盘弹出、来新消息时自然贴底
    return ListView.builder(
      key: PageStorageKey(_room),
      reverse: true,
      padding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
      itemCount: msgs.length,
      itemBuilder: (context, i) {
        final m = msgs[msgs.length - 1 - i];
        final prev = i + 1 < msgs.length ? msgs[msgs.length - 2 - i] : null;
        return _bubble(p, m, sameSender: prev != null && prev.sender == m.sender && prev.type == m.type);
      },
    );
  }

  Widget _bubble(Palette p, _Msg m, {required bool sameSender}) {
    final isSystem = m.sender == 'system' || (m.type != 'chat' && m.type != 'message');
    if (isSystem) {
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 6),
        child: Center(child: Text(m.text, textAlign: TextAlign.center, style: TextStyle(fontSize: 12, color: p.mutedFg))),
      );
    }
    final agent = _known[m.sender];
    if (agent == null) {
      // 人发的（手机、网页上的你）：靠右
      return Padding(
        padding: EdgeInsets.only(top: sameSender ? 3 : 10, left: 48),
        child: Align(
          alignment: Alignment.centerRight,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
            decoration: BoxDecoration(color: p.secondary, borderRadius: BorderRadius.circular(16)),
            child: SelectableText(m.text, style: const TextStyle(fontSize: 15, height: 1.45)),
          ),
        ),
      );
    }
    final kind = _kindOf(m.sender);
    return Padding(
      padding: EdgeInsets.only(top: sameSender ? 2 : 12),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SizedBox(
            width: 30,
            child: sameSender
                ? null
                : kind != null
                    ? AgentIcon(kind: kind, size: 26)
                    : CircleAvatar(
                        radius: 13,
                        backgroundColor: agent.color.withValues(alpha: 0.2),
                        child: Text(agent.label.characters.first.toUpperCase(), style: TextStyle(fontSize: 12, color: agent.color)),
                      ),
          ),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (!sameSender)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 2),
                    child: Text.rich(TextSpan(children: [
                      TextSpan(text: agent.label, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: agent.color)),
                      TextSpan(text: '  ${m.time}', style: TextStyle(fontSize: 11, color: p.mutedFg)),
                    ])),
                  ),
                MarkdownBody(
                  data: m.text,
                  selectable: true,
                  styleSheet: MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
                    p: const TextStyle(fontSize: 15, height: 1.5),
                    code: TextStyle(fontFamily: mono, fontSize: 13, backgroundColor: p.muted),
                    codeblockDecoration: BoxDecoration(
                      color: p.card,
                      borderRadius: BorderRadius.circular(10),
                      border: Border.all(color: p.border),
                    ),
                    codeblockPadding: const EdgeInsets.all(12),
                    blockquoteDecoration: BoxDecoration(border: Border(left: BorderSide(color: p.border, width: 3))),
                    tableBorder: TableBorder.all(color: p.border),
                  ),
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }

  Widget _composer(Palette p, List<_Agent> online) {
    return Container(
      decoration: BoxDecoration(border: Border(top: BorderSide(color: p.border))),
      padding: const EdgeInsets.fromLTRB(8, 6, 8, 8),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          if (online.isNotEmpty)
            SizedBox(
              height: 34,
              child: ListView(
                scrollDirection: Axis.horizontal,
                children: [
                  for (final a in online)
                    Padding(
                      padding: const EdgeInsets.only(right: 6),
                      child: ActionChip(
                        visualDensity: VisualDensity.compact,
                        materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        label: Text('@${a.name}', style: TextStyle(fontSize: 13, color: a.color)),
                        onPressed: () => _mention(a.name),
                      ),
                    ),
                ],
              ),
            ),
          const SizedBox(height: 4),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: TextField(
                  controller: _input,
                  focusNode: _focus,
                  minLines: 1,
                  maxLines: 5,
                  textInputAction: TextInputAction.newline,
                  decoration: InputDecoration(
                    hintText: _connected ? '@ 一个 agent 说点什么' : '连接中…',
                    isDense: true,
                    filled: true,
                    fillColor: p.input,
                    contentPadding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(20), borderSide: BorderSide.none),
                  ),
                ),
              ),
              const SizedBox(width: 6),
              IconButton.filled(
                tooltip: '发送',
                onPressed: _connected ? _send : null,
                icon: const Icon(Icons.arrow_upward_rounded, size: 20),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

/// 聊天室切换条：点一下切换，长按改名 / 删除（大厅除外），最后是「新建」。
class _RoomBar extends StatelessWidget {
  final List<String> rooms;
  final String current;
  final Map<String, int> unread;
  final ValueChanged<String> onSelect;
  final ValueChanged<String> onLongPress;
  final VoidCallback onCreate;
  const _RoomBar({
    required this.rooms,
    required this.current,
    required this.unread,
    required this.onSelect,
    required this.onLongPress,
    required this.onCreate,
  });

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return SizedBox(
      height: 44,
      child: ListView(
        scrollDirection: Axis.horizontal,
        padding: const EdgeInsets.fromLTRB(10, 6, 10, 4),
        children: [
          for (final r in rooms)
            Padding(
              padding: const EdgeInsets.only(right: 6),
              child: GestureDetector(
                onLongPress: r == _general ? null : () => onLongPress(r),
                child: ChoiceChip(
                  visualDensity: VisualDensity.compact,
                  materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
                  showCheckmark: false,
                  selected: r == current,
                  onSelected: (_) => onSelect(r),
                  label: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text(r == _general ? '大厅' : '# $r', style: const TextStyle(fontSize: 13)),
                      if ((unread[r] ?? 0) > 0 && r != current) ...[
                        const SizedBox(width: 5),
                        Container(
                          padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                          decoration: BoxDecoration(color: p.blocked, borderRadius: BorderRadius.circular(8)),
                          child: Text('${unread[r]}', style: const TextStyle(fontSize: 10, color: Colors.white)),
                        ),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ActionChip(
            visualDensity: VisualDensity.compact,
            materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
            avatar: const Icon(Icons.add_rounded, size: 16),
            label: const Text('新建', style: TextStyle(fontSize: 13)),
            onPressed: onCreate,
          ),
        ],
      ),
    );
  }
}

/// 顶部的 agent 状态条：在线 / 思考中 / 离线。
class _AgentStrip extends StatelessWidget {
  final List<_Agent> agents;
  final Set<String> typing;
  final VoidCallback onAdd;
  const _AgentStrip({required this.agents, required this.typing, required this.onAdd});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.fromLTRB(12, 6, 12, 6),
      decoration: BoxDecoration(border: Border(bottom: BorderSide(color: p.border))),
      child: Wrap(
        spacing: 14,
        runSpacing: 4,
        children: [
          for (final a in agents)
            Row(
              mainAxisSize: MainAxisSize.min,
              children: [
                Container(
                  width: 8,
                  height: 8,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color: !a.online ? p.mutedFg.withValues(alpha: 0.4) : (a.busy || typing.contains(a.name) ? p.working : p.done),
                  ),
                ),
                const SizedBox(width: 5),
                Text(
                  a.busy || typing.contains(a.name) ? '${a.label} 思考中' : a.label,
                  style: TextStyle(fontSize: 12, color: a.online ? p.fg : p.mutedFg),
                ),
              ],
            ),
          ActionChip(
            visualDensity: VisualDensity.compact,
            materialTapTargetSize: MaterialTapTargetSize.shrinkWrap,
            avatar: const Icon(Icons.add_rounded, size: 14),
            label: const Text('新 agent', style: TextStyle(fontSize: 11)),
            onPressed: onAdd,
          ),
        ],
      ),
    );
  }
}

/// 新建 agent 的对话框：选类型、起名字。
class _NewAgentDialog extends StatefulWidget {
  const _NewAgentDialog();

  @override
  State<_NewAgentDialog> createState() => _NewAgentDialogState();
}

class _NewAgentDialogState extends State<_NewAgentDialog> {
  String _base = 'claude';
  final _name = TextEditingController();

  @override
  void dispose() {
    _name.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return AlertDialog(
      title: const Text('新建一个 agent'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              for (final (k, label) in const [('claude', 'Claude'), ('codex', 'Codex'), ('deepseek', 'DeepSeek'), ('agy', 'Agy')])
                OutlinedButton(
                  onPressed: () => setState(() => _base = k),
                  style: OutlinedButton.styleFrom(
                    backgroundColor: _base == k ? p.accent.withValues(alpha: 0.12) : null,
                    side: BorderSide(color: _base == k ? p.accent.withValues(alpha: 0.5) : p.border),
                  ),
                  child: Text(label),
                ),
            ],
          ),
          const SizedBox(height: 14),
          TextField(
            controller: _name,
            autofocus: true,
            maxLength: 20,
            decoration: const InputDecoration(
              labelText: '名字（可以中文）',
              hintText: '比如：架构师',
              counterText: '',
              border: OutlineInputBorder(),
            ),
            onSubmitted: (_) => _submit(),
          ),
          const SizedBox(height: 8),
          Text(
            '会在电脑上启动一个独立会话并加进聊天室，用这个名字 @ 它。每个实例都算一次额度。',
            style: TextStyle(fontSize: 12, color: p.mutedFg, height: 1.4),
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(), child: const Text('取消')),
        FilledButton(onPressed: _submit, child: const Text('启动')),
      ],
    );
  }

  void _submit() => Navigator.of(context).pop((base: _base, name: _name.text.trim()));
}
