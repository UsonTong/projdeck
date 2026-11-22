import 'api/models.dart';

/// 从 PROJECT.md 里取出某一节（从标题行到下一个同级或更高级标题之前）。找不到返回 null。
String? extractSection(String md, String heading) {
  final lines = md.split('\n');
  final level = RegExp(r'^(#+)\s').firstMatch(heading)?.group(1)?.length ?? 2;
  final start = lines.indexWhere((l) => l.trim() == heading.trim());
  if (start < 0) return null;
  var end = lines.length;
  for (var i = start + 1; i < lines.length; i++) {
    final m = RegExp(r'^(#+)\s').firstMatch(lines[i]);
    if (m != null && m.group(1)!.length <= level) {
      end = i;
      break;
    }
  }
  return lines.sublist(start, end).join('\n').trim();
}

/// 去掉托管块的标记注释，显示时用。
String stripMarkers(String md) => md.replaceAll(RegExp(r'<!--\s*/?projdeck:[\w-]+\s*-->\n?'), '');

/// 任务记录里还没做完的条数：「待办」里 `- [ ]` 开头的行，加上「进行中」里的条目。
int countOpenTasks(String md) {
  final todo = extractSection(md, '### 待办') ?? '';
  final n = todo.split('\n').where((l) => RegExp(r'^\s*[-*]\s+\[ \]').hasMatch(l)).length;
  return n + parseTasks(md).doing.length;
}

/// 「远程协助 · 机器名」是远程对话，其余是普通对话（和网页端 sessionCategory.ts 一致）。
bool isRemoteSession(Session s) => RegExp(r'^远程协助(\s|·|$)').hasMatch(s.title.trim());

// ---- 把 PROJECT.md 里的任务、服务器整理成可以画成卡片、进度条的结构 ----

class TaskItem {
  final String text;
  final bool done;
  final String? date;

  /// 进行中条目末尾「（谁在做，日期 开始）」里的谁和日期。
  final String? who;
  final String? since;
  const TaskItem(this.text, {this.done = false, this.date, this.who, this.since, this.doing = false});
  final bool doing;
}

typedef Tasks = ({List<TaskItem> todo, List<TaskItem> doing, List<TaskItem> done});

final _doneEntry = RegExp(r'^(\d{4}-\d{2}-\d{2}(?:[～~-]\d{1,2}(?:-\d{1,2})?)?)\s*[：:]\s*(.*)$');

/// 去掉行内的 ** 和 ` 标记，卡片里显示纯文字。
String plain(String s) => s.replaceAll('**', '').replaceAll('`', '').trim();

/// 任务记录里的待办（`- [ ]`，勾了的算完成）和已完成条目。「说明：」这种备注行不算。
Tasks parseTasks(String md) {
  final todo = <TaskItem>[];
  final doing = <TaskItem>[];
  final done = <TaskItem>[];
  for (final line in (extractSection(md, '### 待办') ?? '').split('\n')) {
    final m = RegExp(r'^\s*[-*]\s+\[( |x|X)\]\s+(.*\S)\s*$').firstMatch(line);
    if (m == null) continue;
    final checked = m.group(1) != ' ';
    (checked ? done : todo).add(TaskItem(m.group(2)!, done: checked));
  }
  for (final line in (extractSection(md, '### 进行中') ?? '').split('\n')) {
    final m = RegExp(r'^\s*[-*]\s+(?:\[[ ~xX]\]\s+)?(.*\S)\s*$').firstMatch(line);
    if (m == null) continue;
    final body = m.group(1)!;
    if (RegExp(r'^说明[：:]').hasMatch(body) || body.startsWith('（暂无）')) continue;
    final w = RegExp(r'^(.*?)（([^（）]*?)[，,]\s*(\d{4}-\d{2}-\d{2})\s*开始）$').firstMatch(body);
    doing.add(w != null ? TaskItem(w.group(1)!, doing: true, who: w.group(2), since: w.group(3)) : TaskItem(body, doing: true));
  }
  for (final line in (extractSection(md, '### 已完成') ?? '').split('\n')) {
    final m = RegExp(r'^\s*[-*]\s+(.*\S)\s*$').firstMatch(line);
    if (m == null) continue;
    final body = m.group(1)!;
    if (RegExp(r'^说明[：:]').hasMatch(body) || body.startsWith('（暂无）')) continue;
    final d = _doneEntry.firstMatch(body);
    done.add(TaskItem(d != null ? d.group(2)! : body, done: true, date: d?.group(1)));
  }
  return (todo: todo, doing: doing, done: done);
}

/// 完成进度：已完成 / 全部；没有任务时返回 null。
({int done, int total, int percent})? taskProgress(Tasks t) {
  final total = t.todo.length + t.doing.length + t.done.length;
  if (total == 0) return null;
  return (done: t.done.length, total: total, percent: (t.done.length / total * 100).round());
}

enum ServerIconKind { repo, dev, deploy, server, test, other }

class ServerItem {
  final String label;
  final String text;
  final ServerIconKind icon;
  const ServerItem(this.label, this.text, this.icon);
}

/// 「其他服务器（手写）」下面的每一条：标题（冒号前）、内容、配什么图标。
List<ServerItem> parseServerItems(String md) {
  final section = extractSection(md, '### 其他服务器（手写，projdeck 不会改）') ?? '';
  final items = <ServerItem>[];
  for (final line in section.split('\n')) {
    final m = RegExp(r'^\s*[-*]\s+(.*\S)\s*$').firstMatch(line);
    if (m == null) continue;
    final body = m.group(1)!;
    final cut = RegExp(r'[：:]').firstMatch(body);
    final label = plain(cut != null ? body.substring(0, cut.start) : body.substring(0, body.length.clamp(0, 12)));
    final text = plain(cut != null ? body.substring(cut.end) : body);
    final icon = RegExp(r'仓库|git|代码', caseSensitive: false).hasMatch(label)
        ? ServerIconKind.repo
        : RegExp(r'本机|开发|dev', caseSensitive: false).hasMatch(label)
        ? ServerIconKind.dev
        : RegExp(r'部署|发布|上线').hasMatch(label)
        ? ServerIconKind.deploy
        : RegExp(r'测试|演练').hasMatch(label)
        ? ServerIconKind.test
        : RegExp(r'服务器|主机|ssh', caseSensitive: false).hasMatch(label)
        ? ServerIconKind.server
        : ServerIconKind.other;
    items.add(ServerItem(label, text, icon));
  }
  return items;
}
