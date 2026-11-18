import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_slidable/flutter_slidable.dart';

import '../api/models.dart';
import '../native.dart';
import '../sort.dart';
import '../state.dart';
import '../theme.dart';
import '../widgets/app_update.dart';
import '../widgets/agent_icon.dart';
import '../widgets/common.dart';
import '../widgets/session_tile.dart';
import '../api/ccswitch.dart';
import 'ccswitch_page.dart';
import 'chatroom_page.dart';
import 'deepseek_page.dart';
import 'devices_page.dart';
import 'files_page.dart';
import 'settings_page.dart';

/// 总览：项目 / 未归属 / 归档三栏，左右滑动切换。
class HomePage extends StatefulWidget {
  const HomePage({super.key});

  @override
  State<HomePage> createState() => _HomePageState();
}

class _HomePageState extends State<HomePage> with SingleTickerProviderStateMixin, WidgetsBindingObserver {
  late final TabController _tabs = TabController(length: 3, vsync: this);
  late final AppState _app;
  String? _lastPresent;
  // 电脑上装了 CC Switch 才显示它的入口
  bool _ccswitch = false;
  // 服务器上发布了更新的版本时，这里放着新版本号；关掉后本次不再提示
  String? _newVersion;
  bool _updateDismissed = false;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _app = AppScope.read(context);
    _app.addListener(_onPresent);
    AppScope.read(context).api.ccStatus().then((s) => mounted && s.installed ? setState(() => _ccswitch = true) : null, onError: (_) {});
    _checkUpdate();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) _checkUpdate();
  }

  /// 电脑上的 projdeck 发布了新的安卓版本就提示一下（版本号是「2.4.4+441178」这种，后面是 build 号）。
  Future<void> _checkUpdate() async {
    try {
      final server = await AppScope.read(context).api.androidApp();
      if (server == null) return;
      final mine = await Native.appVersion();
      final latest = int.tryParse(server['version'].toString().split('+').last) ?? 0;
      final current = (mine['code'] as num?)?.toInt() ?? 0;
      if (latest > current && mounted && !_updateDismissed) setState(() => _newVersion = server['version'].toString().split('+').first);
    } catch (_) {
      // 连不上就下次再说
    }
  }

  Future<void> _downloadUpdate() async {
    final app = AppScope.read(context);
    if (!mounted) return;
    await installAppUpdate(context, app.conn);
  }

  void _onPresent() {
    final p = _app.latestPresent;
    if (p == null || p.id == _lastPresent) return;
    _lastPresent = p.id;
    if (!mounted) return;
    final url = _app.conn.base.resolve(p.url).toString();
    showDialog<void>(
      context: context,
      builder: (ctx) => Dialog(
        insetPadding: const EdgeInsets.all(12),
        child: ConstrainedBox(
          constraints: BoxConstraints(maxWidth: 720, maxHeight: MediaQuery.sizeOf(ctx).height * 0.85),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 10, 4, 4),
                child: Row(
                  children: [
                    Expanded(child: Text(p.title, maxLines: 1, overflow: TextOverflow.ellipsis)),
                    IconButton(tooltip: '关闭', icon: const Icon(Icons.close_rounded), onPressed: () => Navigator.pop(ctx)),
                  ],
                ),
              ),
              Flexible(
                child: InteractiveViewer(
                  maxScale: 4,
                  child: Image.network(
                    url,
                    headers: {'Cookie': 'projdeck_key=${_app.conn.key}'},
                    fit: BoxFit.contain,
                    errorBuilder: (_, _, _) => const Padding(padding: EdgeInsets.all(24), child: Text('图片加载失败')),
                  ),
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 4, 16, 12),
                child: Align(alignment: Alignment.centerLeft, child: Text(p.path, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 11, color: Palette.of(context).mutedFg))),
              ),
            ],
          ),
        ),
      ),
    );
  }

  @override
  void dispose() {
    _app.removeListener(_onPresent);
    WidgetsBinding.instance.removeObserver(this);
    _tabs.dispose();
    super.dispose();
  }

  /// 点了左上角的状态汇总：当前列表按状态排（需处理、工作中、已完成在前）；在「归档」栏就先回到「未归属」。
  void _sortByStatus() {
    final app = AppScope.read(context);
    if (_tabs.index == 0) {
      app.projectSort = ProjectSort.status;
    } else {
      if (_tabs.index == 2) _tabs.animateTo(1);
      app.unassignedSort = UnassignedSort.status;
    }
  }

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final p = Palette.of(context);
    final o = app.overview;
    // 空会话只放在「DeepSeek 对话」总览里，不塞进项目/未归属列表。
    bool visible(Session s) => (s.kind != SessionKind.harness || !s.title.startsWith('空会话')) && (app.showHidden || !s.hidden);
    final hiddenCount = o == null ? 0 : [...o.projects.expand((p) => p.sessions), ...o.unassigned].where((s) => s.hidden).length;
    final unassigned = o?.unassigned.where(visible).toList() ?? [];
    final archivedCount = (o?.archived.length ?? 0) + (o?.projects.where((p) => p.archived).length ?? 0);
    // 左上角状态汇总统计的会话：列表里看得到的 agent（归档的项目、终端、隐藏的不算）
    final live = o == null
        ? const <Session>[]
        : [...o.projects.where((pr) => !pr.archived).expand((pr) => pr.sessions), ...o.unassigned]
            .where((s) => s.kind != SessionKind.shell && visible(s))
            .toList();

    return Scaffold(
      body: SafeArea(
        bottom: false,
        child: SlidableAutoCloseBehavior(
          child: Column(
            children: [
              // 图标单独一行：和标签挤在一行时，图标一多（最多 5 个）标签只剩四十几宽，「未归属」「归档」的文字会被计数挤没
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 2, 6, 0),
                child: Row(
                  children: [
                    Expanded(
                      child: _StatusSummary(
                        sessions: live,
                        connected: app.connected,
                        herdrOnline: o?.herdrOnline,
                        onTap: _sortByStatus,
                      ),
                    ),
                    if (hiddenCount > 0)
                      IconButton(
                        tooltip: app.showHidden ? '不显示隐藏的会话' : '显示隐藏的会话（$hiddenCount）',
                        icon: AnimatedSwitcher(
                          duration: const Duration(milliseconds: 200),
                          child: Icon(
                            app.showHidden ? Icons.visibility_outlined : Icons.visibility_off_outlined,
                            key: ValueKey(app.showHidden),
                            size: 20,
                          ),
                        ),
                        onPressed: () => app.showHidden = !app.showHidden,
                      ),
                    if (o?.harness?.configured == true)
                      IconButton(
                        tooltip: 'DeepSeek 对话',
                        icon: const AgentIcon(kind: SessionKind.harness, size: 22),
                        onPressed: () => DeepSeekPage.open(context),
                      ),
                    IconButton(
                      tooltip: 'AI 聊天室：让几个 agent 一起讨论',
                      icon: const Icon(Icons.forum_outlined, size: 21),
                      onPressed: () => ChatRoomPage.open(context),
                    ),
                    if (_ccswitch)
                      IconButton(
                        tooltip: 'CC Switch：用量、切换供应商',
                        icon: const Icon(Icons.swap_horiz_rounded, size: 22),
                        onPressed: () => CcSwitchPage.open(context),
                      ),
                    IconButton(
                      tooltip: '设备：连进来的手机',
                      icon: const Icon(Icons.smartphone_rounded, size: 21),
                      onPressed: () => DevicesPage.open(context),
                    ),
                    IconButton(
                      tooltip: '设置',
                      icon: const Icon(Icons.settings_outlined, size: 20),
                      onPressed: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => const SettingsPage())),
                    ),
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(12, 0, 12, 4),
                child: Container(
                  height: 38,
                  decoration: BoxDecoration(color: p.muted, borderRadius: BorderRadius.circular(10)),
                  padding: const EdgeInsets.all(3),
                  child: TabBar(
                    controller: _tabs,
                    dividerHeight: 0,
                    indicatorSize: TabBarIndicatorSize.tab,
                    indicator: BoxDecoration(
                      color: p.bg,
                      borderRadius: BorderRadius.circular(8),
                      border: Border.all(color: p.border),
                    ),
                    labelColor: p.fg,
                    unselectedLabelColor: p.mutedFg,
                    labelPadding: const EdgeInsets.symmetric(horizontal: 4),
                    labelStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w500),
                    splashBorderRadius: BorderRadius.circular(8),
                    tabs: [
                      const Tab(text: '项目'),
                      _TabLabel('未归属', unassigned.length),
                      _TabLabel('归档', archivedCount),
                    ],
                  ),
                ),
              ),
              if (_newVersion != null)
                _UpdateBanner(
                  version: _newVersion!,
                  onUpdate: _downloadUpdate,
                  onDismiss: () => setState(() {
                    _updateDismissed = true;
                    _newVersion = null;
                  }),
                ),
              if (!app.connected || (o != null && !o.herdrOnline)) _Banner(overview: o, connected: app.connected),
              Expanded(
                child: o == null
                    ? const Center(child: CircularProgressIndicator(strokeWidth: 2))
                    : TabBarView(
                        controller: _tabs,
                        children: [
                          _ProjectsTab(overview: o, visible: visible),
                          _UnassignedTab(sessions: unassigned),
                          _ArchivedTab(overview: o),
                        ],
                      ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// 图标行左边：一个圆点表示和电脑连没连上（绿：正常，黄：连上了但 herdr 没在运行，红：连不上），
/// 后面是多少个 agent 在工作 / 等你处理 / 已完成，是 0 的不显示。颜色和列表里会话图标上的状态点一致。点了按状态排序。
class _StatusSummary extends StatelessWidget {
  final List<Session> sessions;
  final bool connected;

  /// null：还没拿到总览。
  final bool? herdrOnline;
  final VoidCallback onTap;
  const _StatusSummary({required this.sessions, required this.connected, required this.herdrOnline, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final items = [
      for (final (status, icon, color) in [
        (SessionStatus.working, Icons.autorenew_rounded, p.working),
        (SessionStatus.blocked, Icons.priority_high_rounded, p.blocked),
        (SessionStatus.done, Icons.check_rounded, p.done),
      ])
        (count: sessions.where((s) => s.status == status).length, label: statusLabel[status]!, icon: icon, color: color),
    ].where((e) => e.count > 0).toList();
    final dot = !connected
        ? p.blocked
        : switch (herdrOnline) {
            null => p.mutedFg,
            false => p.working,
            true => p.done,
          };
    final muted = TextStyle(fontSize: 13, color: p.mutedFg);
    final Widget content;
    final String tip;
    if (!connected) {
      content = Text('未连接', style: muted);
      tip = '连不上电脑';
    } else if (herdrOnline == null) {
      content = const SizedBox.shrink();
      tip = '正在加载';
    } else if (items.isEmpty) {
      content = Text('都空闲', style: muted);
      tip = '没有 agent 在工作、等你处理或刚完成';
    } else {
      content = Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          for (final (i, e) in items.indexed) ...[
            if (i > 0) const SizedBox(width: 10),
            Icon(e.icon, size: 15, color: e.color),
            const SizedBox(width: 2),
            Text(
              '${e.count}',
              style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: e.color, fontFeatures: const [FontFeature.tabularFigures()]),
            ),
          ],
        ],
      );
      tip = '${items.map((e) => '${e.count} 个${e.label}').join('，')}。点一下按状态排序';
    }
    return Align(
      alignment: Alignment.centerLeft,
      child: Tooltip(
        message: tip,
        child: InkWell(
          onTap: items.isEmpty ? null : onTap,
          borderRadius: BorderRadius.circular(8),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 10),
            // 图标最多 5 个时左边只剩一百三十几宽，计数多到放不下就整体缩小，不换行也不溢出
            child: FittedBox(
              fit: BoxFit.scaleDown,
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Container(width: 8, height: 8, decoration: BoxDecoration(color: dot, shape: BoxShape.circle)),
                  const SizedBox(width: 8),
                  content,
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _TabLabel extends StatelessWidget {
  final String text;
  final int count;
  const _TabLabel(this.text, this.count);

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    // 标签变窄时文字先省略，计数徽标完整保留，不会被挤出标签
    return Tab(
      height: 30,
      child: Row(
        mainAxisSize: MainAxisSize.min,
        mainAxisAlignment: MainAxisAlignment.center,
        children: [
          Flexible(child: Text(text, maxLines: 1, overflow: TextOverflow.ellipsis, softWrap: false)),
          if (count > 0) ...[
            const SizedBox(width: 4),
            Container(
              constraints: const BoxConstraints(minWidth: 16),
              padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
              decoration: BoxDecoration(color: p.fg.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(8)),
              child: Text(
                '$count',
                textAlign: TextAlign.center,
                style: TextStyle(fontSize: 10, height: 1.3, color: p.fg.withValues(alpha: 0.75), fontFeatures: const [FontFeature.tabularFigures()]),
              ),
            ),
          ],
        ],
      ),
    );
  }
}

/// 连不上电脑、或 herdr 没在运行。
/// 有新版本：一条可以关掉的提示，点「更新」下载安装包（下载完成后点通知安装）。
class _UpdateBanner extends StatelessWidget {
  final String version;
  final VoidCallback onUpdate;
  final VoidCallback onDismiss;
  const _UpdateBanner({required this.version, required this.onUpdate, required this.onDismiss});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 4, 12, 4),
      padding: const EdgeInsets.fromLTRB(12, 8, 6, 8),
      decoration: BoxDecoration(color: p.done.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(10)),
      child: Row(
        children: [
          Icon(Icons.system_update_rounded, size: 18, color: p.done),
          const SizedBox(width: 8),
          Expanded(child: Text('有新版本 $version', style: TextStyle(fontSize: 13, color: p.done))),
          TextButton(onPressed: onUpdate, child: const Text('更新')),
          IconButton(onPressed: onDismiss, icon: Icon(Icons.close_rounded, size: 18, color: p.mutedFg), tooltip: '这次不提示'),
        ],
      ),
    );
  }
}

class _Banner extends StatelessWidget {
  final Overview? overview;
  final bool connected;
  const _Banner({required this.overview, required this.connected});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final app = AppScope.read(context);
    final herdrDown = connected && overview != null && !overview!.herdrOnline;
    return Container(
      margin: const EdgeInsets.fromLTRB(12, 4, 12, 4),
      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
      decoration: BoxDecoration(color: p.destructive.withValues(alpha: 0.1), borderRadius: BorderRadius.circular(10)),
      child: Row(
        children: [
          Icon(herdrDown ? Icons.terminal_rounded : Icons.cloud_off_rounded, size: 18, color: p.destructive),
          const SizedBox(width: 8),
          Expanded(
            child: Text(herdrDown ? 'herdr 没有在运行' : '正在连接电脑…', style: TextStyle(fontSize: 13, color: p.destructive)),
          ),
          if (herdrDown) TextButton(onPressed: () => run(context, app.api.startHerdr), child: const Text('启动 herdr')),
        ],
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// 项目
// ---------------------------------------------------------------------------

class _ProjectsTab extends StatelessWidget {
  final Overview overview;
  final bool Function(Session) visible;
  const _ProjectsTab({required this.overview, required this.visible});

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final sort = app.projectSort;
    final projects = sortProjects(overview.projects, sort);
    final header = Padding(
      padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
      child: Align(
        alignment: Alignment.centerRight,
        child: SegmentedSwitch(value: sort, options: projectSortLabels, onChanged: (v) => app.projectSort = v),
      ),
    );
    if (projects.isEmpty) {
      return ListView(
        children: [
          header,
          const _Empty(icon: Icons.folder_open_rounded, text: '还没有项目'),
        ],
      );
    }
    if (sort != ProjectSort.custom) {
      return ListView(
        padding: const EdgeInsets.only(bottom: 32),
        children: [
          header,
          for (final pr in projects) _ProjectGroup(key: ValueKey(pr.id), project: pr, sessions: pr.sessions.where(visible).toList(), sort: sort),
        ],
      );
    }
    // 自定义：按住标题右侧的把手拖动
    return ReorderableListView.builder(
      padding: const EdgeInsets.only(bottom: 32),
      header: header,
      buildDefaultDragHandles: false,
      itemCount: projects.length,
      proxyDecorator: (child, _, _) => Material(color: Palette.of(context).card, elevation: 6, borderRadius: BorderRadius.circular(12), child: child),
      onReorderItem: (from, to) {
        final ids = projects.map((p) => p.id).toList();
        ids.insert(to, ids.removeAt(from));
        run(context, () => app.api.reorderProjects(ids));
      },
      itemBuilder: (context, i) {
        final pr = projects[i];
        return _ProjectGroup(key: ValueKey(pr.id), project: pr, sessions: pr.sessions.where(visible).toList(), sort: sort, dragIndex: i);
      },
    );
  }
}

class _ProjectGroup extends StatelessWidget {
  final Project project;
  final List<Session> sessions;
  final ProjectSort sort;
  final int? dragIndex;
  const _ProjectGroup({super.key, required this.project, required this.sessions, required this.sort, this.dragIndex});

  Future<void> _start(BuildContext context, SessionKind kind) async {
    final app = AppScope.read(context);
    HapticFeedback.lightImpact();
    final paneId = await run(context, () => app.api.startSession(project.id, kind));
    if (paneId != null && context.mounted) openSession(context, paneId);
  }

  Future<void> _editNote(BuildContext context) async {
    final v = await promptText(context, title: '项目备注', initial: project.note ?? '', hint: '给「${project.name}」写个备注，留空清除');
    if (v == null || v == (project.note ?? '') || !context.mounted) return;
    await run(context, () => AppScope.read(context).api.updateProject(project.id, {'note': v}));
  }

  /// 一个按钮选 agent 类型，避免每个项目行排一排图标。
  void _pickAgent(BuildContext context, List<SessionKind> agents) {
    HapticFeedback.lightImpact();
    showActions(
      context,
      title: '新开 agent',
      actions: [
        for (final k in agents) SheetAction(Icons.add_rounded, '新开 ${kindLabel[k]}', () => _start(context, k)),
      ],
    );
  }

  void _menu(BuildContext context) {
    final app = AppScope.read(context);
    final available = availableAgentKinds(AppScope.read(context).overview);
    final starters = [
      if (available.contains(project.defaultAgent)) project.defaultAgent,
      ...available.where((k) => k != project.defaultAgent),
    ];
    showActions(
      context,
      title: project.note ?? project.name,
      subtitle: shortPath(project.path),
      actions: [
        SheetAction(Icons.edit_note_rounded, project.note == null ? '添加备注' : '修改备注', () => _editNote(context)),
        SheetAction(Icons.folder_open_rounded, '文件', () => FilesPage.open(context, project)),
        for (final k in starters) SheetAction(Icons.add_rounded, '新开 ${kindLabel[k]}', () => _start(context, k)),
        SheetAction(Icons.terminal_rounded, '新开临时终端', () => _start(context, SessionKind.shell)),
        SheetAction(Icons.copy_rounded, '复制路径', () {
          Clipboard.setData(ClipboardData(text: project.path));
          toast(context, '已复制');
        }),
        SheetAction(
          project.notify ? Icons.notifications_off_outlined : Icons.notifications_outlined,
          project.notify ? '不推送这个项目的通知' : '推送这个项目的通知',
          () => run(context, () => app.api.updateProject(project.id, {'notify': !project.notify})),
        ),
        SheetAction(Icons.archive_outlined, '归档项目', () => run(context, () => app.api.updateProject(project.id, {'archived': true}), success: '已归档')),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    final sorted = sortProjectSessions(sessions, sort);
    final available = availableAgentKinds(AppScope.read(context).overview);
    final starters = [
      if (available.contains(project.defaultAgent)) project.defaultAgent,
      ...available.where((k) => k != project.defaultAgent),
    ];
    return Padding(
      padding: const EdgeInsets.fromLTRB(4, 6, 4, 10),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          InkWell(
            borderRadius: BorderRadius.circular(10),
            onLongPress: () {
              HapticFeedback.mediumImpact();
              _menu(context);
            },
            onDoubleTap: () => _editNote(context),
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 6, 4, 6),
              child: Row(
                children: [
                  // 备注醒目地显示在最上面，文件夹名和路径退到下面一行
                  Expanded(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        AnimatedSize(
                          duration: const Duration(milliseconds: 200),
                          alignment: Alignment.topLeft,
                          child: Text(
                            project.note ?? project.name,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                            style: TextStyle(fontSize: project.note != null ? 18 : 15, fontWeight: FontWeight.w600, height: 1.3),
                          ),
                        ),
                        Text.rich(
                          TextSpan(
                            children: [
                              if (project.note != null)
                                TextSpan(
                                  text: '${project.name} · ',
                                  style: TextStyle(color: p.fg.withValues(alpha: 0.7), fontWeight: FontWeight.w500),
                                ),
                              TextSpan(
                                text: shortPath(project.path),
                                style: const TextStyle(fontFamily: mono),
                              ),
                            ],
                          ),
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontSize: 11, color: p.mutedFg),
                        ),
                      ],
                    ),
                  ),
                  _IconTap(
                    tooltip: '文件',
                    onTap: () => FilesPage.open(context, project),
                    child: Icon(Icons.folder_open_rounded, size: 20, color: p.folder),
                  ),
                  _IconTap(
                    tooltip: '更多',
                    onTap: () => _menu(context),
                    child: Icon(Icons.more_horiz_rounded, size: 20, color: p.mutedFg),
                  ),
                  if (dragIndex != null)
                    ReorderableDragStartListener(
                      index: dragIndex!,
                      child: Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 8),
                        child: Icon(Icons.drag_indicator_rounded, size: 20, color: p.mutedFg),
                      ),
                    ),
                ],
              ),
            ),
          ),
          Padding(
            padding: const EdgeInsets.only(left: 6),
            child: Row(
              children: [
                _IconTap(
                  tooltip: '新开 agent（选择类型）',
                  onTap: () => _pickAgent(context, starters),
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      AgentIcon(kind: starters.first, size: 24),
                      Icon(Icons.expand_more_rounded, size: 18, color: p.mutedFg),
                    ],
                  ),
                ),
                _IconTap(
                  tooltip: '新开临时终端',
                  onTap: () => _start(context, SessionKind.shell),
                  child: const AgentIcon(kind: SessionKind.shell, size: 24),
                ),
              ],
            ),
          ),
          AnimatedSize(
            duration: const Duration(milliseconds: 220),
            curve: Curves.easeOutCubic,
            alignment: Alignment.topCenter,
            child: sorted.isEmpty
                ? Padding(
                    padding: const EdgeInsets.fromLTRB(14, 2, 14, 4),
                    child: Text('没有运行中的会话，点上方图标新开一个', style: TextStyle(fontSize: 12, color: p.mutedFg)),
                  )
                : Column(
                    children: [for (final s in sorted) SessionTile(key: ValueKey(s.paneId), session: s, project: project)],
                  ),
          ),
        ],
      ),
    );
  }
}

class _IconTap extends StatelessWidget {
  final String tooltip;
  final VoidCallback onTap;
  final Widget child;
  const _IconTap({required this.tooltip, required this.onTap, required this.child});

  @override
  Widget build(BuildContext context) => Tooltip(
    message: tooltip,
    child: InkResponse(
      onTap: onTap,
      radius: 22,
      child: Padding(padding: const EdgeInsets.all(8), child: child),
    ),
  );
}

// ---------------------------------------------------------------------------
// 未归属
// ---------------------------------------------------------------------------

class _UnassignedTab extends StatelessWidget {
  final List<Session> sessions;
  const _UnassignedTab({required this.sessions});

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final p = Palette.of(context);
    final sort = app.unassignedSort;
    final sorted = sortUnassigned(sessions, sort);
    Future<void> start(SessionKind kind) async {
      HapticFeedback.lightImpact();
      final paneId = await run(context, () => app.api.startUnassignedSession(kind));
      if (paneId != null && context.mounted) openSession(context, paneId);
    }

    // 新开会话：一个 agent 选择按钮 + 一个终端按钮，在主目录里启动
    final agents = availableAgentKinds(app.overview);
    void pickAgent() {
      HapticFeedback.lightImpact();
      showActions(
        context,
        title: '新开 agent',
        actions: [for (final k in agents) SheetAction(Icons.add_rounded, '新开 ${kindLabel[k]}', () => start(k))],
      );
    }
    final starters = Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        _IconTap(
          tooltip: '新开 agent（选择类型）',
          onTap: pickAgent,
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              AgentIcon(kind: agents.first, size: 24),
              Icon(Icons.expand_more_rounded, size: 18, color: p.mutedFg),
            ],
          ),
        ),
        _IconTap(
          tooltip: '新开终端（在主目录）',
          onTap: () => start(SessionKind.shell),
          child: const AgentIcon(kind: SessionKind.shell, size: 24),
        ),
      ],
    );
    // 空间足够时排序和创建入口同一行；窄屏自动换行。
    final header = Padding(
      padding: const EdgeInsets.fromLTRB(12, 2, 4, 4),
      child: Wrap(
        alignment: WrapAlignment.spaceBetween,
        crossAxisAlignment: WrapCrossAlignment.center,
        spacing: 8,
        runSpacing: 4,
        children: [
          SegmentedSwitch(value: sort, options: unassignedSortLabels, onChanged: (v) => app.unassignedSort = v),
          starters,
        ],
      ),
    );
    if (sorted.isEmpty) {
      return ListView(
        children: [
          header,
          const _Empty(icon: Icons.inbox_rounded, text: '没有未归属的会话'),
        ],
      );
    }
    if (sort != UnassignedSort.herdr) {
      return ListView(
        padding: const EdgeInsets.fromLTRB(4, 0, 4, 32),
        children: [
          header,
          for (final s in sorted) SessionTile(key: ValueKey(s.paneId), session: s),
        ],
      );
    }
    // herdr 顺序：按住右侧把手拖动，电脑上 herdr 的侧栏同步调整
    return ReorderableListView.builder(
      padding: const EdgeInsets.fromLTRB(4, 0, 4, 32),
      header: header,
      buildDefaultDragHandles: false,
      itemCount: sorted.length,
      proxyDecorator: (child, _, _) => Material(color: p.card, elevation: 6, borderRadius: BorderRadius.circular(12), child: child),
      onReorderItem: (from, to) {
        final list = [...sorted];
        final moved = list.removeAt(from);
        if (moved.isExternal) return;
        list.insert(to, moved);
        final i = list.indexOf(moved);
        final before = list.skip(i + 1).where((s) => !s.isExternal).firstOrNull;
        run(context, () => app.api.moveBefore(moved.paneId, before?.paneId));
      },
      itemBuilder: (context, i) => SessionTile(
        key: ValueKey(sorted[i].paneId),
        session: sorted[i],
        handle: sorted[i].isExternal
            ? null
            : ReorderableDragStartListener(
                index: i,
                child: Padding(
                  padding: const EdgeInsets.only(left: 8),
                  child: Icon(Icons.drag_indicator_rounded, size: 20, color: p.mutedFg),
                ),
              ),
      ),
    );
  }
}

// ---------------------------------------------------------------------------
// 归档
// ---------------------------------------------------------------------------

class _ArchivedTab extends StatelessWidget {
  final Overview overview;
  const _ArchivedTab({required this.overview});

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    final p = Palette.of(context);
    final archivedProjects = overview.projects.where((p) => p.archived).toList();
    final names = {for (final p in overview.projects) p.id: p.note ?? p.name};
    if (overview.archived.isEmpty && archivedProjects.isEmpty) return const _Empty(icon: Icons.archive_outlined, text: '没有归档的会话');
    return ListView(
      padding: const EdgeInsets.fromLTRB(4, 4, 4, 32),
      children: [
        for (final a in overview.archived)
          ListTile(
            leading: AgentIcon(kind: a.kind),
            title: Text(a.title, maxLines: 1, overflow: TextOverflow.ellipsis),
            subtitle: Text(
              a.projectId != null ? (names[a.projectId] ?? '已删除的项目') : shortPath(a.cwd),
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12, color: p.mutedFg),
            ),
            onTap: () async {
              final paneId = await run(context, () => app.api.restore(a.id));
              if (paneId != null && context.mounted) openSession(context, paneId);
            },
            onLongPress: () => showActions(
              context,
              title: a.title,
              subtitle: shortPath(a.cwd),
              actions: [
                SheetAction(Icons.unarchive_outlined, '恢复（继续这个对话）', () async {
                  final paneId = await run(context, () => app.api.restore(a.id));
                  if (paneId != null && context.mounted) openSession(context, paneId);
                }),
                SheetAction(Icons.delete_outline_rounded, '删除归档记录', () async {
                  if (await confirm(context, title: '删除这条归档记录？', body: '只删除 projdeck 里的记录，对话文件本身不会删除。', action: '删除', destructive: true) &&
                      context.mounted) {
                    run(context, () => app.api.deleteArchive(a.id));
                  }
                }, destructive: true),
              ],
            ),
          ),
        if (archivedProjects.isNotEmpty) ...[
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
            child: Text('归档的项目', style: TextStyle(fontSize: 12, color: p.mutedFg)),
          ),
          for (final pr in archivedProjects)
            ListTile(
              leading: Icon(Icons.folder_outlined, color: p.folder),
              title: Text(pr.note ?? pr.name),
              subtitle: Text(
                shortPath(pr.path),
                style: TextStyle(fontSize: 12, color: p.mutedFg, fontFamily: mono),
              ),
              trailing: TextButton(onPressed: () => run(context, () => app.api.updateProject(pr.id, {'archived': false})), child: const Text('恢复')),
            ),
        ],
      ],
    );
  }
}

class _Empty extends StatelessWidget {
  final IconData icon;
  final String text;
  const _Empty({required this.icon, required this.text});

  @override
  Widget build(BuildContext context) {
    final p = Palette.of(context);
    return Padding(
      padding: const EdgeInsets.only(top: 80),
      child: Column(
        children: [
          Icon(icon, size: 36, color: p.mutedFg),
          const SizedBox(height: 10),
          Text(text, style: TextStyle(color: p.mutedFg)),
        ],
      ),
    );
  }
}
