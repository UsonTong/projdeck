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

/// 任务记录「待办」里还没做的条数（`- [ ]` 开头的行）。
int countOpenTasks(String md) {
  final todo = extractSection(md, '### 待办') ?? '';
  return todo.split('\n').where((l) => RegExp(r'^\s*[-*]\s+\[ \]').hasMatch(l)).length;
}

/// 「远程协助 · 机器名」是远程对话，其余是普通对话（和网页端 sessionCategory.ts 一致）。
bool isRemoteSession(Session s) => RegExp(r'^远程协助(\s|·|$)').hasMatch(s.title.trim());
