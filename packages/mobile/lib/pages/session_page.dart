import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../api/client.dart';
import '../api/models.dart';
import '../native.dart';
import '../widgets/attach.dart';
import '../slash.dart';
import '../widgets/chat_extras.dart';
import '../widgets/image_viewer.dart';
import '../widgets/harness_chat.dart';
import '../sort.dart';
import '../state.dart';
import '../theme.dart';
import '../widgets/terminal_web.dart';
import '../widgets/agent_icon.dart';
import '../widgets/common.dart';
import '../widgets/session_tile.dart';
import '../widgets/terminal.dart';

enum SessionView { terminal, chat }

/// 会话页：终端或对话。标题栏左右滑切到列表里的上一个 / 下一个会话。
class SessionPage extends StatefulWidget {
  final String paneId;
  const SessionPage({super.key, required this.paneId});

  @override
  State<SessionPage> createState() => _SessionPageState();
}

class _SessionPageState extends State<SessionPage> {
  /// 当前打开着的会话。左右滑切换时新页面先于旧页面销毁创建，旧页面不能把新页面的登记清掉。
  static String? _viewing;

  final _term = GlobalKey<TerminalPaneState>();
  SessionView? _view;
  bool _ghostty = true;
  double _dragX = 0;
  bool _dragFromEdge = false;

  /// 上一次看到的状态：看着的时候从「工作中」变成完成，提示一下。
  SessionStatus? _lastStatus;

  @override
  void initState() {
    super.initState();
    // 告诉原生端正在看这个会话：App 在前台时它的完成通知不弹（已经看到了）
    _viewing = widget.paneId;
    Native.setViewing(widget.paneId);
    // 每个会话单独记住上次看的是终端还是对话：返回再进来还是那个视图
    SharedPreferences.getInstance().then((p) {
      if (mounted) setState(() => _ghostty = p.getBool('ghosttyTerminal') ?? true);
      if (_view == null && mounted) {
        final saved = p.getString('view:${widget.paneId}') ?? p.getString('view');
        setState(() => _view = saved == 'chat' ? SessionView.chat : SessionView.terminal);
      }
    });
  }

  @override
  void dispose() {
    if (_viewing == widget.paneId) {
      _viewing = null;
      Native.setViewing(null);
    }
    super.dispose();
  }

  /// 看着的会话完成了：轻震一下并提示（App 在前台时系统通知不弹）。
  void _watchStatus(Session s) {
    final before = _lastStatus;
    _lastStatus = s.status;
    if (before != SessionStatus.working || s.status == SessionStatus.working || s.status == SessionStatus.blocked) return;
    if (s.status == SessionStatus.unknown && !s.isExternal) return;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      HapticFeedback.mediumImpact();
      toast(context, '${kindLabel[s.kind] ?? ''} 完成了');
    });
  }

  void _setView(SessionView v) {
    setState(() => _view = v);
    SharedPreferences.getInstance().then((p) => p.setString('view:${widget.paneId}', v.name));
  }

  /// 换到相邻的会话：新页面从滑动的方向进来。
  void _go(String paneId, bool forward) {
    HapticFeedback.selectionClick();
    Navigator.of(context).pushReplacement(
      PageRouteBuilder(
        transitionDuration: const Duration(milliseconds: 260),
        reverseTransitionDuration: const Duration(milliseconds: 220),
        pageBuilder: (_, _, _) => SessionPage(paneId: paneId),
        transitionsBuilder: (_, anim, _, child) => SlideTransition(
          position: Tween(begin: Offset(forward ? 1 : -1, 0), end: Offset.zero).animate(CurvedAnimation(parent: anim, curve: Curves.easeOutCubic)),
          child: child,
        ),
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final p = Palette.of(context);
    final found = app.overview?.find(widget.paneId);
    if (app.overview == null) return const Scaffold(body: Center(child: CircularProgressIndicator(strokeWidth: 2)));
    if (found == null) {
      return Scaffold(
        appBar: AppBar(),
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Text('这个会话已经关闭', style: TextStyle(fontSize: 16)),
              const SizedBox(height: 6),
              Text('它可能被归档，或在电脑上被关掉了。', style: TextStyle(color: p.mutedFg)),
            ],
          ),
        ),
      );
    }
    final (s, project) = found;
    _watchStatus(s);
    final view = !s.supportsTerminal
        ? SessionView.chat
        : !s.supportsChat
        ? SessionView.terminal
        : (_view ?? SessionView.terminal);
    final order = navigationOrder(app.overview!, app.projectSort, app.unassignedSort);
    final i = order.indexWhere((x) => x.paneId == s.paneId);
    final prev = i > 0 ? order[i - 1].paneId : null;
    final next = i >= 0 && i < order.length - 1 ? order[i + 1].paneId : null;
    final status = statusLabel[s.status];
    final statusColor = switch (s.status) {
      SessionStatus.working => p.working,
      SessionStatus.blocked => p.blocked,
      SessionStatus.done => p.done,
      _ => p.mutedFg,
    };
    // 安卓端直接用 WebView 跑网页的 ghostty-web 引擎；其他平台保留原生 xterm 作为后备。
    final ghosttyWeb = defaultTargetPlatform == TargetPlatform.android && !kIsWeb && _ghostty;

    return Scaffold(
      resizeToAvoidBottomInset: true,
      body: SafeArea(
        child: Column(
          children: [
            // 标题栏：左右滑切换会话
            GestureDetector(
              onHorizontalDragStart: (d) => _dragFromEdge = d.localPosition.dx < 28 || d.localPosition.dx > MediaQuery.sizeOf(context).width - 28,
              onHorizontalDragUpdate: (d) {
                if (_dragFromEdge) return; // 屏幕边缘的滑动留给系统的返回手势
                setState(() => _dragX += d.delta.dx);
              },
              onHorizontalDragEnd: (d) {
                final dx = _dragX;
                setState(() => _dragX = 0);
                if ((dx > 60 || d.primaryVelocity! > 600) && prev != null) _go(prev, false);
                if ((dx < -60 || d.primaryVelocity! < -600) && next != null) _go(next, true);
              },
              child: Container(
                padding: const EdgeInsets.fromLTRB(4, 4, 4, 6),
                decoration: BoxDecoration(
                  border: Border(bottom: BorderSide(color: p.border)),
                ),
                child: Row(
                  children: [
                    IconButton(icon: const Icon(Icons.arrow_back_rounded), onPressed: () => Navigator.pop(context)),
                    Hero(
                      tag: 'icon-${s.paneId}',
                      child: AgentIcon(kind: s.kind, status: s.status, size: 32),
                    ),
                    const SizedBox(width: 10),
                    Expanded(
                      child: AnimatedSlide(
                        offset: Offset(_dragX / 400, 0),
                        duration: _dragX == 0 ? const Duration(milliseconds: 200) : Duration.zero,
                        // 点标题改名（电脑上 herdr 侧栏 / 原版 DeepSeek 里同步显示）
                        child: GestureDetector(
                          behavior: HitTestBehavior.opaque,
                          onTap: () => renameSession(context, s),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Row(
                                children: [
                                  Flexible(
                                    child: Text(
                                      s.title,
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w500),
                                    ),
                                  ),
                                  const SizedBox(width: 4),
                                  Icon(Icons.edit_outlined, size: 13, color: p.mutedFg),
                                ],
                              ),
                              Text.rich(
                                TextSpan(
                                  children: [
                                    TextSpan(text: project?.note ?? project?.name ?? '未归属'),
                                    if (status != null) ...[
                                      const TextSpan(text: ' · '),
                                      TextSpan(
                                        text: s.status == SessionStatus.working ? '$status…' : status,
                                        style: TextStyle(color: statusColor, fontWeight: FontWeight.w600),
                                      ),
                                    ],
                                  ],
                                ),
                                maxLines: 1,
                                overflow: TextOverflow.ellipsis,
                                style: TextStyle(fontSize: 12, color: p.mutedFg),
                              ),
                            ],
                          ),
                        ),
                      ),
                    ),
                    if (s.supportsTerminal && s.supportsChat)
                      SegmentedSwitch(value: view, options: const {SessionView.terminal: '终端', SessionView.chat: '对话'}, onChanged: _setView),
                    IconButton(icon: const Icon(Icons.more_vert_rounded), onPressed: () => sessionMenu(context, s, project)),
                  ],
                ),
              ),
            ),
            // 状态条：工作中是一条走动的进度条，需处理是红条。高度固定，状态变化时终端不会跟着改尺寸
            SizedBox(
              height: 2,
              child: s.status == SessionStatus.working
                  ? LinearProgressIndicator(minHeight: 2, color: p.working, backgroundColor: p.working.withValues(alpha: 0.15))
                  : s.status == SessionStatus.blocked
                  ? ColoredBox(color: p.blocked)
                  : null,
            ),
            Expanded(
              child: s.isHarness
                  ? HarnessChat(connection: app.conn, sessionId: harnessSessionId(s))
                  : AnimatedSwitcher(
                duration: const Duration(milliseconds: 220),
                child: s.restoreError != null
                    ? _RestoreError(session: s)
                    : view == SessionView.terminal
                    ? Column(
                        key: const ValueKey('terminal'),
                        children: [
                          Expanded(
                            child: ghosttyWeb
                                ? TerminalWeb(connection: app.conn, paneId: s.paneId)
                                : TerminalPane(key: _term, paneId: s.paneId),
                          ),
                          if (!ghosttyWeb && s.supportsKeys) KeyBar(term: _term, paneId: s.paneId),
                        ],
                      )
                    : ChatView(
                        key: const ValueKey('chat'),
                        session: s,
                        projectId: project?.id,
                        onTerminal: s.supportsTerminal ? () => _setView(SessionView.terminal) : null,
                      ),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _RestoreError extends StatelessWidget {
  final Session session;
  const _RestoreError({required this.session});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const Text('这个会话没能恢复', style: TextStyle(fontSize: 16, fontWeight: FontWeight.w500)),
            const SizedBox(height: 8),
            Text(
              '启动目录 ${session.cwd} 已经不存在，herdr 重启时只保留了位置。把目录放回去后在电脑上重启这个会话，或者直接关闭它。',
              textAlign: TextAlign.center,
              style: TextStyle(color: p.mutedFg),
            ),
            const SizedBox(height: 16),
            OutlinedButton(onPressed: () => closeSession(context, session), child: const Text('关闭这个会话')),
          ],
        ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// 对话
// ---------------------------------------------------------------------------

class ChatView extends StatefulWidget {
  final Session session;

  /// 所在的项目：对话里的图片只能显示项目内的。
  final String? projectId;
  final VoidCallback? onTerminal;
  const ChatView({super.key, required this.session, required this.projectId, required this.onTerminal});

  @override
  State<ChatView> createState() => _ChatViewState();
}

/// 输入框里待发送的附件：选好就开始上传，发送时附上电脑上的路径。
class _Attachment {
  final LocalFile file;
  Uploaded? uploaded;
  String? error;
  _Attachment(this.file);
}

class _ChatViewState extends State<ChatView> {
  final _input = TextEditingController();
  late final AppState _app;
  bool _sending = false;
  bool _cancelling = false;
  final List<_Attachment> _attachments = [];

  void _add(List<LocalFile> files) {
    if (widget.session.isHarness) {
      if (files.isNotEmpty) toast(context, 'Harness 附件上传尚未接入，请先发送文本消息');
      return;
    }
    for (final f in files) {
      final a = _Attachment(f);
      setState(() => _attachments.add(a));
      _app.api
          .uploadForSession(widget.session.paneId, f)
          .then((u) => mounted ? setState(() => a.uploaded = u) : null, onError: (e) => mounted ? setState(() => a.error = e.toString()) : null);
    }
  }

  Future<void> _pasteFile() async {
    final f = await Native.clipboardFile();
    if (f == null) {
      if (mounted) toast(context, '剪贴板里没有图片或文件');
      return;
    }
    _add([f]);
  }

  final _focus = FocusNode();

  @override
  void initState() {
    super.initState();
    _app = AppScope.read(context);
    _app.watch(widget.session.paneId);
    // 先显示其他设备（或上次）留下的草稿
    _input.text = _app.drafts[widget.session.paneId] ?? '';
    _poll = Timer.periodic(const Duration(milliseconds: 1500), (_) => _refreshLive());
    _input.addListener(_onInput);
    _loadCommands();
  }

  // 终端类智能体工作中或等待处理时：轮询正在做什么、需要选择什么（串行，不堆积）
  Timer? _poll;
  LiveState _live = LiveState.empty;
  bool _liveBusy = false;

  // 发过斜杠命令后一小段时间，主动读终端画面（菜单可能已弹出，但会话状态不是「等待」）
  DateTime _probeUntil = DateTime.fromMillisecondsSinceEpoch(0);
  bool get _probing => DateTime.now().isBefore(_probeUntil);
  void _startProbe() => _probeUntil = DateTime.now().add(const Duration(seconds: 15));

  // 斜杠命令列表（只有 Claude / Codex 有），缓存 1 分钟
  List<SlashCommand> _commands = const [];
  DateTime _commandsAt = DateTime.fromMillisecondsSinceEpoch(0);
  bool get _slashAgent => const {SessionKind.claude, SessionKind.codex}.contains(widget.session.kind) && !widget.session.isExternal;

  Future<void> _loadCommands() async {
    if (!_slashAgent || DateTime.now().difference(_commandsAt) < const Duration(minutes: 1)) return;
    _commandsAt = DateTime.now();
    try {
      final list = await _app.api.commands(widget.session.paneId);
      if (mounted) setState(() => _commands = list);
    } catch (_) {
      // 取不到就不弹列表，不影响输入
    }
  }

  List<SlashCommand> get _slashItems {
    final q = slashQuery(_input.text);
    return q == null || !_slashAgent ? const [] : filterCommands(_commands, q);
  }

  bool get _terminalAgent => const {SessionKind.claude, SessionKind.codex, SessionKind.pi, SessionKind.agy}.contains(widget.session.kind) && !widget.session.isExternal;
  bool get _liveActive => _terminalAgent && (widget.session.status == SessionStatus.working || widget.session.status == SessionStatus.blocked || _probing);

  Future<void> _refreshLive() async {
    if (!_liveActive) {
      if (_live != LiveState.empty && mounted) setState(() => _live = LiveState.empty);
      return;
    }
    if (_liveBusy) return;
    _liveBusy = true;
    try {
      final probing = _probing;
      final next = await _app.api.live(widget.session.paneId, probe: probing);
      // 菜单 / 面板还开着就继续读，直到它被关掉
      if (probing && (next.prompt != null || next.needsTerminal)) _startProbe();
      if (mounted && _liveActive) setState(() => _live = next);
    } catch (_) {
      // 读不到就保持上一次的状态
    } finally {
      _liveBusy = false;
    }
  }

  Future<void> _answer(List<int> picks, String fingerprint) async {
    try {
      await _app.api.choose(widget.session.paneId, picks, fingerprint);
    } catch (e) {
      if (mounted) toast(context, e.toString());
    }
    await _refreshLive();
  }

  Future<void> _closePanel() async {
    try {
      await _app.api.keys(widget.session.paneId, ['esc']);
    } catch (e) {
      if (mounted) toast(context, e.toString());
    }
    _probeUntil = DateTime.fromMillisecondsSinceEpoch(0);
    if (mounted) setState(() => _live = LiveState.empty);
    await _refreshLive();
  }

  Future<void> _cancelPrompt() async {
    try {
      await _app.api.keys(widget.session.paneId, ['esc']);
    } catch (e) {
      if (mounted) toast(context, e.toString());
    }
    await _refreshLive();
  }

  void _onInput() {
    if (slashQuery(_input.text) != null) _loadCommands();
    setState(() {}); // 命令列表随输入过滤
  }

  @override
  void dispose() {
    _input.removeListener(_onInput);
    _poll?.cancel();
    _focus.dispose();
    _app.unwatch(widget.session.paneId);
    _input.dispose();
    super.dispose();
  }

  bool get _uploading => _attachments.any((a) => a.uploaded == null && a.error == null);
  bool get _generating => (widget.session.isHarness || widget.session.isAgyDesktop) && widget.session.status == SessionStatus.working;
  // 终端类智能体工作中：发送键照旧（可以排队发消息），旁边另加「停止」（相当于按 Esc）
  bool get _canStopTerminal => _terminalAgent && widget.session.status == SessionStatus.working;

  Future<void> _cancel() async {
    if (_cancelling) return;
    setState(() => _cancelling = true);
    await run(context, () => _app.api.cancel(widget.session.paneId));
    if (mounted) setState(() => _cancelling = false);
  }

  Future<void> _send() async {
    final text = _input.text.trim();
    final files = [for (final a in _attachments) ?a.uploaded?.path];
    if ((text.isEmpty && files.isEmpty) || _sending || _uploading || _generating || _cancelling || !widget.session.supportsChat) return;
    setState(() => _sending = true);
    final slash = _slashAgent && isSlashCommand(text);
    final ok = await run(context, () => _app.api.prompt(widget.session.paneId, text, files).then((_) => true));
    if (ok == true && slash) _startProbe();
    if (!mounted) return;
    setState(() => _sending = false);
    if (ok == true) {
      _input.clear();
      _app.clearDraft(widget.session.paneId);
      setState(() => _attachments.clear());
    }
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final p = Palette.of(context);
    // 别的设备改了草稿：没在输入时跟着变
    final remote = app.drafts[widget.session.paneId] ?? '';
    if (!_focus.hasFocus && remote != _input.text) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && !_focus.hasFocus && remote != _input.text) {
          _input.value = TextEditingValue(text: remote, selection: TextSelection.collapsed(offset: remote.length));
        }
      });
    }
    final t = app.transcripts[widget.session.paneId];
    final entries = t?.entries ?? const [];
    final blocks = groupTurns(entries);
    return Column(
      children: [
        Expanded(
          child: t == null || !t.loaded
              ? const Center(child: CircularProgressIndicator(strokeWidth: 2))
              : entries.isEmpty
              ? Center(
                  child: Text(t.conversationId == null ? '还没有对话记录' : '还没有消息', style: TextStyle(color: p.mutedFg)),
                )
              // 从底部开始排列，新消息出现在最下面
              : ListView.builder(
                  reverse: true,
                  padding: const EdgeInsets.fromLTRB(12, 12, 12, 8),
                  itemCount: blocks.length,
                  itemBuilder: (context, i) {
                    final b = blocks[blocks.length - 1 - i];
                    return b is TranscriptEntry
                        ? _Bubble(entry: b, projectId: widget.projectId, kind: widget.session.kind)
                        : _AgentTurn(run: b as List<TranscriptEntry>, kind: widget.session.kind);
                  },
                ),
        ),
        if (widget.session.isHarness && (app.overview?.harness?.online == false || widget.session.status == SessionStatus.blocked))
          Padding(
            padding: const EdgeInsets.all(12),
            child: Text(
              app.overview?.harness?.online == false ? 'Harness 连接中断，历史保留，恢复后会重新同步。' : 'Harness 正在等待确认，请在原版 Harness 界面处理。',
              style: TextStyle(fontSize: 12, color: p.blocked),
            ),
          ),
        if (widget.session.isAgyDesktop && widget.session.readOnly)
          Padding(
            padding: const EdgeInsets.all(12),
            child: Text(
              app.overview?.agyDesktop?.error ?? 'Antigravity 桌面版当前为只读模式，需先在本机终端执行 agy acp --app-data-dir antigravity --login。',
              style: TextStyle(fontSize: 12, color: p.mutedFg),
            ),
          ),
        if (_liveActive && _live.prompt != null)
          Flexible(
            flex: 0,
            child: SingleChildScrollView(
              child: PromptCard(
                prompt: _live.prompt!,
                onAnswer: (picks) => _answer(picks, _live.prompt!.fingerprint),
                onCancel: _cancelPrompt,
              ),
            ),
          )
        else if (_liveActive && _live.needsTerminal && _live.screenText != null)
          TerminalPanel(
            text: _live.screenText!,
            onTerminal: widget.onTerminal,
            onClose: _closePanel,
          )
        else if (_liveActive && _live.activity != null && widget.session.status == SessionStatus.working)
          ActivityLine(text: _live.activity!),
        if (widget.session.status == SessionStatus.blocked && widget.onTerminal != null && !(_terminalAgent && _live.prompt != null))
          Material(
            color: p.blocked.withValues(alpha: 0.12),
            child: InkWell(
              onTap: widget.onTerminal,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
                child: Row(
                  children: [
                    Icon(Icons.pan_tool_alt_outlined, size: 18, color: p.blocked),
                    const SizedBox(width: 8),
                    Expanded(
                      child: Text('在等你确认权限或选择选项', style: TextStyle(color: p.blocked)),
                    ),
                    Text(
                      '去终端处理',
                      style: TextStyle(color: p.blocked, fontWeight: FontWeight.w600),
                    ),
                  ],
                ),
              ),
            ),
          ),
        if (!widget.session.readOnly) Container(
          decoration: BoxDecoration(
            color: p.card,
            border: Border(top: BorderSide(color: p.border)),
          ),
          padding: const EdgeInsets.fromLTRB(4, 8, 8, 8),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (_slashItems.isNotEmpty)
                SlashMenu(
                  items: _slashItems,
                  onPick: (c) {
                    final t = '/${c.name} ';
                    _input.value = TextEditingValue(text: t, selection: TextSelection.collapsed(offset: t.length));
                    _app.setDraft(widget.session.paneId, t);
                  },
                ),
              if (_attachments.isNotEmpty)
                SizedBox(
                  height: 72,
                  child: ListView(
                    scrollDirection: Axis.horizontal,
                    padding: const EdgeInsets.fromLTRB(8, 0, 0, 8),
                    children: [for (final a in _attachments) _AttachmentChip(a: a, onRemove: () => setState(() => _attachments.remove(a)))],
                  ),
                ),
              Row(
                crossAxisAlignment: CrossAxisAlignment.end,
                children: [
                  if (!widget.session.isHarness) IconButton(
                    tooltip: '添加图片或文件',
                    icon: const Icon(Icons.add_circle_outline_rounded),
                    onPressed: () async => _add(await pickAttachments(context)),
                  ),
                  Expanded(
                    child: TextField(
                      controller: _input,
                      focusNode: _focus,
                      onChanged: (v) => _app.setDraft(widget.session.paneId, v),
                      minLines: 1,
                      maxLines: 6,
                      textInputAction: TextInputAction.newline,
                      // 输入法里插入的图片（剪贴板图片、表情图）直接作为附件
                      contentInsertionConfiguration: ContentInsertionConfiguration(
                        onContentInserted: (c) {
                          final data = c.data;
                          if (data != null) _add([LocalFile.bytes('image.${c.mimeType.split('/').last}', data, mime: c.mimeType)]);
                        },
                      ),
                      // 长按菜单里加上「粘贴图片 / 文件」（系统的粘贴只认文字）
                      contextMenuBuilder: (context, state) => AdaptiveTextSelectionToolbar.buttonItems(
                        anchors: state.contextMenuAnchors,
                        buttonItems: [
                          ...state.contextMenuButtonItems,
                          ContextMenuButtonItem(
                            label: '粘贴图片',
                            onPressed: () {
                              state.hideToolbar();
                              _pasteFile();
                            },
                          ),
                        ],
                      ),
                      decoration: InputDecoration(
                        hintText: '发消息给 ${kindLabel[widget.session.kind]}…',
                        contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
                      ),
                    ),
                  ),
                  const SizedBox(width: 6),
                  if (_canStopTerminal)
                    Padding(
                      padding: const EdgeInsets.only(right: 4),
                      child: IconButton.outlined(
                        key: const Key('stop-button'),
                        tooltip: '停止',
                        onPressed: _cancelling ? null : _cancel,
                        icon: _cancelling
                            ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                            : const Icon(Icons.stop_rounded),
                      ),
                    ),
                  IconButton.filled(
                    tooltip: _generating ? '停止生成' : '发送',
                    onPressed: _generating
                        ? (_cancelling ? null : _cancel)
                        : (_sending || _uploading || _cancelling || !widget.session.supportsChat ? null : _send),
                    icon: _cancelling || (_sending && !_generating)
                        ? const SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2))
                        : Icon(_generating ? Icons.stop_rounded : Icons.arrow_upward_rounded),
                  ),
                ],
              ),
            ],
          ),
        ),
      ],
    );
  }
}

class _AttachmentChip extends StatelessWidget {
  final _Attachment a;
  final VoidCallback onRemove;
  const _AttachmentChip({required this.a, required this.onRemove});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final preview = a.file.preview;
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: Stack(
        clipBehavior: Clip.none,
        children: [
          ClipRRect(
            borderRadius: BorderRadius.circular(10),
            child: Container(
              width: preview != null ? 64 : 140,
              height: 64,
              color: p.muted,
              child: preview != null
                  ? Image.memory(preview, fit: BoxFit.cover)
                  : Padding(
                      padding: const EdgeInsets.all(8),
                      child: Row(
                        children: [
                          Icon(
                            a.file.isVideo ? Icons.play_circle_outline_rounded : Icons.insert_drive_file_outlined,
                            size: 20,
                            color: p.mutedFg,
                          ),
                          const SizedBox(width: 6),
                          Expanded(
                            child: Text(a.file.name, maxLines: 2, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 11)),
                          ),
                        ],
                      ),
                    ),
            ),
          ),
          if (a.uploaded == null && a.error == null)
            Positioned.fill(
              child: Container(
                decoration: BoxDecoration(color: Colors.black38, borderRadius: BorderRadius.circular(10)),
                child: const Center(
                  child: SizedBox.square(dimension: 18, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white)),
                ),
              ),
            ),
          if (a.error != null)
            Positioned.fill(
              child: Tooltip(
                message: a.error!,
                child: Container(
                  decoration: BoxDecoration(color: p.destructive.withValues(alpha: 0.5), borderRadius: BorderRadius.circular(10)),
                  child: const Icon(Icons.error_outline_rounded, color: Colors.white),
                ),
              ),
            ),
          Positioned(
            right: -6,
            top: -6,
            child: GestureDetector(
              onTap: onRemove,
              child: Container(
                decoration: BoxDecoration(
                  color: p.fg,
                  shape: BoxShape.circle,
                  border: Border.all(color: p.card, width: 2),
                ),
                padding: const EdgeInsets.all(2),
                child: Icon(Icons.close_rounded, size: 12, color: p.bg),
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _Bubble extends StatelessWidget {
  final TranscriptEntry entry;
  final String? projectId;
  final SessionKind kind;
  const _Bubble({required this.entry, required this.projectId, required this.kind});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final e = entry;
    switch (e) {
      case UserEntry():
        final app = AppScope.read(context);
        return Padding(
          padding: const EdgeInsets.only(top: 6, bottom: 6),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisAlignment: MainAxisAlignment.end,
            children: [
              Flexible(
                child: Container(
                  margin: const EdgeInsets.only(left: 36),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.end,
              children: [
                // 发过的图片：缩略图，点开看大图
                if (e.images.isNotEmpty && projectId != null)
                  Padding(
                    padding: const EdgeInsets.only(bottom: 4),
                    child: Wrap(
                      spacing: 6,
                      runSpacing: 6,
                      alignment: WrapAlignment.end,
                      children: [
                        for (final path in e.images)
                          Builder(
                            builder: (context) {
                              final img = NetworkImage(app.api.imageUrl(projectId!, path).toString(), headers: app.conn.headers);
                              return GestureDetector(
                                onTap: () => ImageViewer.open(context, img, title: path.split('/').last),
                                child: ClipRRect(
                                  borderRadius: BorderRadius.circular(12),
                                  child: Image(
                                    image: img,
                                    width: 120,
                                    height: 120,
                                    fit: BoxFit.cover,
                                    errorBuilder: (_, _, _) => Container(
                                      width: 120,
                                      height: 120,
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
                if (e.text.isNotEmpty)
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                    decoration: BoxDecoration(color: p.secondary, borderRadius: BorderRadius.circular(16)),
                    child: SelectableText(e.text, style: const TextStyle(fontSize: 15, height: 1.45)),
                  ),
                if (e.text.isNotEmpty) CopyIconButton(key: const Key('copy-user'), text: e.text, tooltip: '复制这条消息'),
              ],
            ),
                ),
              ),
              const SizedBox(width: 8),
              Container(
                key: const Key('user-avatar'),
                width: 28,
                height: 28,
                decoration: BoxDecoration(color: p.secondary, shape: BoxShape.circle, border: Border.all(color: p.border)),
                child: Icon(Icons.person_rounded, size: 17, color: p.mutedFg),
              ),
            ],
          ),
        );
      case AssistantEntry():
        return _AssistantBubble(text: e.text);
      case ToolEntry():
        final app = AppScope.read(context);
        return ToolRow(
          entry: e,
          // 图片要带登录 Cookie
          imageFor: (path) => NetworkImage(app.conn.url(path).toString(), headers: app.conn.headers),
        );
    }
  }
}

/// 把对话分成块：用户消息单独一块；连续的助手文字和工具调用合成一轮（一个头像 + 名字 + 时间）。
List<Object> groupTurns(List<TranscriptEntry> entries) {
  final out = <Object>[];
  List<TranscriptEntry>? run;
  for (final e in entries) {
    if (e is UserEntry) {
      run = null;
      out.add(e);
    } else {
      if (run == null) {
        run = [];
        out.add(run);
      }
      run.add(e);
    }
  }
  return out;
}

String? _clock(String? iso) {
  final t = iso == null ? null : DateTime.tryParse(iso)?.toLocal();
  return t == null ? null : '${t.hour.toString().padLeft(2, '0')}:${t.minute.toString().padLeft(2, '0')}';
}

/// 助手的一轮：每一段聊天文字各带一个智能体头像（圈在气泡里）；工具调用不带头像，圈进缩进对齐的卡片里。
class _AgentTurn extends StatelessWidget {
  final List<TranscriptEntry> run;
  final SessionKind kind;
  const _AgentTurn({required this.run, required this.kind});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final app = AppScope.read(context);
    final rows = <Widget>[];
    var tools = <ToolEntry>[];
    void flush() {
      if (tools.isEmpty) return;
      rows.add(
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 3),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              const SizedBox(width: 36), // 和头像对齐，但不显示头像
              Expanded(child: _ToolCard(tools: tools, imageFor: (path) => NetworkImage(app.conn.url(path).toString(), headers: app.conn.headers))),
            ],
          ),
        ),
      );
      tools = [];
    }

    for (final e in run) {
      if (e is ToolEntry) {
        tools.add(e);
      } else if (e is AssistantEntry) {
        flush();
        final time = _clock(e.time);
        rows.add(
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                AgentIcon(key: const Key('assistant-avatar'), kind: kind, size: 28),
                const SizedBox(width: 8),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      _AssistantBubble(text: e.text),
                      Row(
                        children: [
                          if (time != null) Padding(padding: const EdgeInsets.only(left: 4), child: Text(time, style: TextStyle(fontSize: 11, color: p.mutedFg))),
                          CopyIconButton(key: const Key('copy-assistant'), text: e.text, tooltip: '复制这条回复'),
                        ],
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        );
      }
    }
    flush();
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: rows);
  }
}

/// 一组连续的工具调用，圈在一个卡片里。
class _ToolCard extends StatelessWidget {
  final List<ToolEntry> tools;
  final ImageProvider Function(String path) imageFor;
  const _ToolCard({required this.tools, required this.imageFor});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Container(
      key: const Key('tool-card'),
      width: double.infinity,
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      decoration: BoxDecoration(
        color: p.muted.withValues(alpha: 0.35),
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: p.border),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [for (final t in tools) ToolRow(key: ValueKey(t.id), entry: t, imageFor: imageFor)]),
    );
  }
}

/// 助手的聊天文字，圈在气泡里。
class _AssistantBubble extends StatelessWidget {
  final String text;
  const _AssistantBubble({required this.text});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Container(
      key: const Key('assistant-bubble'),
      margin: const EdgeInsets.only(bottom: 2),
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
      decoration: BoxDecoration(
        color: p.card,
        borderRadius: const BorderRadius.only(topLeft: Radius.circular(4), topRight: Radius.circular(16), bottomLeft: Radius.circular(16), bottomRight: Radius.circular(16)),
        border: Border.all(color: p.border),
      ),
      child: MarkdownBody(
        data: text,
        selectable: true,
        builders: {'pre': CodeBlockBuilder(p)},
        styleSheet: MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
          p: const TextStyle(fontSize: 15, height: 1.55),
          code: TextStyle(fontFamily: mono, fontSize: 13, backgroundColor: p.muted),
          codeblockDecoration: BoxDecoration(color: p.muted, borderRadius: BorderRadius.circular(10), border: Border.all(color: p.border)),
          codeblockPadding: const EdgeInsets.all(12),
          blockquoteDecoration: BoxDecoration(border: Border(left: BorderSide(color: p.border, width: 3))),
          tableBorder: TableBorder.all(color: p.border),
        ),
      ),
    );
  }
}
