import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_markdown_plus/flutter_markdown_plus.dart';

import '../api/models.dart';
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
  const ProjectPage({super.key, required this.projectId});

  static void open(BuildContext context, String projectId) =>
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => ProjectPage(projectId: projectId)));

  @override
  State<ProjectPage> createState() => _ProjectPageState();
}

class _ProjectPageState extends State<ProjectPage> with SingleTickerProviderStateMixin {
  late final TabController _tabs = TabController(length: 5, vsync: this);
  late final AppState _app;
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
      return Scaffold(appBar: AppBar(), body: Center(child: Text('找不到这个项目', style: TextStyle(color: p.mutedFg))));
    }
    final sessions = project.sessions.where((s) => !s.hidden).toList();
    final chats = sessions.where((s) => !isRemoteSession(s)).toList();
    final remotes = sessions.where(isRemoteSession).toList();
    final rooms = [for (final e in _roomProject.entries) if (e.value == project.id) e.key];
    final open = _doc == null ? 0 : countOpenTasks(_doc!);
    Tab tab(String t, int n) => Tab(text: n > 0 ? '$t $n' : t);
    return Scaffold(
      appBar: AppBar(
        titleSpacing: 0,
        title: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(project.note ?? project.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600)),
            Text(shortPath(project.path), maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11, color: p.mutedFg, fontFamily: mono)),
          ],
        ),
        actions: [
          IconButton(tooltip: '项目文件', icon: Icon(Icons.folder_open_rounded, color: p.folder), onPressed: () => FilesPage.open(context, project)),
        ],
        bottom: TabBar(
          key: const Key('project-tabs'),
          controller: _tabs,
          isScrollable: true,
          tabAlignment: TabAlignment.start,
          tabs: [const Tab(text: '概览'), tab('对话', chats.length), tab('远程', remotes.length), tab('聊天室', rooms.length), tab('任务', open)],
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
          ),
          _ChatsTab(project: project, sessions: chats),
          _RemoteTab(project: project, sessions: remotes, online: _online),
          _RoomsTab(rooms: rooms, purposes: _roomPurpose),
          _TasksTab(project: project, doc: _doc, exists: _docExists, onChanged: _load),
        ],
      ),
    );
  }
}

MarkdownStyleSheet _mdStyle(BuildContext context, Palette p) => MarkdownStyleSheet.fromTheme(Theme.of(context)).copyWith(
  p: const TextStyle(fontSize: 14, height: 1.5),
  code: TextStyle(fontFamily: mono, fontSize: 12.5, backgroundColor: p.muted),
  codeblockDecoration: BoxDecoration(color: p.muted, borderRadius: BorderRadius.circular(8)),
  blockquoteDecoration: BoxDecoration(border: Border(left: BorderSide(color: p.border, width: 3))),
);

/// 一块带图标标题的卡片。
class _InfoCard extends StatelessWidget {
  final IconData icon;
  final String title;
  final Widget child;
  final VoidCallback? onMore;
  final String moreText;
  const _InfoCard({required this.icon, required this.title, required this.child, this.onMore, this.moreText = '全部'});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Container(
      margin: const EdgeInsets.only(bottom: 10),
      padding: const EdgeInsets.all(14),
      decoration: BoxDecoration(color: p.card, borderRadius: BorderRadius.circular(14), border: Border.all(color: p.border)),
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
              Expanded(child: Text(title, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600))),
              if (onMore != null)
                GestureDetector(onTap: onMore, child: Text('$moreText →', style: TextStyle(fontSize: 12, color: p.mutedFg))),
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
  const _TaskRow(this.t);

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Padding(padding: const EdgeInsets.only(top: 2), child: Icon(t.done ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded, size: 17, color: t.done ? p.done : p.mutedFg)),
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
              ],
            ),
          ),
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
      decoration: BoxDecoration(borderRadius: BorderRadius.circular(20), border: Border.all(color: color?.withValues(alpha: 0.5) ?? p.border)),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(icon, size: 14, color: c),
          const SizedBox(width: 5),
          Text('$n', style: TextStyle(fontSize: 12, fontWeight: FontWeight.w600, color: color ?? p.fg)),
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
  });

  @override
  State<_OverviewTab> createState() => _OverviewTabState();
}

class _OverviewTabState extends State<_OverviewTab> {
  bool _expanded = false;
  bool _showDoc = false;

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final project = widget.project;
    final tasks = widget.doc == null ? (todo: <TaskItem>[], done: <TaskItem>[]) : parseTasks(widget.doc!);
    final progress = taskProgress(tasks);
    final servers = widget.doc == null ? <ServerItem>[] : parseServerItems(widget.doc!);
    final recent = tasks.done.reversed.take(4).toList();
    return ListView(
      padding: const EdgeInsets.all(12),
      children: [
        if (project.description == null)
          Container(
            key: const Key('no-description'),
            margin: const EdgeInsets.only(bottom: 10),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: Colors.amber.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(10), border: Border.all(color: Colors.amber.withValues(alpha: 0.4))),
            child: Text('这个项目还没有描述。请在电脑上的 projdeck 网页里打开这个项目，点「让 Claude 补全」（或自己写几句），之后会在项目文件夹里生成 PROJECT.md。', style: TextStyle(fontSize: 13, color: p.mutedFg, height: 1.5)),
          )
        else
          _InfoCard(
            icon: Icons.description_outlined,
            title: '项目概况',
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(project.description!, maxLines: _expanded ? null : 3, overflow: _expanded ? TextOverflow.visible : TextOverflow.ellipsis, style: const TextStyle(fontSize: 14, height: 1.55)),
                if (project.description!.length > 90)
                  GestureDetector(onTap: () => setState(() => _expanded = !_expanded), child: Padding(padding: const EdgeInsets.only(top: 4), child: Text(_expanded ? '收起' : '展开全文', style: TextStyle(fontSize: 12, color: p.mutedFg)))),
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
          const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator(strokeWidth: 2)))
        else ...[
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
                          Text('已完成 ${progress.done} / 共 ${progress.total}', style: TextStyle(fontSize: 12, color: p.mutedFg)),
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
            child: recent.isEmpty ? Text('还没有完成的记录。', style: TextStyle(fontSize: 13, color: p.mutedFg)) : Column(children: [for (final t in recent) _TaskRow(t)]),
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
                          child: Row(children: [Icon(Icons.desktop_windows_outlined, size: 17, color: p.mutedFg), const SizedBox(width: 8), Expanded(child: Text(m.name, overflow: TextOverflow.ellipsis)), Text([m.os, m.rustdeskId].whereType<String>().join(' · '), style: TextStyle(fontSize: 11, color: p.mutedFg))]),
                        ),
                      for (final s in servers)
                        Padding(
                          padding: const EdgeInsets.only(bottom: 8),
                          child: Row(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              Padding(padding: const EdgeInsets.only(top: 2), child: Icon(_serverIcon(s.icon), size: 17, color: p.mutedFg)),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(s.label, style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600)),
                                    Text(s.text, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: p.mutedFg, height: 1.35)),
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
                              Padding(padding: const EdgeInsets.only(top: 2), child: Icon(Icons.forum_outlined, size: 17, color: p.mutedFg)),
                              const SizedBox(width: 8),
                              Expanded(
                                child: Column(
                                  crossAxisAlignment: CrossAxisAlignment.start,
                                  children: [
                                    Text(r == 'general' ? '大厅' : '# $r', style: const TextStyle(fontSize: 13.5, fontWeight: FontWeight.w600)),
                                    Text(widget.purposes[r] ?? '（还没写用途）', maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 12, color: p.mutedFg)),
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
              decoration: BoxDecoration(borderRadius: BorderRadius.circular(14), border: Border.all(color: p.border)),
              child: Column(
                children: [
                  InkWell(
                    key: const Key('toggle-doc'),
                    borderRadius: BorderRadius.circular(14),
                    onTap: () => setState(() => _showDoc = !_showDoc),
                    child: Padding(
                      padding: const EdgeInsets.all(14),
                      child: Row(children: [Icon(Icons.description_outlined, size: 17, color: p.mutedFg), const SizedBox(width: 8), Expanded(child: Text('查看完整 PROJECT.md', style: TextStyle(fontSize: 13.5, color: p.mutedFg))), Icon(_showDoc ? Icons.expand_less_rounded : Icons.expand_more_rounded, color: p.mutedFg)]),
                    ),
                  ),
                  if (_showDoc)
                    Padding(padding: const EdgeInsets.fromLTRB(14, 0, 14, 14), child: MarkdownBody(data: stripMarkers(widget.doc!), selectable: true, styleSheet: _mdStyle(context, p))),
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
              Expanded(child: Text('这个项目里的 agent 对话', style: TextStyle(fontSize: 13, color: p.mutedFg))),
              FilledButton.icon(
                key: const Key('new-chat'),
                icon: const Icon(Icons.add_rounded, size: 18),
                label: const Text('新开对话'),
                onPressed: () => showActions(
                  context,
                  title: '新开 agent',
                  actions: [for (final k in agents) SheetAction(Icons.add_rounded, '新开 ${kindLabel[k]}', () => _start(context, k)), SheetAction(Icons.terminal_rounded, '新开临时终端', () => _start(context, SessionKind.shell))],
                ),
              ),
            ],
          ),
        ),
        if (sorted.isEmpty)
          Padding(padding: const EdgeInsets.all(28), child: Center(child: Text('还没有对话，点右上角「新开对话」。', style: TextStyle(color: p.mutedFg, fontSize: 13))))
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
  const _RemoteTab({required this.project, required this.sessions, required this.online});

  bool _isOnline(ProjectMachine m) => (online ?? const []).any((o) => o.id == m.id);

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final sorted = sortProjectSessions(sessions, ProjectSort.status);
    return ListView(
      padding: const EdgeInsets.only(bottom: 32),
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 10, 12, 4),
          child: Text('客户机器（在电脑上的 projdeck 网页里绑定）', style: TextStyle(fontSize: 13, color: p.mutedFg)),
        ),
        if (project.machines.isEmpty)
          Padding(padding: const EdgeInsets.fromLTRB(12, 6, 12, 12), child: Text('还没有绑定机器。绑定后这里一点就连。', style: TextStyle(fontSize: 13, color: p.mutedFg)))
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
              trailing: FilledButton(
                key: Key('connect-${m.id}'),
                onPressed: _isOnline(m) ? () => RemoteAssistPage.open(context, target: m.name, projectId: project.id) : null,
                child: const Text('连接'),
              ),
            ),
        const Divider(height: 24),
        Padding(padding: const EdgeInsets.fromLTRB(12, 0, 12, 4), child: Text('远程对话', style: TextStyle(fontSize: 13, color: p.mutedFg))),
        if (sorted.isEmpty)
          Padding(padding: const EdgeInsets.all(20), child: Center(child: Text('还没有远程对话。点机器旁边的「连接」。', style: TextStyle(color: p.mutedFg, fontSize: 13))))
        else
          for (final s in sorted) SessionTile(key: ValueKey(s.paneId), session: s, project: project),
      ],
    );
  }
}

class _RoomsTab extends StatelessWidget {
  final List<String> rooms;
  final Map<String, String> purposes;
  const _RoomsTab({required this.rooms, required this.purposes});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    if (rooms.isEmpty) {
      return Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Text('这个项目还没有聊天室。在电脑上的 projdeck 网页里新建聊天室并归到这个项目。', textAlign: TextAlign.center, style: TextStyle(color: p.mutedFg, fontSize: 13, height: 1.5)),
        ),
      );
    }
    return ListView(
      children: [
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
                TextField(key: const Key('task-title'), controller: title, autofocus: true, decoration: const InputDecoration(hintText: '要做什么（一句话）')),
                const SizedBox(height: 8),
                TextField(controller: note, minLines: 2, maxLines: 4, decoration: const InputDecoration(hintText: '补充说明（可选）')),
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
    final tasks = exists ? parseTasks(doc!) : (todo: <TaskItem>[], done: <TaskItem>[]);
    final progress = taskProgress(tasks);
    final newButton = Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: Row(
        children: [
          Expanded(child: Text('任务写在 PROJECT.md 里，agent 做完会自己更新', style: TextStyle(fontSize: 12, color: p.mutedFg))),
          FilledButton.icon(key: const Key('new-task'), icon: const Icon(Icons.add_rounded, size: 18), label: const Text('新建任务'), onPressed: () => _newTask(context)),
        ],
      ),
    );
    if (progress == null) {
      return ListView(
        padding: const EdgeInsets.all(12),
        children: [
          newButton,
          Padding(padding: const EdgeInsets.all(28), child: Text('还没有任务记录。新建任务，或让 agent 做完事后在 PROJECT.md 的「任务记录」里写。', textAlign: TextAlign.center, style: TextStyle(color: p.mutedFg, fontSize: 13, height: 1.5))),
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
        if (tasks.todo.isNotEmpty) _InfoCard(icon: Icons.radio_button_unchecked_rounded, title: '待办 ${tasks.todo.length}', child: Column(children: [for (final t in tasks.todo) _TaskRow(t)])),
        if (tasks.done.isNotEmpty)
          _InfoCard(icon: Icons.check_circle_outline_rounded, title: '已完成 ${tasks.done.length}', child: Column(children: [for (final t in tasks.done.reversed) _TaskRow(t)])),
      ],
    );
  }
}
