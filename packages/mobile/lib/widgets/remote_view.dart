import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

/// 远程画面的当前状态（从网页客户端里读出来）。
class RemoteViewStatus {
  /// 已经连上并收到画面
  final bool online;

  /// 连接失败的原因（网页客户端显示的错误文字）；没有错误为 null
  final String? error;

  /// 网页客户端当前是否处于「只看」
  final bool viewOnly;
  const RemoteViewStatus({required this.online, this.error, required this.viewOnly});
}

/// 控制远程画面：重新连接、读状态、切换只看。
class RemoteViewController {
  MethodChannel? _ch;

  Future<void> reload() async => _ch?.invokeMethod<void>('reload');

  Future<String?> _eval(String js) async {
    final ch = _ch;
    if (ch == null) return null;
    try {
      return await ch.invokeMethod<String>('eval', {'js': js});
    } on PlatformException {
      return null;
    }
  }

  /// 读页面状态；视图还没建好或页面还没加载出来时返回 null。
  Future<RemoteViewStatus?> status() async {
    final raw = await _eval(_statusJs);
    if (raw == null || raw == 'null') return null;
    try {
      // evaluateJavascript 返回的是 JSON 编码后的字符串，字符串结果会再包一层引号
      Object? v = jsonDecode(raw);
      if (v is String) v = jsonDecode(v);
      if (v is! Map) return null;
      return RemoteViewStatus(online: v['online'] == true, error: v['error'] as String?, viewOnly: v['viewOnly'] == true);
    } catch (_) {
      return null;
    }
  }

  /// 把网页客户端的「只看」设成想要的状态（它是个开关按钮，状态不对才点一下）。
  Future<void> setViewOnly(bool want) => _eval('''
    (function (want) {
      var b = document.querySelector('#rd-btn-viewonly');
      if (b && (b.getAttribute('aria-pressed') === 'true') !== want) b.click();
    })($want);
  ''');

  static const _statusJs = '''
    (function () {
      // 连接状态读 #rd-root 的 data-state（streaming=已连接，error=失败），不依赖界面文字，改语言也不受影响
      var root = document.querySelector('#rd-root');
      var st = root ? (root.getAttribute('data-state') || '') : '';
      var c = document.querySelector('#rd-root canvas');
      var b = document.querySelector('#rd-btn-viewonly');
      // 失败原因显示在连接卡片里（可见文字的末尾）
      var t = (document.body && document.body.innerText || '').replace(/\\s+/g, ' ').trim();
      return JSON.stringify({
        online: st === 'streaming' && !!c && c.width > 300,
        error: st === 'error' ? (t.slice(-100) || 'error') : null,
        viewOnly: !!b && b.getAttribute('aria-pressed') === 'true'
      });
    })();
  ''';
}

/// 远程画面：安卓 WebView 加载 remote-ops 服务器上的网页客户端，自动填密码并连接。
class RemoteView extends StatelessWidget {
  const RemoteView({super.key, required this.url, required this.password, required this.controller});

  final String url;
  final String password;
  final RemoteViewController controller;

  @override
  Widget build(BuildContext context) {
    if (defaultTargetPlatform != TargetPlatform.android || kIsWeb) {
      return const Center(child: Text('远程画面需要 Android 系统 WebView'));
    }
    return AndroidView(
      viewType: 'projdeck/remoteview',
      creationParams: {'url': url, 'password': password},
      creationParamsCodec: const StandardMessageCodec(),
      layoutDirection: TextDirection.ltr,
      onPlatformViewCreated: (id) => controller._ch = MethodChannel('projdeck/remoteview/$id'),
      // 画面区域里的触摸全部交给网页客户端（点击、拖动、缩放），不被外层滚动抢走
      gestureRecognizers: {Factory<OneSequenceGestureRecognizer>(() => EagerGestureRecognizer())},
    );
  }
}
