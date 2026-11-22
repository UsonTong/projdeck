import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:projdeck/api/client.dart';
import 'package:projdeck/api/models.dart';
import 'package:projdeck/pages/project_page.dart';
import 'package:projdeck/project_doc.dart';
import 'package:projdeck/state.dart';
import 'package:projdeck/theme.dart';
import 'package:shared_preferences/shared_preferences.dart';

const md = '''# 骑车网

## 项目简介

<!-- projdeck:description -->
共享单车小程序
<!-- /projdeck:description -->

## 任务记录

### 待办

- [ ] 修登录超时
- [x] 已勾掉的
- [ ] 做支付

### 已完成

- 2026-11-21 部署了新版

## 其他
无
''';

class FakeApi extends Api {
  FakeApi(super.conn);
  bool docExists = true;
  String doc = md;
  List<Map<String, dynamic>> online = [
    {'id': 'm1', 'name': 'DESKTOP-A', 'os': 'windows/amd64', 'rustdeskId': '111'},
  ];

  @override
  Future<dynamic> get(String path) async {
    if (path.endsWith('/doc')) return {'exists': docExists, 'content': doc};
    if (path.contains('/api/chat/rooms')) {
      return {
        'projects': {'小程序': 'qcw', '别的': 'other'},
        'purposes': {'小程序': '讨论小程序开发'},
      };
    }
    if (path.contains('/api/remote/machines')) return {'machines': online};
    return <String, dynamic>{};
  }
}

Project project({String? description = '共享单车小程序'}) => Project.fromJson({
  'id': 'qcw',
  'name': 'qichewang',
  'note': '骑车网',
  'path': '/home/x/Projects/qichewang',
  'description': ?description,
  'machines': [
    {'id': 'm1', 'name': 'DESKTOP-A', 'os': 'windows/amd64', 'rustdeskId': '111'},
    {'id': 'm2', 'name': '离线的机器'},
  ],
  'sessions': [
    {'paneId': 'p1', 'kind': 'claude', 'status': 'working', 'title': '修登录'},
    {'paneId': 'p2', 'kind': 'claude', 'status': 'idle', 'title': '远程协助 · DESKTOP-A'},
  ],
});

Future<FakeApi> mount(WidgetTester t, Project pr) async {
  SharedPreferences.setMockInitialValues({});
  final prefs = await SharedPreferences.getInstance();
  final conn = Connection(Uri.parse('http://127.0.0.1:1'), 'k');
  final api = FakeApi(conn);
  final state = AppState(conn, prefs, api: api)..overview = Overview.fromJson({'projects': [_toJson(pr)], 'unassigned': [], 'archived': []});
  addTearDown(state.dispose);
  await t.pumpWidget(AppScope(state: state, child: MaterialApp(theme: buildTheme(Palette.from(TerminalTheme.fallback)), home: const ProjectPage(projectId: 'qcw'))));
  await t.pump();
  await t.pump(const Duration(milliseconds: 50));
  return api;
}

Map<String, dynamic> _toJson(Project p) => {
  'id': p.id,
  'name': p.name,
  'note': p.note,
  'path': p.path,
  'archived': false,
  'defaultAgent': 'claude',
  'description': ?p.description,
  'machines': [for (final m in p.machines) {'id': m.id, 'name': m.name, 'os': m.os, 'rustdeskId': m.rustdeskId}],
  'sessions': [
    for (final s in p.sessions) {'paneId': s.paneId, 'kind': s.kind.name, 'status': s.status.name, 'title': s.title},
  ],
};

Future<void> openTab(WidgetTester t, String label) async {
  await t.tap(find.descendant(of: find.byKey(const Key('project-tabs')), matching: find.textContaining(label)));
  // 工作中的会话图标一直在转，不能用 pumpAndSettle：先让动画起步，再走满切换的时间
  await t.pump();
  await t.pump(const Duration(milliseconds: 500));
  await t.pump(const Duration(milliseconds: 500));
}

void main() {
  test('PROJECT.md 解析：取一节、统计待办、去标记', () {
    expect(extractSection(md, '## 任务记录'), allOf(contains('### 待办'), contains('### 已完成'), isNot(contains('## 其他'))));
    expect(countOpenTasks(md), 2);
    expect(stripMarkers(md), isNot(contains('projdeck:')));
    expect(extractSection(md, '## 没有'), isNull);
  });

  test('「远程协助 · 机器名」是远程对话', () {
    Session s(String t) => Session.fromJson({'paneId': 'x', 'kind': 'claude', 'title': t});
    expect(isRemoteSession(s('远程协助 · A')), true);
    expect(isRemoteSession(s('远程协助连接客户机确认')), false);
    expect(isRemoteSession(s('修登录')), false);
  });

  testWidgets('项目页有五个栏目，标签上带数量（对话 1、远程 1、聊天室 1、任务 2）', (t) async {
    await mount(t, project());
    final tabs = find.byKey(const Key('project-tabs'));
    for (final label in ['概览', '对话 1', '远程 1', '聊天室 1', '任务 2']) {
      expect(find.descendant(of: tabs, matching: find.text(label)), findsOneWidget, reason: label);
    }
  });

  testWidgets('概览：显示项目描述和 PROJECT.md 内容，托管块标记不显示', (t) async {
    await mount(t, project());
    expect(find.text('共享单车小程序'), findsWidgets);
    expect(find.textContaining('projdeck:'), findsNothing);
    expect(find.byKey(const Key('no-description')), findsNothing);
  });

  testWidgets('旧项目没有描述：概览顶部提示去补描述', (t) async {
    await mount(t, project(description: null));
    expect(find.byKey(const Key('no-description')), findsOneWidget);
  });

  testWidgets('远程：绑定的机器显示在线/离线，只有在线的能点「连接」', (t) async {
    await mount(t, project());
    await openTab(t, '远程');
    expect(find.text('DESKTOP-A'), findsOneWidget);
    expect(find.text('离线的机器'), findsOneWidget);
    expect(find.text('在线'), findsOneWidget);
    expect(find.text('离线'), findsOneWidget);
    final on = t.widget<FilledButton>(find.byKey(const Key('connect-m1')));
    final off = t.widget<FilledButton>(find.byKey(const Key('connect-m2')));
    expect(on.onPressed, isNotNull);
    expect(off.onPressed, isNull);
    expect(find.text('远程协助 · DESKTOP-A'), findsOneWidget, reason: '远程对话列在下面');
  });

  testWidgets('对话：只列普通对话，远程对话不混进来；有「新开对话」', (t) async {
    await mount(t, project());
    await openTab(t, '对话');
    expect(find.text('修登录'), findsOneWidget);
    expect(find.text('远程协助 · DESKTOP-A'), findsNothing);
    expect(find.byKey(const Key('new-chat')), findsOneWidget);
  });

  testWidgets('聊天室：只列属于这个项目的，带用途', (t) async {
    await mount(t, project());
    await openTab(t, '聊天室');
    expect(find.text('# 小程序'), findsOneWidget);
    expect(find.text('讨论小程序开发'), findsOneWidget);
    expect(find.text('# 别的'), findsNothing);
  });

  testWidgets('任务：显示 PROJECT.md 的「任务记录」，不含别的章节', (t) async {
    await mount(t, project());
    await openTab(t, '任务');
    expect(find.textContaining('修登录超时'), findsOneWidget);
    expect(find.textContaining('部署了新版'), findsOneWidget);
    expect(find.textContaining('其他'), findsNothing, reason: '「其他」是 PROJECT.md 里任务记录之后的章节');
  });
}
