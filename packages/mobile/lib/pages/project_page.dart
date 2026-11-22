import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import '../api/models.dart';
import '../chat_rooms.dart';
import '../project_doc.dart';
import '../sort.dart';
import '../state.dart';
import '../theme.dart';
import '../widgets/agent_icon.dart';
import '../widgets/common.dart';
import '../widgets/session_tile.dart';
import 'chatroom_page.dart';
import 'files_page.dart';
import 'remote_assist_page.dart';

/// 项目页：概览（描述和 PROJECT.md）、对话、远程（绑定的客户机器）、聊天室、任务。
class ProjectPage extends StatefulWidget {
  final String projectId;

  /// 管理聊天室房间用的连接（测试里换成假的）。
  final ChatRoomOps? chatOps;
  const ProjectPage({super.key, required this.projectId, this.chatOps});

  static void open(BuildContext context, String projectId) => Navigator.of(context).push(MaterialPageRoute(builder: (_) => ProjectPage(projectId: projectId)));

  @override
  State<ProjectPage> createState() => _ProjectPageState();
}

class _ProjectPageState extends State<ProjectPage> with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 5, vsync: this);
  late final AppState _app;
  late final ChatRoomOps _ops;
  String? _doc;
  bool _docExists = false;
  List<ProjectMachine>? _online;
  Map<String, String> _roomProject = const {};
  Map<String, String> _roomPurpose = const {};
  Timer? _poll;

  @override
  void initState() {
    super.initState();
    _app = AppScope.read(context);
    _ops = widget.chatOps ?? ChatRoomOps(() => connectChatSocket(_app.conn));
    _load();
    // PROJECT.md 里 agent 会写任务记录；机器随时上下线。8 秒刷新一次。
    _poll = Timer.periodic(const Duration(seconds: 8), (_) => _load());
  }

  @override
  void dispose() {
    _poll?.cancel();
    _tabs.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    try {
      final d = await _app.api.projectDoc(widget.projectId);
      if (mounted && (d.content != _doc || d.exists != _docExists)) {
        setState(() {
          _doc = d.content;
          _docExists = d.exists;
        });
      }
    } catch (_) {}
    try {
      final r = await _app.api.chatRoomProjects();
      if (mounted) {
        setState(() {
          _roomProject = r.projects;
          _roomPurpose = r.purposes;
        });
      }
    } catch (_) {}
    try {
      final m = await _app.api.remoteMachines();
      if (mounted) setState(() => _online = m);
    } catch (_) {
      // 没配置远程协助时取不到，机器就都显示「离线」
    }
  }

  Project? _project(BuildContext context) {
    final o = AppScope.of(context).overview;
    for (final p in o?.projects ?? const <Project>[]) {
      if (p.id == widget.projectId) return p;
    }
    return null;
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final project = _project(context);
    if (project == null) {
      return Scaffold(
        appBar: AppBar(),
        body: Center(
          child: Text('找不到这个项目', style: TextStyle(color: p.mutedFg)),
        ),
      );
    }
    final sessions = project.sessions.where((s) => !s.hidden).toList();
    final chats = sessions.where((s) => !isRemoteSession(s)).toList();
    final remotes = sessions.where(isRemoteSession).toList();
    final rooms = [
      for (final e in _roomProject.entries)
        if (e.value == project.id) e.key,
    ];
    final open = _doc == null ? 0 : countOpenTasks(_doc!);
    Tab tab(String t, int n) => Tab(text: n > 0 ? '$t $n' : t);
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              project.note ?? project.name,
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600),
            ),
            Text(
              shortPath(project.path),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 11, color: p.mutedFg, fontFamily: mono),
            ),
          ],
        ),
        actions: [
          IconButton(
            tooltip: '项目文件',
            icon: Icon(Icons.folder_open_rounded, color: p.folder),
            onPressed: () => FilesPage.open(context, project),
          ),
        ],
        bottom: TabBar(
          key: const Key('project-tabs'),
          controller: _tabs,
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          tabs: [
            const Tab(text: '概览'),
            tab('对话', chats.length),
            tab('远程', remotes.length),
            tab('聊天室', rooms.length),
            tab('任务', open),
          ],
        ),
      ),
      body: TabBarView(
        controller: _tabs,
        children: [
          _OverviewTab(
            project: project,
            doc: _doc,
            exists: _docExists,
            chats: chats.length,
            working: sessions.where((s) => s.status == SessionStatus.working).length,
            blocked: sessions.where((s) => s.status == SessionStatus.blocked).length,
            rooms: rooms,
            purposes: _roomPurpose,
            onTab: (i) => _tabs.animateTo(i),
            onChanged: _load,
          ),
          _ChatsTab(project: project, sessions: chats),
          _RemoteTab(project: project, sessions: remotes, online: _online, onChanged: _load),
          _RoomsTab(project: project, rooms: rooms, purposes: _roomPurpose, ops: _ops, onChanged: _load),
          _TasksTab(project: project, doc: _doc, exists: _docExists, onChanged: _load),
        ],
      ),
    );
  }
}

/// 多行输入框（项目描述、聊天室用途）。取消返回 null。
Future<String?> _multiline(BuildContext context, {required String title, String initial = '', String? hint, String ok = '保存'}) {
  final ctl = TextEditingController(text: initial);
  return showDialog<String>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title),
      content: TextField(
        key: const Key('multiline-input'),
        controller: ctl,
        autofocus: true,
        minLines: 3,
        maxLines: 6,
        decoration: InputDecoration(hintText: hint),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('取消')),
        FilledButton(key: const Key('multiline-ok'), onPressed: () => Navigator.pop(ctx, ctl.text.trim()), child: Text(ok)),
      ],
    ),
  );
}

Future<bool> _confirm(BuildContext context, {required String title, required String body, String ok = '确定'}) async =>
    await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(title),
        content: Text(body),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
          FilledButton(key: const Key('confirm-ok'), onPressed: () => Navigator.pop(ctx, true), child: Text(ok)),
        ],
      ),
    ) ??
    false;

/// 能接任务 / 远程的 agent（和网页一致）。
const _handKinds = [SessionKind.claude, SessionKind.codex, SessionKind.harness];

MarkdownStyleSheet _mdStyle(BuildContext context, Palette p) => MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
  p: const TextStyle(fontSize: 14, height: 1.5),
  code: TextStyle(fontFamily: mono, fontSize: 12.5, backgroundColor: p.muted),
  codeblockDecoration: BoxDecoration(color: p.muted, borderRadius: BorderRadius.circular(8)),
  blockquoteDecoration: BoxDecoration(
    border: Border(left: BorderSide(color: p.border, width: 3)),
  ),
);

/// 一块带图标标题的卡片。
class _InfoCard extends StatelessWidget {
  final IconData icon;
  final String title;
  final Widget child;
  final VoidCallback? onMore;
  final String moreText;
  const _InfoCard({super.key, required this.icon, required this.title, required this.child, this.onMore, this.moreText = '全部'});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(
        color: p.card,
        borderRadius: BorderRadius.circular(14),
        border: Border.all(color: p.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Container(
                width: 24,
                height: 24,
                decoration: BoxDecoration(color: p.muted, borderRadius: BorderRadius.circular(6)),
                child: Icon(icon, size: 14, color: p.mutedFg),
              ),
              const SizedBox(width: 8),
              Expanded(
                child: Text(title, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600)),
              ),
              if (onMore != null)
                GestureDetector(
                  onTap: onMore,
                  child: Text('$moreText →', style: TextStyle(fontSize: 12, color: p.mutedFg)),
                ),
            ],
          ),
          const SizedBox(height: 10),
          child,
        ],
      ),
    );
  }
}

class _ProgressBar extends StatelessWidget {
  final int percent;
  const _ProgressBar(this.percent);

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return ClipRRect(
      borderRadius: BorderRadius.circular(6),
      child: LinearProgressIndicator(key: const Key('task-progress'), value: percent / 100, minHeight: 8, backgroundColor: p.muted, color: p.done),
    );
  }
}

class _TaskRow extends StatelessWidget {
  final TaskItem t;
  final Widget? trailing;
  const _TaskRow(this.t, {this.trailing});

  Widget _icon(Palette p) {
    if (t.doing) {
      return SizedBox(
        width: 17,
        height: 17,
        child: Padding(
          padding: const EdgeInsets.all(1.5),
          child: CircularProgressIndicator(strokeWidth: 2, color: p.working),
        ),
      );
    }
    return Icon(t.done ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded, size: 17, color: t.done ? p.done : p.mutedFg);
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(padding: const EdgeInsets.only(top: 2), child: _icon(p)),
          const SizedBox(width: 8),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                if (t.date != null)
                  Container(
                    margin: const EdgeInsets.only(bottom: 2),
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
                    decoration: BoxDecoration(color: p.muted, borderRadius: BorderRadius.circular(4)),
                    child: Text(t.date!, style: TextStyle(fontSize: 11, color: p.mutedFg)),
                  ),
                Text(plain(t.text), maxLines: 3, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 13.5, height: 1.4)),
                if (t.who != null || t.since != null)
                  Text([?t.who, if (t.since != null) '${t.since} 开始'].join(' · '), style: TextStyle(fontSize: 11.5, color: p.mutedFg)),
              ],
            ),
          ),
          ?trailing,
        ],
      ),
    );
  }
}

IconData _serverIcon(ServerIconKind k) => switch (k) {
  ServerIconKind.repo => Icons.account_tree_outlined,
  ServerIconKind.dev => Icons.laptop_mac_rounded,
  ServerIconKind.deploy => Icons.rocket_launch_outlined,
  ServerIconKind.server => Icons.dns_outlined,
  ServerIconKind.test => Icons.science_outlined,
  ServerIconKind.other => Icons.adjust_rounded,
};

class _StatChip extends StatelessWidget {
  final IconData icon;
  final int n;
  final String label;
  final Color? color;
  const _StatChip(this.icon, this.n, this.label, {this.color});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final c = color ?? p.mutedFg;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
      decoration: BoxDecoration(
        borderRadius: BorderRadius.circular(20),
        border: Border.all(color: color?.withValues(alpha: 0.5) ?? p.border),
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: c),
          const SizedBox(width: 5),
          Text(
            '$n',
            style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: color ?? p.fg),
          ),
          const SizedBox(width: 3),
          Text(label, style: TextStyle(fontSize: 12, color: c)),
        ],
      ),
    );
  }
}

class _OverviewTab extends StatefulWidget {
  final Project project;
  final String? doc;
  final bool exists;
  final int chats;
  final int working;
  final int blocked;
  final List<String> rooms;
  final Map<String, String> purposes;
  final void Function(int tabIndex) onTab;
  final VoidCallback onChanged;
  const _OverviewTab({
    required this.project,
    required this.doc,
    required this.exists,
    required this.chats,
    required this.working,
    required this.blocked,
    required this.rooms,
    required this.purposes,
    required this.onTab,
    required this.onChanged,
  });

  @override
  State<_OverviewTab> createState() => _OverviewTabState();
}

class _OverviewTabState extends State<_OverviewTab> {
  bool _expanded = false;
  bool _showDoc = false;
  bool _filling = false;

  Future<void> _backfill() async {
    final app = AppScope.read(context);
    setState(() => _filling = true);
    final pane = await run(context, () => app.api.backfillProjectDocs(widget.project.id), success: '已新开一个 Claude 对话在补 PROJECT.md');
    if (mounted) setState(() => _filling = false);
    if (pane != null && mounted) openSession(context, pane);
  }

  Future<void> _writeDescription() async {
    final app = AppScope.read(context);
    final text = await _multiline(context, title: '项目描述', initial: widget.project.description ?? '', hint: '几句话说明：这个项目做什么、给谁用、现在做到哪了');
    if (text == null || text.length < 2 || !mounted) return;
    final ok = await run(context, () => app.api.updateProject(widget.project.id, {'description': text}).then((_) => true), success: '已保存，并更新了项目的 PROJECT.md');
    if (ok == true) widget.onChanged();
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final project = widget.project;
    final tasks = widget.doc == null ? (todo: <TaskItem>[], doing: <TaskItem>[], done: <TaskItem>[]) : parseTasks(widget.doc!);
    final progress = taskProgress(tasks);
    final servers = widget.doc == null ? <ServerItem>[] : parseServerItems(widget.doc!);
    final recent = tasks.done.reversed.take(4).toList();
    final workingTitles = [
      for (final s in project.sessions)
        if (s.status == SessionStatus.working) s.title,
    ];
    return ListView(
      padding: const EdgeInsets.all(12),
      children: [
        if (project.description == null)
          Container(
            key: const Key('no-description'),
            margin: const EdgeInsets.only(bottom: 10),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(
              color: Colors.amber.withValues(alpha: 0.08),
              borderRadius: BorderRadius.circular(10),
              border: Border.all(color: Colors.amber.withValues(alpha: 0.4)),
            ),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  '这个项目还没有描述。让 Claude 读项目自动补全（简介、服务器怎么连、已完成和待办），或者自己写几句。补完后项目文件夹里会有 PROJECT.md。',
                  style: TextStyle(fontSize: 13, color: p.mutedFg, height: 1.5),
                ),
                const SizedBox(height: 10),
                Row(
                  children: [
                    FilledButton(key: const Key('backfill'), onPressed: _filling ? null : _backfill, child: Text(_filling ? '正在新开对话…' : '让 Claude 补全')),
                    const SizedBox(width: 8),
                    OutlinedButton(key: const Key('write-desc'), onPressed: _writeDescription, child: const Text('自己写')),
                  ],
                ),
              ],
            ),
          )
        else
          _InfoCard(
            icon: Icons.description_outlined,
            title: '项目概况',
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  project.description!,
                  maxLines: _expanded ? null : 3,
                  overflow: _expanded ? TextOverflow.visible : TextOverflow.ellipsis,
                  style: const TextStyle(fontSize: 14, height: 1.55),
                ),
                if (project.description!.length > 90)
                  GestureDetector(
                    onTap: () => setState(() => _expanded = !_expanded),
                    child: Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(_expanded ? '收起' : '展开全文', style: TextStyle(fontSize: 12, color: p.mutedFg)),
                    ),
                  ),
                const SizedBox(height: 10),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    _StatChip(Icons.chat_bubble_outline_rounded, widget.chats, '对话'),
                    _StatChip(Icons.desktop_windows_outlined, project.machines.length, '机器'),
                    _StatChip(Icons.forum_outlined, widget.rooms.length, '聊天室'),
                    if (widget.working > 0) _StatChip(Icons.autorenew_rounded, widget.working, '工作中', color: p.working),
                    if (widget.blocked > 0) _StatChip(Icons.warning_amber_rounded, widget.blocked, '需处理', color: p.blocked),
                  ],
                ),
              ],
            ),
          ),
        if (widget.doc == null)
          const Center(
            child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator(strokeWidth: 2)),
          )
        else ...[
          if (tasks.doing.isNotEmpty || workingTitles.isNotEmpty)
            _InfoCard(
              key: const Key('doing-card'),
              icon: Icons.autorenew_rounded,
              title: '正在进行 ${tasks.doing.length + workingTitles.length}',
              onMore: () => widget.onTab(4),
              moreText: '任务',
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  for (final t in tasks.doing) _TaskRow(t),
                  for (final title in workingTitles)
                    Padding(
                      padding: const EdgeInsets.only(bottom: 6),
                      child: Row(
                        children: [
                          Icon(Icons.chat_bubble_outline_rounded, size: 16, color: p.mutedFg),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text(
                              '对话在工作：$title',
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 13, color: p.mutedFg),
                            ),
                          ),
                        ],
                      ),
                    ),
                ],
              ),
            ),
          _InfoCard(
            icon: Icons.checklist_rounded,
            title: '任务进度',
            onMore: () => widget.onTab(4),
            child: progress == null
                ? Text('还没有任务记录。agent 做完事会在 PROJECT.md 里写，这里就出现进度。', style: TextStyle(fontSize: 13, color: p.mutedFg))
                : Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Row(
                        crossAxisAlignment: CrossAxisAlignment.baseline,
                        textBaseline: TextBaseline.alphabetic,
                        children: [
                          Text('${progress.percent}%', style: const TextStyle(fontSize: 26, fontWeight: FontWeight.w700)),
                          const SizedBox(width: 8),
                          Text(
                            '已完成 ${progress.done} / 共 ${progress.total}${tasks.doing.isEmpty ? '' : '（进行中 ${tasks.doing.length}）'}',
                            style: TextStyle(fontSize: 12, color: p.mutedFg),
                          ),
                        ],
                      ),
                      const SizedBox(height: 8),
                      _ProgressBar(progress.percent),
                      const SizedBox(height: 12),
                      if (tasks.todo.isEmpty) Text('待办都做完了', style: TextStyle(fontSize: 13, color: p.done)),
                      for (final t in tasks.todo.take(3)) _TaskRow(t),
                      if (tasks.todo.length > 3) Text('还有 ${tasks.todo.length - 3} 项待办', style: TextStyle(fontSize: 12, color: p.mutedFg)),
                    ],
                  ),
          ),
          _InfoCard(
            icon: Icons.check_circle_outline_rounded,
            title: '最近完成',
            child: recent.isEmpty
                ? Text('还没有完成的记录。', style: TextStyle(fontSize: 13, color: p.mutedFg))
                : Column(children: [for (final t in recent) _TaskRow(t)]),
          ),
          _InfoCard(
            icon: Icons.dns_outlined,
            title: '服务器与连接',
            onMore: () => widget.onTab(2),
            moreText: '机器',
            child: project.machines.isEmpty && servers.isEmpty
                ? Text('还没有登记。绑定客户机器，或在 PROJECT.md 里手写。', style: TextStyle(fontSize: 13, color: p.mutedFg))
                : Column(
                    children: [
                      for (final m in project.machines)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: Row(
                            children: [
                              Icon(Icons.desktop_windows_outlined, size: 17, color: p.mutedFg),
                              const SizedBox(width: 8),
                              Expanded(child: Text(m.name, overflow: TextOverflow.ellipsis)),
                              Text([m.os, m.rustdeskId].whereType<String>().join(' · '), style: TextStyle(fontSize: 11, color: p.mutedFg)),
                            ],
                          ),
                        ),
                      for (final s in servers)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Padding(
                                padding: const EdgeInsets.only(top: 2),
                                child: Icon(_serverIcon(s.icon), size: 17, color: p.mutedFg),
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(s.label, style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600)),
                                    Text(
                                      s.text,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(fontSize: 12, color: p.mutedFg, height: 1.35),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                    ],
                  ),
          ),
          _InfoCard(
            icon: Icons.forum_outlined,
            title: '聊天室',
            onMore: () => widget.onTab(3),
            moreText: '管理',
            child: widget.rooms.isEmpty
                ? Text('这个项目还没有聊天室。', style: TextStyle(fontSize: 13, color: p.mutedFg))
                : Column(
                    children: [
                      for (final r in widget.rooms)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Padding(
                                padding: const EdgeInsets.only(top: 2),
                                child: Icon(Icons.forum_outlined, size: 17, color: p.mutedFg),
                              ),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(r == 'general' ? '大厅' : '# $r', style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600)),
                                    Text(
                                      widget.purposes[r] ?? '（还没写用途）',
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: TextStyle(fontSize: 12, color: p.mutedFg),
                                    ),
                                  ],
                                ),
                              ),
                            ],
                          ),
                        ),
                    ],
                  ),
          ),
          if (widget.exists)
            Container(
              decoration: BoxDecoration(
                borderRadius: BorderRadius.circular(14),
                border: Border.all(color: p.border),
              ),
              child: Column(
                children: [
                  InkWell(
                    key: const Key('toggle-doc'),
                    borderRadius: BorderRadius.circular(14),
                    onTap: () => setState(() => _showDoc = !_showDoc),
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Row(
                        children: [
                          Icon(Icons.description_outlined, size: 17, color: p.mutedFg),
                          const SizedBox(width: 8),
                          Expanded(
                            child: Text('查看完整 PROJECT.md', style: TextStyle(fontSize: 13.5, color: p.mutedFg)),
                          ),
                          Icon(_showDoc ? Icons.expand_less_rounded : Icons.expand_more_rounded, color: p.mutedFg),
                        ],
                      ),
                    ),
                  ),
                  if (_showDoc)
                    Padding(
                      padding: const EdgeInsets.fromLTRB(14, 0, 14, 14),
                      child: MarkdownBody(data: stripMarkers(widget.doc!), selectable: true, styleSheet: _mdStyle(context, p)),
                    ),
                ],
              ),
            ),
        ],
      ],
    );
  }
}

class _ChatsTab extends StatelessWidget {
  final Project project;
  final List<Session> sessions;
  const _ChatsTab({required this.project, required this.sessions});

  Future<void> _start(BuildContext context, SessionKind kind) async {
    final app = AppScope.read(context);
    HapticFeedback.lightImpact();
    final paneId = await run(context, () => app.api.startSession(project.id, kind));
    if (paneId != null && context.mounted) openSession(context, paneId);
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final agents = availableAgentKinds(AppScope.of(context).overview);
    final sorted = sortProjectSessions(sessions, ProjectSort.status);
    return ListView(
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
          child: Row(
            children: [
              Expanded(
                child: Text('这个项目里的 agent 对话', style: TextStyle(fontSize: 13, color: p.mutedFg)),
              ),
              FilledButton.icon(
                key: const Key('new-chat'),
                icon: const Icon(Icons.add_rounded, size: 18),
                label: const Text('新开对话'),
                onPressed: () => showActions(
                  context,
                  title: '新开 agent',
                  actions: [
                    for (final k in agents) SheetAction(Icons.add_rounded, '新开 ${kindLabel[k]}', () => _start(context, k)),
                    SheetAction(Icons.terminal_rounded, '新开临时终端', () => _start(context, SessionKind.shell)),
                  ],
                ),
              ),
            ],
          ),
        ),
        if (sorted.isEmpty)
          Padding(
            padding: const EdgeInsets.all(28),
            child: Center(
              child: Text('还没有对话，点右上角「新开对话」。', style: TextStyle(color: p.mutedFg, fontSize: 13)),
            ),
          )
        else
          for (final s in sorted) SessionTile(key: ValueKey(s.paneId), session: s, project: project),
      ],
    );
  }
}

class _RemoteTab extends StatelessWidget {
  final Project project;
  final List<Session> sessions;
  final List<ProjectMachine>? online;
  final VoidCallback onChanged;
  const _RemoteTab({required this.project, required this.sessions, required this.online, required this.onChanged});

  bool _isOnline(ProjectMachine m) => (online ?? const []).any((o) => o.id == m.id);

  static Map<String, dynamic> _json(ProjectMachine m) => {'id': m.id, 'name': m.name, 'os': ?m.os, 'rustdeskId': ?m.rustdeskId};

  /// 选一个 AI，在这个项目里新开对话并直接连上这台机器。
  void _connect(BuildContext context, ProjectMachine m) {
    showActions(
      context,
      title: '连接 ${m.name}',
      subtitle: '选一个 AI：会在这个项目里新开对话，画面在上半屏',
      actions: [
        for (final k in _handKinds)
          SheetAction(Icons.link_rounded, kindLabel[k] ?? k.name, () => RemoteAssistPage.open(context, target: m.name, projectId: project.id, kind: k)),
      ],
    );
  }

  Future<void> _bind(BuildContext context) async {
    final app = AppScope.read(context);
    final picked = {for (final m in project.machines) m.id: m};
    // 在线的 + 已绑定但现在离线的
    final rows = <(ProjectMachine, bool)>[
      for (final m in online ?? const <ProjectMachine>[]) (m, true),
      for (final b in project.machines)
        if (!(online ?? const []).any((o) => o.id == b.id)) (b, false),
    ];
    final save = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setS) {
          final p = Palette.of(ctx);
          return Padding(
            padding: const EdgeInsets.fromLTRB(16, 4, 16, 16),
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                const Text('绑定客户机器', style: TextStyle(fontSize: 17, fontWeight: FontWeight.w600)),
                const SizedBox(height: 4),
                Text('绑定后这个项目里的对话和聊天室都能直接连它；机器信息（不含密码）会写进 PROJECT.md。', style: TextStyle(fontSize: 12, color: p.mutedFg, height: 1.4)),
                const SizedBox(height: 8),
                if (rows.isEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 24),
                    child: Center(
                      child: Text(
                        '现在没有在线的客户机。客户装好「远程协助」并联网后会出现在这里。',
                        textAlign: TextAlign.center,
                        style: TextStyle(fontSize: 13, color: p.mutedFg),
                      ),
                    ),
                  )
                else
                  Flexible(
                    child: ListView(
                      shrinkWrap: true,
                      children: [
                        for (final (m, on) in rows)
                          CheckboxListTile(
                            key: Key('bind-${m.id}'),
                            value: picked.containsKey(m.id),
                            onChanged: (v) => setS(() => v == true ? picked[m.id] = m : picked.remove(m.id)),
                            title: Row(
                              children: [
                                Flexible(child: Text(m.name, overflow: TextOverflow.ellipsis)),
                                const SizedBox(width: 8),
                                Icon(Icons.circle, size: 9, color: on ? p.done : p.mutedFg.withValues(alpha: 0.4)),
                              ],
                            ),
                            subtitle: Text(
                              [m.os, if (m.rustdeskId != null) '编号 ${m.rustdeskId}'].whereType<String>().join(' · '),
                              style: const TextStyle(fontSize: 12),
                            ),
                            controlAffinity: ListTileControlAffinity.leading,
                          ),
                      ],
                    ),
                  ),
                const SizedBox(height: 8),
                Row(
                  mainAxisAlignment: MainAxisAlignment.end,
                  children: [
                    TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
                    const SizedBox(width: 8),
                    FilledButton(key: const Key('bind-save'), onPressed: () => Navigator.pop(ctx, true), child: const Text('保存')),
                  ],
                ),
              ],
            ),
          );
        },
      ),
    );
    if (save != true || !context.mounted) return;
    final ok = await run(
      context,
      () => app.api
          .updateProject(project.id, {
            'machines': [for (final m in picked.values) _json(m)],
          })
          .then((_) => true),
      success: '已保存，并更新了项目的 PROJECT.md',
    );
    if (ok == true) onChanged();
  }

  Future<void> _unbind(BuildContext context, ProjectMachine m) async {
    final app = AppScope.read(context);
    if (!await _confirm(context, title: '解绑 ${m.name}？', body: '只是从这个项目里移除，不影响机器本身。', ok: '解绑')) return;
    if (!context.mounted) return;
    final ok = await run(
      context,
      () => app.api
          .updateProject(project.id, {
            'machines': [
              for (final x in project.machines)
                if (x.id != m.id) _json(x),
            ],
          })
          .then((_) => true),
      success: '已解绑',
    );
    if (ok == true) onChanged();
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final sorted = sortProjectSessions(sessions, ProjectSort.status);
    return ListView(
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
          child: Row(
            children: [
              Expanded(
                child: Text('客户机器', style: TextStyle(fontSize: 13, color: p.mutedFg)),
              ),
              FilledButton.icon(
                key: const Key('bind-machines'),
                icon: const Icon(Icons.add_rounded, size: 18),
                label: const Text('绑定机器'),
                onPressed: () => _bind(context),
              ),
            ],
          ),
        ),
        if (project.machines.isEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 6, 12, 12),
            child: Text('还没有绑定机器。绑定后这里一点就连，机器信息会写进 PROJECT.md。', style: TextStyle(fontSize: 13, color: p.mutedFg)),
          )
        else
          for (final m in project.machines)
            ListTile(
              key: ValueKey('machine-${m.id}'),
              leading: Icon(Icons.desktop_windows_outlined, color: p.mutedFg),
              title: Row(
                children: [
                  Flexible(child: Text(m.name, overflow: TextOverflow.ellipsis)),
                  const SizedBox(width: 8),
                  Icon(Icons.circle, size: 9, color: _isOnline(m) ? p.done : p.mutedFg.withValues(alpha: 0.4)),
                  const SizedBox(width: 4),
                  Text(online == null ? '' : (_isOnline(m) ? '在线' : '离线'), style: TextStyle(fontSize: 11, color: p.mutedFg)),
                ],
              ),
              subtitle: Text([m.os, if (m.rustdeskId != null) '编号 ${m.rustdeskId}'].whereType<String>().join(' · '), style: const TextStyle(fontSize: 12)),
              onLongPress: () => _unbind(context, m),
              trailing: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  FilledButton(key: Key('connect-${m.id}'), onPressed: _isOnline(m) ? () => _connect(context, m) : null, child: const Text('连接')),
                  IconButton(
                    key: Key('unbind-${m.id}'),
                    tooltip: '解绑',
                    icon: Icon(Icons.link_off_rounded, size: 20, color: p.mutedFg),
                    onPressed: () => _unbind(context, m),
                  ),
                ],
              ),
            ),
        const Divider(height: 24),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
          child: Text('远程对话', style: TextStyle(fontSize: 13, color: p.mutedFg)),
        ),
        if (sorted.isEmpty)
          Padding(
            padding: const EdgeInsets.all(20),
            child: Center(
              child: Text('还没有远程对话。点机器旁边的「连接」。', style: TextStyle(color: p.mutedFg, fontSize: 13)),
            ),
          )
        else
          for (final s in sorted) SessionTile(key: ValueKey(s.paneId), session: s, project: project),
      ],
    );
  }
}

class _RoomsTab extends StatelessWidget {
  final Project project;
  final List<String> rooms;
  final Map<String, String> purposes;
  final ChatRoomOps ops;
  final VoidCallback onChanged;
  const _RoomsTab({required this.project, required this.rooms, required this.purposes, required this.ops, required this.onChanged});

  Future<void> _create(BuildContext context) async {
    final app = AppScope.read(context);
    final name = TextEditingController();
    final purpose = TextEditingController();
    final go = await showDialog<bool>(
      context: context,
      builder: (ctx) {
        String? err;
        return StatefulBuilder(
          builder: (ctx, setS) => AlertDialog(
            title: const Text('新建聊天室'),
            content: SingleChildScrollView(
              child: Column(
                mainAxisSize: MainAxisSize.min,
                children: [
                  TextField(
                    key: const Key('room-name'),
                    controller: name,
                    autofocus: true,
                    decoration: const InputDecoration(hintText: '名字（可以用中文，比如：小程序）'),
                  ),
                  const SizedBox(height: 8),
                  TextField(
                    key: const Key('room-purpose'),
                    controller: purpose,
                    minLines: 2,
                    maxLines: 4,
                    decoration: InputDecoration(hintText: '用途（必填，一句话）：这个聊天室是干什么的', errorText: err),
                  ),
                ],
              ),
            ),
            actions: [
              TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
              FilledButton(
                key: const Key('room-create'),
                onPressed: () {
                  if (!roomNameRe.hasMatch(normalizeRoomName(name.text))) return setS(() => err = '名字只能用中文、字母、数字、- 和 _，不能有空格，最多 20 个字');
                  if (purpose.text.trim().length < 2) return setS(() => err = '请写一句这个聊天室是干什么的');
                  Navigator.pop(ctx, true);
                },
                child: const Text('创建'),
              ),
            ],
          ),
        );
      },
    );
    final n = normalizeRoomName(name.text);
    final why = purpose.text.trim();
    if (go != true || !context.mounted) return;
    final ok = await run(context, () async {
      await ops.create(n);
      // 先记用途、再归项目：项目的 PROJECT.md 在归项目那一步写，用途要先到位
      await app.api.setChatRoomPurpose(n, why);
      await app.api.setChatRoomProject(n, project.id);
      return true;
    }, success: '已创建，并记进了 PROJECT.md');
    if (ok == true) onChanged();
  }

  /// 把已有的（临时的或别的项目的）聊天室移进这个项目。
  Future<void> _addExisting(BuildContext context) async {
    final app = AppScope.read(context);
    final all = await run(context, () => ops.channels());
    if (all == null || !context.mounted) return;
    final rest = [
      for (final r in all)
        if (!rooms.contains(r)) r,
    ];
    if (rest.isEmpty) return toast(context, '没有可以移进来的聊天室了');
    await showActions(
      context,
      title: '把已有聊天室移进这个项目',
      actions: [
        for (final r in rest)
          SheetAction(Icons.forum_outlined, r == 'general' ? '大厅' : '# $r', () async {
            final ok = await run(context, () => app.api.setChatRoomProject(r, project.id).then((_) => true), success: '已移进来');
            if (ok == true) onChanged();
          }),
      ],
    );
  }

  Future<void> _purpose(BuildContext context, String room) async {
    final app = AppScope.read(context);
    final text = await _multiline(context, title: '聊天室用途', initial: purposes[room] ?? '', hint: '这个聊天室是干什么的？一句话');
    if (text == null || !context.mounted) return;
    final ok = await run(context, () => app.api.setChatRoomPurpose(room, text).then((_) => true));
    if (ok == true) onChanged();
  }

  Future<void> _rename(BuildContext context, String room) async {
    final app = AppScope.read(context);
    final v = await promptText(context, title: '聊天室改名', initial: room, hint: '新名字（中文、字母、数字、- 和 _）');
    if (v == null || normalizeRoomName(v) == room || !context.mounted) return;
    final to = normalizeRoomName(v);
    final ok = await run(context, () async {
      await ops.rename(room, to);
      await app.api.chatRoomRenamed(room, to);
      return true;
    });
    if (ok == true) onChanged();
  }

  Future<void> _delete(BuildContext context, String room) async {
    final app = AppScope.read(context);
    if (!await _confirm(context, title: '删除聊天室「$room」？', body: '这个聊天室里的聊天记录会一起删除。拉进来的 agent 自己会话里的内容不受影响。', ok: '删除')) return;
    if (!context.mounted) return;
    final ok = await run(context, () async {
      await ops.delete(room);
      await app.api.chatRoomDeleted(room);
      return true;
    }, success: '已删除');
    if (ok == true) onChanged();
  }

  void _menu(BuildContext context, String r) {
    showActions(
      context,
      title: r == 'general' ? '大厅' : '# $r',
      actions: [
        SheetAction(Icons.edit_note_rounded, purposes[r] == null ? '写用途' : '改用途', () => _purpose(context, r)),
        if (r != 'general') SheetAction(Icons.drive_file_rename_outline_rounded, '改名', () => _rename(context, r)),
        SheetAction(Icons.link_off_rounded, '移出项目（变成临时）', () async {
          final app = AppScope.read(context);
          final ok = await run(context, () => app.api.setChatRoomProject(r, null).then((_) => true), success: '已移出项目');
          if (ok == true) onChanged();
        }),
        if (r != 'general') SheetAction(Icons.delete_outline_rounded, '删除聊天室', () => _delete(context, r), destructive: true),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return ListView(
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 4),
          child: Row(
            children: [
              Expanded(
                child: Text('属于这个项目的聊天室', style: TextStyle(fontSize: 13, color: p.mutedFg)),
              ),
              TextButton(key: const Key('add-existing-room'), onPressed: () => _addExisting(context), child: const Text('移进已有')),
              const SizedBox(width: 4),
              FilledButton.icon(
                key: const Key('new-room'),
                icon: const Icon(Icons.add_rounded, size: 18),
                label: const Text('新建聊天室'),
                onPressed: () => _create(context),
              ),
            ],
          ),
        ),
        if (rooms.isEmpty)
          Padding(
            padding: const EdgeInsets.all(28),
            child: Center(
              child: Text(
                '还没有聊天室。新建一个，或把已有的移进来。',
                textAlign: TextAlign.center,
                style: TextStyle(color: p.mutedFg, fontSize: 13, height: 1.5),
              ),
            ),
          ),
        for (final r in rooms)
          ListTile(
            key: ValueKey('room-$r'),
            leading: Icon(Icons.forum_outlined, color: p.mutedFg),
            title: Text(r == 'general' ? '大厅' : '# $r'),
            subtitle: purposes[r] == null ? null : Text(purposes[r]!, maxLines: 2, overflow: TextOverflow.ellipsis),
            onTap: () {
              AppScope.read(context).prefs.setString('chatRoom', r);
              ChatRoomPage.open(context);
            },
            trailing: IconButton(
              key: Key('room-menu-$r'),
              tooltip: '管理',
              icon: Icon(Icons.more_horiz_rounded, color: p.mutedFg),
              onPressed: () => _menu(context, r),
            ),
          ),
      ],
    );
  }
}

class _TasksTab extends StatelessWidget {
  final Project project;
  final String? doc;
  final bool exists;
  final VoidCallback onChanged;
  const _TasksTab({required this.project, required this.doc, required this.exists, required this.onChanged});

  /// 进行中每一行右边：标记完成。
  Widget _doingActions(BuildContext context, TaskItem t) {
    final app = AppScope.read(context);
    return IconButton(
      key: Key('complete-${t.text}'),
      tooltip: '标记完成',
      visualDensity: VisualDensity.compact,
      icon: const Icon(Icons.check_rounded, size: 20),
      onPressed: () async {
        final ok = await run(context, () => app.api.completeTask(project.id, t.text).then((_) => true), success: '已移到已完成');
        if (ok == true) onChanged();
      },
    );
  }

  /// 待办每一行右边：交给 agent、标记完成。
  Widget _todoActions(BuildContext context, TaskItem t) {
    final app = AppScope.read(context);
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        IconButton(
          key: Key('hand-off-${t.text}'),
          tooltip: '交给 agent 去做',
          visualDensity: VisualDensity.compact,
          icon: const Icon(Icons.play_arrow_rounded, size: 22),
          onPressed: () => showActions(
            context,
            title: '交给谁做',
            subtitle: plain(t.text),
            actions: [
              for (final k in _handKinds)
                SheetAction(Icons.play_arrow_rounded, kindLabel[k] ?? k.name, () async {
                  final pane = await run(context, () => app.api.startTask(project.id, t.text, k));
                  if (pane != null && context.mounted) {
                    onChanged();
                    openSession(context, pane);
                  }
                }),
            ],
          ),
        ),
        IconButton(
          key: Key('complete-${t.text}'),
          tooltip: '标记完成',
          visualDensity: VisualDensity.compact,
          icon: const Icon(Icons.check_rounded, size: 20),
          onPressed: () async {
            final ok = await run(context, () => app.api.completeTask(project.id, t.text).then((_) => true), success: '已移到已完成');
            if (ok == true) onChanged();
          },
        ),
      ],
    );
  }

  Future<void> _newTask(BuildContext context) async {
    final app = AppScope.read(context);
    final title = TextEditingController();
    final note = TextEditingController();
    SessionKind? agent; // null = 只记到待办
    final go = await showDialog<bool>(
      context: context,
      builder: (ctx) => StatefulBuilder(
        builder: (ctx, setS) => AlertDialog(
          title: const Text('新建任务'),
          content: SingleChildScrollView(
            child: Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                TextField(
                  key: const Key('task-title'),
                  controller: title,
                  autofocus: true,
                  decoration: const InputDecoration(hintText: '要做什么（一句话）'),
                ),
                const SizedBox(height: 8),
                TextField(
                  controller: note,
                  minLines: 2,
                  maxLines: 4,
                  decoration: const InputDecoration(hintText: '补充说明（可选）'),
                ),
                const SizedBox(height: 12),
                const Text('交给谁做', style: TextStyle(fontSize: 12)),
                Wrap(
                  spacing: 6,
                  children: [
                    ChoiceChip(label: const Text('只记到待办'), selected: agent == null, onSelected: (_) => setS(() => agent = null)),
                    for (final k in [SessionKind.claude, SessionKind.codex, SessionKind.harness])
                      ChoiceChip(label: Text(kindLabel[k] ?? k.name), selected: agent == k, onSelected: (_) => setS(() => agent = k)),
                  ],
                ),
              ],
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('取消')),
            FilledButton(key: const Key('task-submit'), onPressed: () => Navigator.pop(ctx, true), child: Text(agent == null ? '记下来' : '建任务并开始')),
          ],
        ),
      ),
    );
    final t = title.text.trim();
    final n = note.text.trim().isEmpty ? null : note.text.trim();
    if (go != true || t.length < 2 || !context.mounted) return;
    if (agent == null) {
      final ok = await run(context, () => app.api.addTask(project.id, t, note: n).then((_) => true), success: '已记到待办');
      if (ok == true) onChanged();
    } else {
      final kind = agent!;
      final pane = await run(context, () => app.api.startTask(project.id, t, kind, note: n));
      if (pane != null && context.mounted) {
        onChanged();
        openSession(context, pane);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    if (doc == null) return const Center(child: CircularProgressIndicator(strokeWidth: 2));
    final tasks = exists ? parseTasks(doc!) : (todo: <TaskItem>[], doing: <TaskItem>[], done: <TaskItem>[]);
    final progress = taskProgress(tasks);
    final newButton = Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        children: [
          Expanded(
            child: Text('任务写在 PROJECT.md 里，agent 做完会自己更新', style: TextStyle(fontSize: 12, color: p.mutedFg)),
          ),
          FilledButton.icon(
            key: const Key('new-task'),
            icon: const Icon(Icons.add_rounded, size: 18),
            label: const Text('新建任务'),
            onPressed: () => _newTask(context),
          ),
        ],
      ),
    );
    if (progress == null) {
      return ListView(
        padding: const EdgeInsets.all(12),
        children: [
          newButton,
          Padding(
            padding: const EdgeInsets.all(28),
            child: Text(
              '还没有任务记录。新建任务，或让 agent 做完事后在 PROJECT.md 的「任务记录」里写。',
              textAlign: TextAlign.center,
              style: TextStyle(color: p.mutedFg, fontSize: 13, height: 1.5),
            ),
          ),
        ],
      );
    }
    return ListView(
      padding: const EdgeInsets.all(12),
      children: [
        newButton,
        _InfoCard(
          icon: Icons.checklist_rounded,
          title: '进度',
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Row(
                crossAxisAlignment: CrossAxisAlignment.baseline,
                textBaseline: TextBaseline.alphabetic,
                children: [
                  Text('${progress.percent}%', style: const TextStyle(fontSize: 30, fontWeight: FontWeight.w700)),
                  const SizedBox(width: 8),
                  Text('已完成 ${progress.done} / 共 ${progress.total}', style: TextStyle(fontSize: 13, color: p.mutedFg)),
                ],
              ),
              const SizedBox(height: 8),
              _ProgressBar(progress.percent),
            ],
          ),
        ),
        if (tasks.doing.isNotEmpty)
          _InfoCard(
            key: const Key('doing-tasks'),
            icon: Icons.autorenew_rounded,
            title: '进行中 ${tasks.doing.length}',
            child: Column(children: [for (final t in tasks.doing) _TaskRow(t, trailing: _doingActions(context, t))]),
          ),
        if (tasks.todo.isNotEmpty)
          _InfoCard(
            icon: Icons.radio_button_unchecked_rounded,
            title: '待办 ${tasks.todo.length}',
            child: Column(children: [for (final t in tasks.todo) _TaskRow(t, trailing: _todoActions(context, t))]),
          ),
        if (tasks.done.isNotEmpty)
          _InfoCard(
            icon: Icons.check_circle_outline_rounded,
            title: '已完成 ${tasks.done.length}',
            child: Column(children: [for (final t in tasks.done.reversed) _TaskRow(t)]),
          ),
      ],
    );
  }
}
