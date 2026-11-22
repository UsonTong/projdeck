import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:projdeck/api/client.dart';
import 'package:projdeck/api/models.dart';
import 'package:projdeck/pages/session_page.dart';
import 'package:projdeck/state.dart';
import 'package:projdeck/theme.dart';
import 'package:projdeck/widgets/chat_extras.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// 假的接口层：不发网络请求，记录手机发出的每个请求，/live 的内容由测试随时改。
class FakeApi extends Api {
  FakeApi(super.conn);
  final requests = <String>[]; // "METHOD /path  body"
  Map<String, dynamic> liveJson = {'activity': null, 'prompt': null};

  @override
  Future<dynamic> get(String path) async {
    if (path.contains('terminal-theme')) return <String, dynamic>{};
    requests.add('GET $path');
    return path.contains('/live') ? liveJson : <String, dynamic>{};
  }

  @override
  Future<dynamic> post(String path, [Object? body]) async {
    requests.add('POST $path  $body');
    return <String, dynamic>{};
  }

  bool saw(String needle) => requests.any((r) => r.contains(needle));
}

const pane = 'w1:p1';
const encodedPane = 'w1%3Ap1';
final promptJson = {
  'title': '选哪个？',
  'detail': <String>[],
  'tabs': [],
  'multi': false,
  'fingerprint': 'fp9',
  'options': [
    {'index': 0, 'number': 1, 'label': '甲', 'kind': 'option'},
    {'index': 1, 'number': 2, 'label': '乙', 'kind': 'option'},
  ],
};

Session session(String status) => Session.fromJson({
  'paneId': pane,
  'kind': 'claude',
  'status': status,
  'title': 'Claude',
  'capabilities': {'terminal': true, 'chat': true, 'keys': true},
});

Future<FakeApi> mount(WidgetTester t, Session s, {Map<String, dynamic>? live}) async {
  SharedPreferences.setMockInitialValues({});
  final prefs = await SharedPreferences.getInstance();
  final conn = Connection(Uri.parse('http://127.0.0.1:1'), 'k');
  final api = FakeApi(conn);
  if (live != null) api.liveJson = live;
  final state = AppState(conn, prefs, api: api);
  addTearDown(state.dispose);
  await t.pumpWidget(
    AppScope(
      state: state,
      child: MaterialApp(
        theme: buildTheme(Palette.from(TerminalTheme.fallback)),
        home: Scaffold(body: ChatView(session: s, projectId: null, onTerminal: null)),
      ),
    ),
  );
  return api;
}

/// 让 1.5 秒一次的 /live 轮询触发一次。
Future<void> poll(WidgetTester t) async {
  await t.pump(const Duration(milliseconds: 1600));
  await t.pump();
}

void main() {
  testWidgets('工作中：出现「停止」，点一下向服务器发 POST /cancel', (t) async {
    final api = await mount(t, session('working'));
    expect(find.byKey(const Key('stop-button')), findsOneWidget);
    await t.tap(find.byKey(const Key('stop-button')));
    await t.pump();
    expect(api.saw('POST /api/sessions/$encodedPane/cancel'), true, reason: api.requests.join('\n'));
  });

  testWidgets('空闲时没有「停止」按钮', (t) async {
    await mount(t, session('idle'));
    expect(find.byKey(const Key('stop-button')), findsNothing);
  });

  testWidgets('工作中会轮询 /live，状态行显示出来', (t) async {
    final api = await mount(t, session('working'), live: {'activity': {'label': 'Clauding…', 'detail': '12s · ↓ 3 tokens'}, 'prompt': null});
    await poll(t);
    expect(api.saw('GET /api/sessions/$encodedPane/live'), true, reason: api.requests.join('\n'));
    expect(find.byKey(const Key('activity-line')), findsOneWidget);
    expect(find.textContaining('Clauding…'), findsOneWidget);
  });

  testWidgets('/live 里有选择提示：显示卡片；点一项向服务器发 POST /choose，带着指纹', (t) async {
    final api = await mount(t, session('blocked'), live: {'activity': null, 'prompt': promptJson});
    await poll(t);
    expect(find.byType(PromptCard), findsOneWidget);
    await t.tap(find.byKey(const Key('opt-1')));
    await t.pump();
    final req = api.requests.firstWhere((r) => r.contains('POST /api/sessions/$encodedPane/choose'), orElse: () => '');
    expect(req, isNotEmpty, reason: api.requests.join('\n'));
    expect(req, contains('picks: [1]'));
    expect(req, contains('fingerprint: fp9'));
  });

  testWidgets('空闲时不轮询 /live（省流量）', (t) async {
    final api = await mount(t, session('idle'));
    await poll(t);
    expect(api.saw('/live'), false, reason: api.requests.join('\n'));
  });

  testWidgets('发了斜杠命令后即使会话是空闲，也会读一段时间的 /live（带 probe=1），菜单显示成卡片', (t) async {
    final api = await mount(t, session('idle'), live: {'activity': null, 'prompt': promptJson});
    await t.enterText(find.byType(TextField), '/model');
    await t.pump();
    await t.testTextInput.receiveAction(TextInputAction.newline);
    // 发送按钮：向上箭头
    await t.tap(find.byIcon(Icons.arrow_upward_rounded));
    await t.pump();
    await poll(t);
    expect(api.saw('POST /api/sessions/$encodedPane/prompt'), true, reason: api.requests.join('\n'));
    expect(api.saw('/live?probe=1'), true, reason: api.requests.join('\n'));
    expect(find.byType(PromptCard), findsOneWidget);
  });
}
