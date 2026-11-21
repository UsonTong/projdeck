import 'api/models.dart';

/// 输入框里正在敲的命令（只有开头的 `/xxx`，还没敲空格和参数）；不是在敲命令返回 null。
String? slashQuery(String text) {
  final m = RegExp(r'^/([\w:.-]*)$').firstMatch(text);
  return m?.group(1);
}

/// 发出去的消息是不是斜杠命令（以 / 开头，后面不是路径）。
bool isSlashCommand(String text) => RegExp(r'^/[A-Za-z][\w:.-]*(\s|$)').hasMatch(text.trim());

/// 过滤：名字前缀匹配优先，其次名字包含，最后说明里包含。
List<SlashCommand> filterCommands(List<SlashCommand> list, String query) {
  final q = query.toLowerCase();
  if (q.isEmpty) return list;
  int rank(SlashCommand c) {
    final n = c.name.toLowerCase();
    if (n.startsWith(q)) return 0;
    if (n.contains(q)) return 1;
    return c.description.toLowerCase().contains(q) ? 2 : 3;
  }

  final ranked = [for (final c in list) (rank(c), c)].where((e) => e.$1 < 3).toList()
    ..sort((a, b) => a.$1 != b.$1 ? a.$1.compareTo(b.$1) : a.$2.name.compareTo(b.$2.name));
  return [for (final e in ranked) e.$2];
}
