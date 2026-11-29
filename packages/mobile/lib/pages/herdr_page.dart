import 'package:flutter/material.dart';

import '../state.dart';
import '../widgets/terminal_web.dart';

/// 完整的 herdr 终端：里面跑的就是电脑上那个 herdr 界面（spaces、agents 列表、标签页、会话），
/// 连到同一个 herdr 会话。和会话页的终端是同一个网页 ghostty-web 引擎，只是连的是整个 herdr 而不是单个会话。
class HerdrPage extends StatelessWidget {
  const HerdrPage({super.key});

  static void open(BuildContext context) =>
      Navigator.of(context).push(MaterialPageRoute(builder: (_) => const HerdrPage()));

  /// 约定的 paneId：安卓端据此加载纯 herdr 终端页（#/th），而不是某个会话的终端页（`#/t/` 加 paneId）。
  static const paneId = 'herdr';

  @override
  Widget build(BuildContext context) {
    final app = AppScope.of(context);
    return Scaffold(
      resizeToAvoidBottomInset: true,
      appBar: AppBar(title: const Text('herdr 终端')),
      body: SafeArea(child: TerminalWeb(connection: app.conn, paneId: paneId)),
    );
  }
}
