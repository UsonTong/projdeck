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
          _OverviewTab(project: project, doc: _doc, exists: _docExists),
          _ChatsTab(project: project, sessions: chats),
          _RemoteTab(project: project, sessions: remotes, online: _online),
          _RoomsTab(rooms: rooms, purposes: _roomPurpose),
          _TasksTab(doc: _doc, exists: _docExists),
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

class _OverviewTab extends StatelessWidget {
  final Project project;
  final String? doc;
  final bool exists;
  const _OverviewTab({required this.project, required this.doc, required this.exists});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return ListView(
      padding: const EdgeInsets.all(12),
      children: [
        if (project.description == null)
          Container(
            key: const Key('no-description'),
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: Colors.amber.withValues(alpha: 0.08), borderRadius: BorderRadius.circular(10), border: Border.all(color: Colors.amber.withValues(alpha: 0.4))),
            child: Text('这个项目还没有描述。请在电脑上的 projdeck 网页里打开这个项目，点「设置」补上描述（几句话说明做什么、给谁用、现在做到哪了），之后会在项目文件夹里生成 PROJECT.md。', style: TextStyle(fontSize: 13, color: p.mutedFg, height: 1.5)),
          )
        else
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(color: p.secondary.withValues(alpha: 0.4), borderRadius: BorderRadius.circular(10)),
            child: SelectableText(project.description!, style: const TextStyle(fontSize: 14, height: 1.55)),
          ),
        const SizedBox(height: 12),
        if (doc == null)
          const Center(child: Padding(padding: EdgeInsets.all(24), child: CircularProgressIndicator(strokeWidth: 2)))
        else if (exists)
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(borderRadius: BorderRadius.circular(10), border: Border.all(color: p.border)),
            child: MarkdownBody(data: stripMarkers(doc!), selectable: true, styleSheet: _mdStyle(context, p)),
          )
        else if (project.description != null)
          Text('项目文件夹里还没有 PROJECT.md。', style: TextStyle(fontSize: 13, color: p.mutedFg)),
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
  final String? doc;
  final bool exists;
  const _TasksTab({required this.doc, required this.exists});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    if (doc == null) return const Center(child: CircularProgressIndicator(strokeWidth: 2));
    final section = exists ? extractSection(doc!, '## 任务记录') : null;
    if (section == null) {
      return Center(child: Padding(padding: const EdgeInsets.all(28), child: Text('PROJECT.md 里还没有「任务记录」。', style: TextStyle(color: p.mutedFg, fontSize: 13))));
    }
    return ListView(
      padding: const EdgeInsets.all(12),
      children: [
        Container(
          padding: const EdgeInsets.all(12),
          decoration: BoxDecoration(borderRadius: BorderRadius.circular(10), border: Border.all(color: p.border)),
          child: MarkdownBody(data: stripMarkers(section), selectable: true, styleSheet: _mdStyle(context, p)),
        ),
      ],
    );
  }
}
