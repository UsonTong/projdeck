import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../api/client.dart';
import '../api/models.dart';
import '../sort.dart';
import '../state.dart';
import '../theme.dart';
import '../widgets/agent_icon.dart';
import '../widgets/common.dart';
import '../widgets/remote_view.dart';
import 'session_page.dart' show ChatView;

/// 远程协助：输入客户编号、选一个智能体 → 上半屏是客户电脑的画面，下半屏是这个智能体的对话。
/// 智能体会收到「已连上哪台客户机」，之后用 remote-ops 的终端工具操作它；
/// 画面可以只看，也可以手动操控，还能全屏。
class RemoteAssistPage extends StatefulWidget {
  /// 从项目里绑定的机器点进来：预填机器名，新开的对话建在这个项目里。
  final String? initialTarget;
  final String? projectId;

  /// 指定了 AI：进来就直接连，不用再选（项目里点机器的「连接」）。
  final SessionKind? kind;
  const RemoteAssistPage({super.key, this.initialTarget, this.projectId, this.kind});

  static void open(BuildContext context, {String? target, String? projectId, SessionKind? kind}) =>
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => RemoteAssistPage(initialTarget: target, projectId: projectId, kind: kind)));

  @override
  State<RemoteAssistPage> createState() => _RemoteAssistPageState();
}

/// 选择智能体：新建一个，或接着用已有的对话。
class _Choice {
  final SessionKind? newKind;
  final String? paneId;
  const _Choice.create(SessionKind kind) : newKind = kind, paneId = null;
  const _Choice.existing(String id) : paneId = id, newKind = null;
  @override
  bool operator ==(Object other) => other is _Choice && other.newKind == newKind && other.paneId == paneId;
  @override
  int get hashCode => Object.hash(newKind, paneId);
}

// 与 agentd 的 REMOTE_ASSIST_KINDS 保持一致：这些智能体都接入了 remote-ops 的终端工具
const _remoteKinds = {SessionKind.claude, SessionKind.codex, SessionKind.harness, SessionKind.agy, SessionKind.agyDesktop};
const _lastIdKey = 'remoteAssist:last';

/// 远程协助新建的对话的名字前缀；列表里按它置顶
const _labelPrefix = '远程协助';

/// 「已有的对话」默认只显示这么多，其余折叠
const _collapsedCount = 4;

class _RemoteAssistPageState extends State<RemoteAssistPage> {
  final _id = TextEditingController();
  _Choice _choice = const _Choice.create(SessionKind.claude);
  bool _busy = false;
  String _busyText = '';
  bool _showAll = false;

  // 连上之后
  RemoteAssistInfo? _info;
  String? _paneId;
  final _view = RemoteViewController();
  int _viewKey = 0;
  Timer? _poll;
  RemoteViewStatus? _status;
  // 默认只看：半屏里手指一滑就可能点到客户电脑上的东西，要操作时再手动切到「操控」
  bool _viewOnly = true;
  bool _fullscreen = false;

  @override
  void initState() {
    super.initState();
    if (widget.initialTarget != null) _id.text = widget.initialTarget!;
    if (widget.kind != null) {
      _choice = _Choice.create(widget.kind!);
      if (widget.initialTarget != null) WidgetsBinding.instance.addPostFrameCallback((_) => _connect());
    }
    SharedPreferences.getInstance().then((p) {
      final last = p.getString(_lastIdKey);
      if (last != null && mounted && _id.text.isEmpty) _id.text = last;
    });
  }

  @override
  void dispose() {
    _poll?.cancel();
    _id.dispose();
    _restoreScreen();
    super.dispose();
  }

  void _restoreScreen() {
    SystemChrome.setEnabledSystemUIMode(SystemUiMode.edgeToEdge);
    SystemChrome.setPreferredOrientations(DeviceOrientation.values);
  }

  Future<void> _connect() async {
    final target = _id.text.trim();
    if (_busy) return;
    if (target.isEmpty) {
      toast(context, '请先输入客户编号', error: true);
      return;
    }
    final app = AppScope.of(context);
    FocusScope.of(context).unfocus();
    setState(() {
      _busy = true;
      _busyText = '正在查找客户电脑…';
    });
    try {
      final choice = _choice;
      var pane = choice.paneId;
      if (pane == null) {
        setState(() => _busyText = '正在启动智能体…');
        pane = widget.projectId != null ? await app.api.startSession(widget.projectId!, choice.newKind!) : await app.api.startUnassignedSession(choice.newKind!);
        await _waitReady(app, pane);
      }
      setState(() => _busyText = '正在连接客户电脑…');
      final info = await app.api.remoteAssist(pane, target);
      // 新建的对话起个名字：不然首页里就是一堆同名的「Claude Code」，退出后找不到。已有的对话保持原名
      if (choice.paneId == null) {
        unawaited(app.api.rename(pane, '$_labelPrefix · ${info.name}').catchError((_) {}));
      }
      SharedPreferences.getInstance().then((p) => p.setString(_lastIdKey, target));
      if (!mounted) return;
      setState(() {
        _info = info;
        _paneId = pane;
        _status = null;
        _viewOnly = true;
        _busy = false;
      });
      _poll = Timer.periodic(const Duration(seconds: 2), (_) => _refreshStatus());
    } catch (e) {
      if (!mounted) return;
      setState(() => _busy = false);
      toast(context, e is ApiError ? e.message : '连接失败：$e', error: true);
    }
  }

  /// 新建的智能体要先启动好（出现在列表里、不再是启动中），不然发给它的提示会被吞掉。
  Future<void> _waitReady(AppState app, String pane) async {
    for (var i = 0; i < 40; i++) {
      final s = app.overview?.find(pane)?.$1;
      if (s != null && (s.status == SessionStatus.idle || s.status == SessionStatus.done)) {
        await Future<void>.delayed(const Duration(milliseconds: 1500));
        return;
      }
      await Future<void>.delayed(const Duration(milliseconds: 750));
    }
  }

  Future<void> _refreshStatus() async {
    final st = await _view.status();
    if (!mounted || st == null) return;
    setState(() => _status = st);
    // 重新连接后网页客户端会把「只看」复位，保持我们想要的状态
    if (st.online && st.viewOnly != _viewOnly) unawaited(_view.setViewOnly(_viewOnly));
  }

  void _toggleViewOnly() {
    setState(() => _viewOnly = !_viewOnly);
    unawaited(_view.setViewOnly(_viewOnly));
    toast(context, _viewOnly ? '只看：不会向客户电脑发送任何操作' : '操控：你的触摸会操作客户电脑');
  }

  void _setFullscreen(bool on) {
    setState(() => _fullscreen = on);
    if (on) {
      SystemChrome.setEnabledSystemUIMode(SystemUiMode.immersiveSticky);
      SystemChrome.setPreferredOrientations([DeviceOrientation.landscapeLeft, DeviceOrientation.landscapeRight]);
    } else {
      _restoreScreen();
    }
  }

  void _reconnect() {
    setState(() {
      _status = null;
      _viewKey++; // 重建 WebView，重新登录
    });
  }

  Future<void> _disconnect() async {
    _poll?.cancel();
    if (_fullscreen) _setFullscreen(false);
    if (mounted) Navigator.of(context).pop();
  }

  @override
  Widget build(BuildContext context) => _info == null ? _setup(context) : _viewer(context);

  // ---------------- 第一步：输入编号、选智能体 ----------------

  Widget _setup(BuildContext context) {
    final app = AppScope.of(context);
    final p = Palette.of(context);
    final o = app.overview;
    final all = o == null
        ? <Session>[]
        : navigationOrder(o, app.projectSort, app.unassignedSort).where((s) => _remoteKinds.contains(s.kind) && !s.hidden).toList();
    // 远程协助的对话置顶，其余按最近活动倒序：最近用过的最先看到
    all.sort((a, b) {
      final ra = a.title.startsWith(_labelPrefix), rb = b.title.startsWith(_labelPrefix);
      if (ra != rb) return ra ? -1 : 1;
      return (b.activeAt ?? 0).compareTo(a.activeAt ?? 0);
    });
    final existing = _showAll ? all : all.take(_collapsedCount).toList();
    final hiddenCount = all.length - existing.length;
    return Scaffold(
      appBar: AppBar(title: const Text('远程协助')),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(16, 8, 16, 40),
        children: [
          Text('客户编号', style: TextStyle(color: p.mutedFg, fontSize: 13)),
          const SizedBox(height: 6),
          TextField(
            controller: _id,
            enabled: !_busy,
            autofocus: _id.text.isEmpty,
            textInputAction: TextInputAction.done,
            onSubmitted: (_) => _connect(),
            decoration: const InputDecoration(hintText: '客户装好后显示的编号，例如 66214413', border: OutlineInputBorder()),
          ),
          const SizedBox(height: 20),
          Text('连接的智能体', style: TextStyle(color: p.mutedFg, fontSize: 13)),
          const SizedBox(height: 6),
          _option(const _Choice.create(SessionKind.claude), SessionKind.claude, '新建 Claude Code', '开一个新的对话来处理这台电脑'),
          _option(const _Choice.create(SessionKind.codex), SessionKind.codex, '新建 Codex', '开一个新的对话来处理这台电脑'),
          _option(const _Choice.create(SessionKind.harness), SessionKind.harness, '新建 DeepSeek', '开一个新的对话来处理这台电脑'),
          _option(const _Choice.create(SessionKind.agy), SessionKind.agy, '新建 Antigravity', '开一个新的对话来处理这台电脑'),
          if (existing.isNotEmpty) ...[
            const SizedBox(height: 14),
            Text('或接着用已有的对话', style: TextStyle(color: p.mutedFg, fontSize: 13)),
            const SizedBox(height: 6),
            for (final s in existing) _option(_Choice.existing(s.paneId), s.kind, s.title.isEmpty ? '未命名对话' : s.title, shortPath(s.cwd)),
            if (hiddenCount > 0 || _showAll)
              TextButton(
                onPressed: () => setState(() => _showAll = !_showAll),
                child: Text(_showAll ? '收起' : '显示全部（还有 $hiddenCount 个）'),
              ),
          ],
          const SizedBox(height: 24),
          FilledButton(
            onPressed: _busy ? null : _connect,
            style: FilledButton.styleFrom(minimumSize: const Size.fromHeight(48)),
            child: _busy
                ? Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                    const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)),
                    const SizedBox(width: 10),
                    Text(_busyText),
                  ])
                : const Text('连接'),
          ),
          const SizedBox(height: 10),
          Text('会自动登录客户电脑的远程桌面，并让所选智能体能在这台电脑上执行命令。', style: TextStyle(color: p.mutedFg, fontSize: 12)),
        ],
      ),
    );
  }

  Widget _option(_Choice c, SessionKind kind, String title, String subtitle) {
    final p = Palette.of(context);
    final selected = _choice == c;
    return Padding(
      padding: const EdgeInsets.only(bottom: 6),
      child: Material(
        color: selected ? p.accent : p.card,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10), side: BorderSide(color: selected ? p.fg.withValues(alpha: 0.5) : p.border)),
        child: InkWell(
          borderRadius: BorderRadius.circular(10),
          onTap: _busy ? null : () => setState(() => _choice = c),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
            child: Row(children: [
              AgentIcon(kind: kind, size: 24),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(title, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 15)),
                  Text(subtitle, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: p.mutedFg, fontSize: 12)),
                ]),
              ),
              if (selected) const Icon(Icons.check_rounded, size: 20),
            ]),
          ),
        ),
      ),
    );
  }

  // ---------------- 第二步：上画面、下对话 ----------------

  Widget _viewer(BuildContext context) {
    final app = AppScope.of(context);
    final p = Palette.of(context);
    final info = _info!;
    final found = app.overview?.find(_paneId!);
    final st = _status;
    final statusText = st == null
        ? '正在连接…'
        : st.error != null
        ? '连接失败：${st.error}'
        : st.online
        ? (_viewOnly ? '已连接 · 只看' : '已连接 · 操控中')
        : '正在连接…';
    final statusColor = st?.error != null
        ? p.destructive
        : st?.online == true
        ? (_viewOnly ? p.done : p.working)
        : p.mutedFg;

    return PopScope(
      canPop: !_fullscreen,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop && _fullscreen) _setFullscreen(false);
      },
      child: Scaffold(
        backgroundColor: Colors.black,
        appBar: _fullscreen
            ? null
            : AppBar(
                title: Text('远程协助 · ${info.name}', style: const TextStyle(fontSize: 16)),
                actions: [
                  IconButton(tooltip: '重新连接', icon: const Icon(Icons.refresh_rounded), onPressed: _reconnect),
                  IconButton(tooltip: '断开', icon: const Icon(Icons.close_rounded), onPressed: _disconnect),
                ],
              ),
        body: SafeArea(
          child: Column(
            children: [
              // 画面区：全屏时占满，否则和下面的对话各占一半。位置不变，切换全屏不会重建 WebView（不会掉线）
              Expanded(
                flex: _fullscreen ? 1 : 5,
                child: Stack(
                  children: [
                    Positioned.fill(
                      child: RemoteView(key: ValueKey(_viewKey), url: info.viewerUrl, password: info.password, controller: _view),
                    ),
                    Positioned(
                      left: 8,
                      top: 8,
                      child: IgnorePointer(child: _Chip(text: statusText, color: statusColor)),
                    ),
                    if (_fullscreen)
                      Positioned(
                        right: 8,
                        top: 8,
                        child: Row(children: [
                          _RoundButton(icon: _viewOnly ? Icons.visibility_rounded : Icons.touch_app_rounded, tooltip: _viewOnly ? '切换到操控' : '切换到只看', onTap: _toggleViewOnly),
                          const SizedBox(width: 8),
                          _RoundButton(icon: Icons.fullscreen_exit_rounded, tooltip: '退出全屏', onTap: () => _setFullscreen(false)),
                        ]),
                      ),
                  ],
                ),
              ),
              if (!_fullscreen) ...[
                _Toolbar(viewOnly: _viewOnly, onToggleViewOnly: _toggleViewOnly, onFullscreen: () => _setFullscreen(true)),
                Expanded(
                  flex: 5,
                  child: Container(
                    color: p.bg,
                    child: found == null
                        ? Center(child: Text('这个对话已经关闭', style: TextStyle(color: p.mutedFg)))
                        : ChatView(key: ValueKey(_paneId), session: found.$1, projectId: found.$2?.id, onTerminal: null),
                  ),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

class _Toolbar extends StatelessWidget {
  const _Toolbar({required this.viewOnly, required this.onToggleViewOnly, required this.onFullscreen});
  final bool viewOnly;
  final VoidCallback onToggleViewOnly;
  final VoidCallback onFullscreen;

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Container(
      color: p.card,
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
      child: Row(
        children: [
          SegmentedButton<bool>(
            showSelectedIcon: false,
            style: const ButtonStyle(visualDensity: VisualDensity.compact),
            segments: const [
              ButtonSegment(value: true, icon: Icon(Icons.visibility_rounded, size: 18), label: Text('只看')),
              ButtonSegment(value: false, icon: Icon(Icons.touch_app_rounded, size: 18), label: Text('操控')),
            ],
            selected: {viewOnly},
            onSelectionChanged: (s) {
              if (s.first != viewOnly) onToggleViewOnly();
            },
          ),
          const Spacer(),
          TextButton.icon(onPressed: onFullscreen, icon: const Icon(Icons.fullscreen_rounded), label: const Text('全屏')),
        ],
      ),
    );
  }
}

class _Chip extends StatelessWidget {
  const _Chip({required this.text, required this.color});
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
    decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.6), borderRadius: BorderRadius.circular(12)),
    child: Row(mainAxisSize: MainAxisSize.min, children: [
      Container(width: 7, height: 7, decoration: BoxDecoration(color: color, shape: BoxShape.circle)),
      const SizedBox(width: 6),
      Flexible(child: Text(text, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Colors.white, fontSize: 12))),
    ]),
  );
}

class _RoundButton extends StatelessWidget {
  const _RoundButton({required this.icon, required this.tooltip, required this.onTap});
  final IconData icon;
  final String tooltip;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) => Tooltip(
    message: tooltip,
    child: Material(
      color: Colors.black.withValues(alpha: 0.55),
      shape: const CircleBorder(),
      child: InkWell(customBorder: const CircleBorder(), onTap: onTap, child: Padding(padding: const EdgeInsets.all(8), child: Icon(icon, color: Colors.white, size: 22))),
    ),
  );
}
