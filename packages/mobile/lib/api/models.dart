// 与 packages/shared/src/index.ts 对应的数据结构（只取 App 用到的字段）。

enum SessionKind { claude, codex, pi, agy, agyDesktop, shell, harness }

enum SessionStatus { working, idle, blocked, done, unknown }

SessionKind _kind(String? s) => SessionKind.values.firstWhere((k) => k.name == s, orElse: () => SessionKind.shell);
SessionStatus _status(String? s) => SessionStatus.values.firstWhere((k) => k.name == s, orElse: () => SessionStatus.unknown);

class SessionCapabilities {
  final bool terminal;
  final bool chat;
  final bool keys;
  final bool readOnly;

  SessionCapabilities.fromJson(Map<String, dynamic> j)
    : terminal = j['terminal'] == true,
      chat = j['chat'] == true,
      keys = j['keys'] == true,
      readOnly = j['readOnly'] == true;
}

class Session {
  final String paneId;
  final String terminalId;
  final String workspaceId;
  final String backend;
  final SessionCapabilities? capabilities;
  final SessionKind kind;
  final SessionStatus status;
  final String title;
  final String cwd;
  final String? conversationId;
  final bool hidden;
  final int order;
  final int? activeAt;
  final bool renamed;

  /// 正在工作的 Claude 对话：用户最近交代的那句话（现在正在改什么）。
  final String? focus;
  final String? restoreError;

  Session.fromJson(Map<String, dynamic> j)
    : paneId = j['paneId'],
      terminalId = j['terminalId'] ?? '',
      workspaceId = j['workspaceId'] ?? '',
      backend = j['backend'] ?? (j['kind'] == 'harness' ? 'harness' : 'herdr'),
      capabilities = j['capabilities'] is Map<String, dynamic> ? SessionCapabilities.fromJson(j['capabilities']) : null,
      kind = _kind(j['kind']),
      status = _status(j['status']),
      title = j['title'] ?? '',
      cwd = j['cwd'] ?? '',
      conversationId = j['conversationId'],
      hidden = j['hidden'] == true,
      order = (j['order'] as num?)?.toInt() ?? 0,
      activeAt = (j['activeAt'] as num?)?.toInt(),
      focus = j['focus'] as String?,
      renamed = j['renamed'] == true,
      restoreError = j['restoreError'];

  bool get isHarness => backend == 'harness' || kind == SessionKind.harness || paneId.startsWith('harness:');
  bool get isAgyDesktop => backend == 'agy-desktop' || kind == SessionKind.agyDesktop || paneId.startsWith('agy-desktop:');
  bool get isExternal => isHarness || isAgyDesktop;
  bool get supportsTerminal => !isExternal && (capabilities?.terminal ?? true);
  bool get supportsChat => capabilities?.chat ?? (kind != SessionKind.shell);
  bool get supportsKeys => supportsTerminal && (capabilities?.keys ?? true);
  bool get readOnly => capabilities?.readOnly == true;
}

class Project {
  final String id;
  final String name;
  final String path;
  final bool archived;
  final SessionKind defaultAgent;
  final bool notify;
  final String? note;
  final int? order;
  final List<Session> sessions;

  /// 项目描述（新建项目时必填；旧项目没有）。
  final String? description;

  /// 绑定到项目的客户机器。
  final List<ProjectMachine> machines;

  Project.fromJson(Map<String, dynamic> j)
    : id = j['id'],
      name = j['name'] ?? '',
      path = j['path'] ?? '',
      archived = j['archived'] == true,
      defaultAgent = _kind(j['defaultAgent']),
      notify = j['notify'] != false,
      note = (j['note'] as String?)?.isNotEmpty == true ? j['note'] : null,
      order = (j['order'] as num?)?.toInt(),
      description = (j['description'] as String?)?.trim().isNotEmpty == true ? (j['description'] as String).trim() : null,
      machines = [for (final m in (j['machines'] as List? ?? [])) ProjectMachine.fromJson(m as Map<String, dynamic>)],
      sessions = [for (final s in (j['sessions'] as List? ?? [])) Session.fromJson(s)];
}

/// 绑定到项目的客户机器（只有名字和编号，没有密码）。
class ProjectMachine {
  final String id;
  final String name;
  final String? os;
  final String? rustdeskId;
  const ProjectMachine(this.id, this.name, {this.os, this.rustdeskId});
  ProjectMachine.fromJson(Map<String, dynamic> j) : id = '${j['id']}', name = '${j['name']}', os = j['os'] as String?, rustdeskId = j['rustdeskId'] as String?;
}

class ArchivedSession {
  final String id;
  final String? projectId;
  final SessionKind kind;
  final String title;
  final String cwd;
  final String archivedAt;

  ArchivedSession.fromJson(Map<String, dynamic> j)
    : id = j['id'],
      projectId = j['projectId'],
      kind = _kind(j['kind']),
      title = j['title'] ?? '',
      cwd = j['cwd'] ?? '',
      archivedAt = j['archivedAt'] ?? '';
}

class HarnessStatus {
  final bool configured;
  final bool online;
  final String? error;

  HarnessStatus.fromJson(Map<String, dynamic> j)
    : configured = j['configured'] == true,
      online = j['online'] == true,
      error = j['error'];
}

class PresentedResource {
  final String id;
  final String name;
  final String title;
  final String mime;
  final int at;
  final String url;
  final String path;

  PresentedResource.fromJson(Map<String, dynamic> j)
    : id = j['id'],
      name = j['name'] ?? '',
      title = j['title'] ?? '',
      mime = j['mime'] ?? '',
      at = (j['at'] as num?)?.toInt() ?? 0,
      url = j['url'] ?? '',
      path = j['path'] ?? '';
}

class AgyDesktopStatus {
  final bool installed;
  final bool acpReady;
  final String? error;

  AgyDesktopStatus.fromJson(Map<String, dynamic> j)
    : installed = j['installed'] == true,
      acpReady = j['acpReady'] == true,
      error = j['error'];
}

class Overview {
  final HarnessStatus? harness;
  final AgyDesktopStatus? agyDesktop;
  final bool herdrOnline;
  final String? herdrError;
  final List<Project> projects;
  final List<Session> unassigned;
  final List<ArchivedSession> archived;
  final String? timeZone;
  final bool autoTrust;

  Overview.fromJson(Map<String, dynamic> j)
    : harness = j['harness'] is Map<String, dynamic> ? HarnessStatus.fromJson(j['harness']) : null,
      agyDesktop = j['agyDesktop'] is Map<String, dynamic> ? AgyDesktopStatus.fromJson(j['agyDesktop']) : null,
      herdrOnline = j['herdr']?['online'] == true,
      herdrError = j['herdr']?['error'],
      projects = [for (final p in (j['projects'] as List? ?? [])) Project.fromJson(p)],
      unassigned = [for (final s in (j['unassigned'] as List? ?? [])) Session.fromJson(s)],
      archived = [for (final a in (j['archived'] as List? ?? [])) ArchivedSession.fromJson(a)],
      timeZone = j['settings']?['timeZone'],
      autoTrust = j['settings']?['autoTrust'] != false;

  /// 按 paneId 找会话和它所在的项目。
  (Session, Project?)? find(String paneId) {
    for (final p in projects) {
      for (final s in p.sessions) {
        if (s.paneId == paneId) return (s, p);
      }
    }
    for (final s in unassigned) {
      if (s.paneId == paneId) return (s, null);
    }
    return null;
  }
}

/// 本机 Ghostty 的配色，整个 App 的颜色由它推出来（与网页一致）。
class TerminalTheme {
  final String background;
  final String foreground;
  final String cursor;
  final String cursorText;
  final String selectionBackground;
  final String selectionForeground;
  final List<String> palette;

  TerminalTheme.fromJson(Map<String, dynamic> j)
    : background = j['background'] ?? '#0a0a0a',
      foreground = j['foreground'] ?? '#e5e5e5',
      cursor = j['cursor'] ?? '#e5e5e5',
      cursorText = j['cursorText'] ?? '#0a0a0a',
      selectionBackground = j['selectionBackground'] ?? '#404040',
      selectionForeground = j['selectionForeground'] ?? '#e5e5e5',
      palette = [for (final c in (j['palette'] as List? ?? [])) c as String];

  static TerminalTheme get fallback => TerminalTheme.fromJson({});
}

// ---- 对话记录（气泡） ----

sealed class TranscriptEntry {
  final String id;
  final String? time;
  TranscriptEntry(this.id, this.time);

  static TranscriptEntry fromJson(Map<String, dynamic> j) => switch (j['kind']) {
    'user' => UserEntry(j['id'], j['time'], j['text'] ?? '', [for (final i in (j['images'] as List? ?? [])) i as String]),
    'assistant' => AssistantEntry(j['id'], j['time'], j['text'] ?? ''),
    _ => ToolEntry(j['id'], j['time'], j['name'] ?? '', j['summary'] ?? '', ToolResult.maybe(j['result'])),
  };
}

/// 按 id 合并：已有的原地替换（工具结果稍后才到），新的追加。
List<TranscriptEntry> mergeEntries(List<TranscriptEntry> old, List<TranscriptEntry> incoming) {
  final out = [...old];
  final at = {for (var i = 0; i < out.length; i++) out[i].id: i};
  for (final e in incoming) {
    final i = at[e.id];
    if (i == null) {
      at[e.id] = out.length;
      out.add(e);
    } else {
      out[i] = e;
    }
  }
  return out;
}

/// 工具的输出（可选字段，旧服务端没有）。
class ToolResult {
  final String text;
  final bool isError;
  final List<String> images;
  const ToolResult(this.text, this.isError, this.images);

  static ToolResult? maybe(dynamic j) => j is Map
      ? ToolResult('${j['text'] ?? ''}', j['isError'] == true, [for (final i in (j['images'] as List? ?? [])) '$i'])
      : null;
}

class PromptOption {
  final int index;
  final int? number;
  final String label;
  final String? description;
  final bool checked;
  final String kind; // option | other | submit
  PromptOption.fromJson(Map<String, dynamic> j)
    : index = (j['index'] as num).toInt(),
      number = (j['number'] as num?)?.toInt(),
      label = '${j['label'] ?? ''}',
      description = j['description'] as String?,
      checked = j['checked'] == true,
      kind = '${j['kind'] ?? 'option'}';
}

/// 终端里弹出的选择提示（权限确认、选择题、审批）。
class ScreenPrompt {
  final String title;
  final List<String> detail;
  final List<({String label, bool done})> tabs;
  final List<PromptOption> options;
  final bool multi;
  final String fingerprint;
  ScreenPrompt.fromJson(Map<String, dynamic> j)
    : title = '${j['title'] ?? ''}',
      detail = [for (final l in (j['detail'] as List? ?? [])) '$l'],
      tabs = [for (final t in (j['tabs'] as List? ?? [])) (label: '${t['label']}', done: t['done'] == true)],
      options = [for (final o in (j['options'] as List? ?? [])) PromptOption.fromJson(o as Map<String, dynamic>)],
      multi = j['multi'] == true,
      fingerprint = '${j['fingerprint'] ?? ''}';
}

class LiveState {
  final String? activity; // 例如「Clauding… 12s · ↓ 300 tokens」
  final ScreenPrompt? prompt;

  /// 终端里开着一个信息面板（/cost、/status…）：screenText 是它的文字。
  final bool needsTerminal;
  final String? screenText;
  const LiveState(this.activity, this.prompt, [this.needsTerminal = false, this.screenText]);
  static const empty = LiveState(null, null);
  factory LiveState.fromJson(Map<String, dynamic> j) {
    final a = j['activity'];
    return LiveState(
      a is Map ? '${a['label']}  ${a['detail'] ?? ''}'.trim() : null,
      j['prompt'] is Map ? ScreenPrompt.fromJson(j['prompt'] as Map<String, dynamic>) : null,
      j['needsTerminal'] == true,
      j['screenText'] as String?,
    );
  }
}

/// 输入框里敲 `/` 时的命令列表项（name 不含开头的 `/`）。
class SlashCommand {
  final String name;
  final String description;
  final String source;
  const SlashCommand(this.name, this.description, this.source);
  SlashCommand.fromJson(Map<String, dynamic> j) : name = '${j['name']}', description = '${j['description'] ?? ''}', source = '${j['source'] ?? ''}';
}

class UserEntry extends TranscriptEntry {
  final String text;
  final List<String> images;
  UserEntry(super.id, super.time, this.text, this.images);
}

class AssistantEntry extends TranscriptEntry {
  final String text;
  AssistantEntry(super.id, super.time, this.text);
}

class ToolEntry extends TranscriptEntry {
  final String name;
  final String summary;
  final ToolResult? result;
  ToolEntry(super.id, super.time, this.name, this.summary, [this.result]);
}


/// 远程协助连上的客户机，以及网页客户端的入口（密码只在内存里，用来自动登录远程画面）。
class RemoteAssistInfo {
  final String name;
  final String os;
  final String rustdeskId;
  final String viewerUrl;
  final String password;
  const RemoteAssistInfo({required this.name, required this.os, required this.rustdeskId, required this.viewerUrl, required this.password});
}
