import 'package:flutter/material.dart';
import 'package:projdeck/chat_rooms.dart';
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
  final posts = <String>[];
  final calls = <String>[];

  @override
  Future<dynamic> put(String path, Object body) async {
    calls.add('PUT $path $body');
    return <String, dynamic>{};
  }

  @override
  Future<dynamic> patch(String path, Object body) async {
    calls.add('PATCH $path $body');
    return <String, dynamic>{};
  }

  @override
  Future<dynamic> delete(String path) async {
    calls.add('DELETE $path');
    return <String, dynamic>{};
  }

  @override
  Future<dynamic> post(String path, [Object? body]) async {
    posts.add('$path $body');
    return <String, dynamic>{'paneId': 'new-pane'};
  }

  bool docExists = true;
  String doc = md;
  List<Map<String, dynamic>> online = [
    {'id': 'm1', 'name': 'DESKTOP-A', 'os': 'windows/amd64', 'rustdeskId': '111'},
    {'id': 'm3', 'name': '新客户机', 'os': 'windows/amd64', 'rustdeskId': '333'},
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
    {'paneId': 'p1', 'kind': 'claude', 'status': 'working', 'title': '修登录', 'focus': '修登录超时的问题'},
    {'paneId': 'p2', 'kind': 'claude', 'status': 'idle', 'title': '远程协助 · DESKTOP-A'},
  ],
});

/// 假的聊天室操作：不连网，只记下做了什么（真的 ws 协议在 chat_rooms_test.dart 里单独测）。
class FakeOps extends ChatRoomOps {
  FakeOps() : super(() => throw UnimplementedError());
  final rooms = ['general', '小程序', '别的'];
  final log = <String>[];

  @override
  Future<List<String>> channels() async => [...rooms];
  @override
  Future<void> create(String name) async {
    log.add('create $name');
    rooms.add(name);
  }

  @override
  Future<void> rename(String from, String to) async => log.add('rename $from $to');
  @override
  Future<void> delete(String name) async => log.add('delete $name');
}

Future<FakeApi> mount(WidgetTester t, Project pr, {FakeOps? chat, String? doc}) async {
  SharedPreferences.setMockInitialValues({});
  final prefs = await SharedPreferences.getInstance();
  final conn = Connection(Uri.parse('http://127.0.0.1:1'), 'k');
  final api = FakeApi(conn);
  if (doc != null) api.doc = doc;
  final state = AppState(conn, prefs, api: api)
    ..overview = Overview.fromJson({
      'projects': [_toJson(pr)],
      'unassigned': [],
      'archived': [],
    });
  addTearDown(state.dispose);
  await t.pumpWidget(
    AppScope(
      state: state,
      child: MaterialApp(
        theme: buildTheme(Palette.from(TerminalTheme.fallback)),
        home: ProjectPage(projectId: 'qcw', chatOps: chat),
      ),
    ),
  );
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
  'machines': [
    for (final m in p.machines) {'id': m.id, 'name': m.name, 'os': m.os, 'rustdeskId': m.rustdeskId},
  ],
  'sessions': [
    for (final s in p.sessions) {'paneId': s.paneId, 'kind': s.kind.name, 'status': s.status.name, 'title': s.title, 'focus': s.focus},
  ],
};

Future<void> openTab(WidgetTester t, String label) async {
  await t.tap(find.descendant(of: find.byKey(const Key('project-tabs')), matching: find.textContaining(label)));
  // 工作中的会话图标一直在转，不能用 pumpAndSettle：先让动画起步，再走满切换的时间
  await t.pump();
  await t.pump(const Duration(milliseconds: 500));
  await t.pump(const Duration(milliseconds: 500));
}

const full = '''## 服务器与连接
<!-- projdeck:servers -->
（还没有绑定）
<!-- /projdeck:servers -->

### 其他服务器（手写，projdeck 不会改）

- 生产服务器：（项目里没找到，待补充）。
- 代码仓库：`https://github.com/x/y`
- 本机开发：`pnpm dev`
- 部署方式：`deploy.sh`
- 测试环境演练：`rehearsal.sh`

## 任务记录
### 待办
- [ ] 向甲方要服务器
- [x] 已勾掉的
- [ ] 做支付

### 已完成
- 2026-11-16：签订合同，建骨架
- 2026-11-20～21：Role B Sprint 0–2
- 说明：本节依据 git 提交整理
- 没有日期的一条

## 其他
''';

const doingMd = '''## 任务记录
### 待办
- [ ] 做支付

### 进行中
- [~] 修登录超时（Claude，2026-11-22 开始）
- 手写的一条

### 已完成
- 2026-11-20：签合同
''';

void main() {
  overviewTests();
  test('进行中：一句话概括、旧版的「（谁，日期 开始）」不显示、手写条目也算，计入进度和未完成数', () {
    final t = parseTasks(doingMd);
    expect(t.doing.map((x) => x.text), ['修登录超时', '手写的一条']);
    expect(taskProgress(t), (done: 1, total: 4, percent: 25));
    expect(countOpenTasks(doingMd), 3);
    expect(parseTasks('# 没有').doing, isEmpty);
  });

  testWidgets('概览：有「正在改」卡片，只列小功能概括，不带谁、日期，也不列对话', (t) async {
    await mount(t, project(), doc: doingMd);
    expect(find.byKey(const Key('doing-card')), findsOneWidget);
    expect(find.text('正在改'), findsOneWidget);
    expect(find.textContaining('修登录超时'), findsWidgets);
    expect(find.textContaining('开始'), findsNothing);
    expect(find.textContaining('对话在工作'), findsNothing);
    expect(find.textContaining('修登录超时'), findsWidgets);
  });

  testWidgets('概览：PROJECT.md 没写进行中，也用正在工作的 Claude 对话里用户最近交代的话显示「正在改」（不用对话标题）', (t) async {
    await mount(t, project());
    expect(find.byKey(const Key('doing-card')), findsOneWidget);
    expect(find.text('修登录超时的问题'), findsOneWidget);
    expect(find.text('修登录'), findsNothing, reason: '对话标题不在卡片里');
  });

  testWidgets('概览「正在改」：Codex 用最近交代的话，DeepSeek 这类没有对话记录的用对话标题', (t) async {
    final pr = Project.fromJson({
      'id': 'qcw',
      'name': 'qichewang',
      'path': '/home/x/Projects/qichewang',
      'description': '共享单车小程序',
      'sessions': [
        {'paneId': 'c1', 'kind': 'codex', 'status': 'working', 'title': 'codex', 'focus': '把登录页验证码改成滑块'},
        {'paneId': 'h1', 'kind': 'harness', 'status': 'working', 'title': '整理接口文档'},
        {'paneId': 'c2', 'kind': 'codex', 'status': 'idle', 'title': 'codex', 'focus': '早就做完的事'},
      ],
    });
    await mount(t, pr);
    expect(find.text('把登录页验证码改成滑块'), findsOneWidget);
    expect(find.text('整理接口文档'), findsOneWidget);
    expect(find.text('codex'), findsNothing);
    expect(find.text('早就做完的事'), findsNothing, reason: '没在工作的不算正在改');
  });

  testWidgets('任务栏：进行中单独一组，只给「标记完成」，不能再交给 agent', (t) async {
    final api = await mount(t, project(), doc: doingMd);
    await openTab(t, '任务');
    expect(find.byKey(const Key('doing-tasks')), findsOneWidget);
    expect(find.byKey(const Key('hand-off-修登录超时')), findsNothing);
    await t.tap(find.byKey(const Key('complete-修登录超时')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    expect(api.posts.any((p) => p.contains('/tasks/complete') && p.contains('修登录超时')), true);
  });

  test('任务解析：待办、勾掉的算完成、已完成带日期、「说明」行不算', () {
    final t = parseTasks(full);
    expect(t.todo.map((x) => x.text), ['向甲方要服务器', '做支付']);
    expect(t.done.map((x) => (x.date, x.text)), [(null, '已勾掉的'), ('2026-11-16', '签订合同，建骨架'), ('2026-11-20～21', 'Role B Sprint 0–2'), (null, '没有日期的一条')]);
  });

  test('进度：已完成 / 全部；没有任务是 null', () {
    final p = taskProgress(parseTasks(full))!;
    expect((p.done, p.total, p.percent), (4, 6, 67));
    expect(taskProgress(parseTasks('# 空')), isNull);
  });

  test('服务器条目：标题、内容、图标', () {
    final s = parseServerItems(full);
    expect(s.map((x) => (x.label, x.icon)), [
      ('生产服务器', ServerIconKind.server),
      ('代码仓库', ServerIconKind.repo),
      ('本机开发', ServerIconKind.dev),
      ('部署方式', ServerIconKind.deploy),
      ('测试环境演练', ServerIconKind.test),
    ]);
    expect(s[1].text, startsWith('https://github.com/x/y'));
    expect(plain('改 `a.md` 的 **重点**'), '改 a.md 的 重点');
  });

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
      expect(
        find.descendant(of: tabs, matching: find.text(label)),
        findsOneWidget,
        reason: label,
      );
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

  testWidgets('手机上绑定机器：勾选在线的机器 → 保存 → PATCH 项目 machines（带上原有的）', (t) async {
    final api = await mount(t, project());
    await openTab(t, '远程');
    await t.tap(find.byKey(const Key('bind-machines')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    await t.tap(find.byKey(const Key('bind-m3')));
    await t.pump();
    await t.tap(find.byKey(const Key('bind-save')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    final c = api.calls.firstWhere((x) => x.startsWith('PATCH /api/projects/qcw'), orElse: () => '');
    expect(c, allOf(contains('m3'), contains('m1'), contains('m2')), reason: api.calls.join('\n'));
  });

  testWidgets('手机上解绑机器：点解绑 → 确认 → machines 里去掉它', (t) async {
    final api = await mount(t, project());
    await openTab(t, '远程');
    await t.tap(find.byKey(const Key('unbind-m2')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    await t.tap(find.text('解绑').last);
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    final c = api.calls.firstWhere((x) => x.startsWith('PATCH /api/projects/qcw'), orElse: () => '');
    expect(c, contains('m1'), reason: api.calls.join('\n'));
    expect(c, isNot(contains('m2')));
  });

  testWidgets('手机上新建聊天室：名字 + 用途必填 → 建房间、记用途、归到这个项目', (t) async {
    final chat = FakeOps();
    final api = await mount(t, project(), chat: chat);
    await openTab(t, '聊天室');
    await t.tap(find.byKey(const Key('new-room')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    await t.enterText(find.byKey(const Key('room-name')), '支付');
    await t.tap(find.byKey(const Key('room-create')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    expect(chat.log, isEmpty, reason: '没写用途不创建');
    await t.enterText(find.byKey(const Key('room-purpose')), '讨论支付对接');
    await t.tap(find.byKey(const Key('room-create')));
    await t.pump();
    for (var i = 0; i < 6; i++) {
      await t.pump(const Duration(milliseconds: 200));
    }
    expect(chat.log.contains('create 支付'), true);
    expect(api.calls.any((c) => c.contains('/rooms/%E6%94%AF%E4%BB%98/purpose') && c.contains('讨论支付对接')), true, reason: api.calls.join('\n'));
    expect(api.calls.any((c) => c.contains('/rooms/%E6%94%AF%E4%BB%98/project') && c.contains('qcw')), true);
  });

  testWidgets('手机上管理聊天室：菜单里能改用途、移出项目、删除（大厅不能删）', (t) async {
    final chat = FakeOps();
    final api = await mount(t, project(), chat: chat);
    await openTab(t, '聊天室');
    await t.tap(find.byKey(const Key('room-menu-小程序')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    expect(find.text('改用途'), findsOneWidget);
    expect(find.text('改名'), findsOneWidget);
    await t.tap(find.text('移出项目（变成临时）'));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    expect(api.calls.any((c) => c.startsWith('PUT') && c.contains('/project') && c.contains('null')), true, reason: api.calls.join('\n'));
  });

  testWidgets('手机上任务：待办有「交给 agent」和「标记完成」', (t) async {
    final api = await mount(t, project());
    await openTab(t, '任务');
    await t.tap(find.byKey(const Key('complete-修登录超时')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    expect(api.posts.any((p) => p.contains('/tasks/complete') && p.contains('修登录超时')), true, reason: api.posts.join('\n'));
    await t.tap(find.byKey(const Key('hand-off-修登录超时')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 500));
    expect(find.text('交给谁做'), findsOneWidget);
  });

  testWidgets('任务：显示 PROJECT.md 的「任务记录」，不含别的章节', (t) async {
    await mount(t, project());
    await openTab(t, '任务');
    expect(find.textContaining('修登录超时'), findsOneWidget);
    expect(find.textContaining('部署了新版'), findsOneWidget);
    expect(find.textContaining('其他'), findsNothing, reason: '「其他」是 PROJECT.md 里任务记录之后的章节');
  });
}

// 概览里的卡片
void overviewTests() {
  testWidgets('任务：新建任务只记到待办 → POST /tasks，带标题；标题太短不提交', (t) async {
    final api = await mount(t, project());
    await openTab(t, '任务');
    await t.tap(find.byKey(const Key('new-task')));
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('task-title')), '修');
    await t.tap(find.byKey(const Key('task-submit')));
    await t.pumpAndSettle();
    expect(api.posts.where((p) => p.contains('/tasks')), isEmpty, reason: '一个字的标题不提交');
    await t.tap(find.byKey(const Key('new-task')));
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('task-title')), '修登录超时');
    await t.tap(find.byKey(const Key('task-submit')));
    await t.pumpAndSettle();
    final post = api.posts.firstWhere((p) => p.contains('/api/projects/qcw/tasks'), orElse: () => '');
    expect(post, isNotEmpty, reason: api.posts.join('\n'));
    expect(post, contains('修登录超时'));
    expect(post, isNot(contains('/start')), reason: '没选 agent 只记待办');
  });

  testWidgets('概览：有任务进度条（百分比），待办用图标列出，不是一整篇文字', (t) async {
    await mount(t, project());
    expect(find.byKey(const Key('task-progress')), findsOneWidget);
    expect(find.text('50%'), findsOneWidget); // md 里：待办 2，勾掉 1 + 已完成 1 → 2/4
    expect(find.text('任务进度'), findsOneWidget);
    expect(find.text('最近完成'), findsOneWidget);
    expect(find.byIcon(Icons.radio_button_unchecked_rounded), findsWidgets);
  });

  testWidgets('概览：完整 PROJECT.md 默认折叠，点开才显示', (t) async {
    await mount(t, project());
    expect(find.textContaining('## 其他'), findsNothing);
    await t.drag(find.byType(ListView).first, const Offset(0, -2000)); // 卡片多，折叠条在最下面，先滑到底
    await t.pump();
    await t.tap(find.byKey(const Key('toggle-doc')));
    await t.pump();
    expect(find.text('其他'), findsWidgets, reason: '展开后渲染出「其他」这个标题');
  });
}
