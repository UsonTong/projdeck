// projdeck 前后端共享的 API 契约。只放类型，运行时为空。

export type AgentKind = "claude" | "codex" | "pi" | "agy" | "agyDesktop" | "harness";
export type SessionKind = AgentKind | "shell";
export type SessionStatus = "working" | "idle" | "blocked" | "done" | "unknown";

/** 绑定到项目的客户机器（只存名字和编号，不存任何密码）。 */
export interface ProjectMachine {
  /** remote-ops 的机器 id。 */
  id: string;
  name: string;
  os?: string;
  /** RustDesk 编号。 */
  rustdeskId?: string;
}

/** remote-ops 当前在线的机器（不含密码）。 */
export interface RemoteMachineView extends ProjectMachine {
  online: boolean;
}

export interface Project {
  id: string;
  name: string;
  path: string;
  createdAt: string;
  archived: boolean;
  defaultAgent: AgentKind;
  agentArgs: Record<AgentKind, string[]>;
  /** 是否推送这个项目里会话的完成 / 需处理通知（未设置视为开启）。 */
  notify?: boolean;
  /** 备注：只在项目列表里醒目地显示，方便认出项目，不影响别的地方。 */
  note?: string;
  /** 项目描述：做什么、给谁用、现状。写进项目文件夹的 PROJECT.md；新建项目时必填，旧项目没有。 */
  description?: string;
  /** 做完一轮、PROJECT.md 的任务记录没更新时，提醒 agent 留痕（只提醒一次）。未设置视为开启。 */
  nudge?: boolean;
  /** 绑定到这个项目的客户机器：项目里的对话、聊天室都能直接连它。离线也保留（记着名字和编号）。 */
  machines?: ProjectMachine[];
  /** 「自定义」排序下的位置（拖动调整），越小越靠前。 */
  order?: number;
}

/** 统一会话：herdr pane 或独立服务的会话。paneId 保留兼容旧路由；Harness 为 harness:<sessionId>；桌面版 Agy 为 agy-desktop:<sessionId>。 */
export interface Session {
  /** 稳定路由标识；并非所有会话都对应 herdr pane。 */
  paneId: string;
  backend?: "herdr" | "harness" | "agy-desktop";
  capabilities?: { terminal: boolean; chat: boolean; keys: boolean; readOnly?: boolean };
  terminalId: string;
  workspaceId: string;
  kind: SessionKind;
  status: SessionStatus;
  title: string;
  cwd: string;
  /** Claude session id / Codex thread id；未知时为 null。 */
  conversationId: string | null;
  hidden: boolean;
  /** 在 herdr 侧栏里的位置（工作区顺序，同一工作区内按 pane 顺序），越小越靠前。 */
  order: number;
  /** 最后活动时间（对话记录最后修改的时间，毫秒）；临时终端或没有对话时为 null。 */
  activeAt: number | null;
  /** 正在工作的 Claude 对话：用户最近交代的那句话（现在正在改什么）；没有就不带。 */
  focus?: string;
  /** 用户起过名字（title 就是这个名字，不再跟随 Claude / Codex 自动生成的标题）。 */
  renamed?: boolean;
  /** herdr 重启后没能恢复（启动目录已不存在等），终端没有运行。 */
  restoreError?: string;
}

export interface ProjectView extends Project {
  sessions: Session[];
}

export interface ArchivedSession {
  id: string;
  /** 归档时所在的项目；未归属的会话为 null。 */
  projectId: string | null;
  kind: AgentKind;
  conversationId: string;
  title: string;
  cwd: string;
  archivedAt: string;
}

/** 全局偏好，保存在服务端，所有设备共享。 */
export interface Settings {
  /** IANA 时区名，如 Asia/Shanghai；null 表示跟随各设备自己的时区。 */
  timeZone: string | null;
  /** Claude / Codex 弹出「信任此文件夹」时自动同意（包括在 projdeck 之外启动、或重启后 herdr 恢复的会话）。 */
  autoTrust: boolean;
}

export interface HarnessStatus {
  configured: boolean;
  online: boolean;
  error?: string;
}

export interface AgyDesktopStatus {
  installed: boolean;
  acpReady: boolean;
  error?: string;
}

export interface Overview {
  herdr: { online: boolean; error?: string };
  /** Harness 是独立后端，herdr 离线不影响它。凭据不发到客户端。 */
  harness?: HarnessStatus;
  /** 本机 Antigravity 桌面版（~/.gemini/antigravity）。herdr 离线不影响它。 */
  agyDesktop?: AgyDesktopStatus;
  projects: ProjectView[];
  unassigned: Session[];
  archived: ArchivedSession[];
  /** 随总览推送，修改后所有设备实时生效。 */
  settings: Settings;
}

export interface ProjectSuggestion {
  path: string;
  name: string;
  sessionCount: number;
}

// ---- 会话记录（聊天气泡） ----

export type TranscriptEntry =
  | { kind: "user"; id: string; text: string; images: string[]; time?: string }
  | { kind: "assistant"; id: string; text: string; time?: string }
  | { kind: "tool"; id: string; name: string; summary: string; callId?: string; result?: ToolResult; time?: string };

/**
 * 工具的输出。结果在调用之后的记录里才出现，所以用同一个 id 再发一次带 result 的「tool」条目，
 * 收到的一方按 id 替换（旧版客户端按 id 去重，会忽略这次更新，不会出乱子）。
 */
export interface ToolResult {
  /** 文本输出（过长会被截断）。 */
  text: string;
  isError?: boolean;
  /** 工具产出的图片（例如截图），是 /api/sessions/:paneId/media/:id 这样的地址。 */
  images?: string[];
}

// ---- 对话视图的实时状态：正在做什么、需要你选择什么 ----

export interface PromptOption {
  /** 在 options 里的位置（从 0 开始）。 */
  index: number;
  /** 画面上的编号（1、2、…）；多选题的 Submit 行没有。 */
  number?: number;
  label: string;
  description?: string;
  /** 多选题里是否已勾选。 */
  checked?: boolean;
  /** option 普通选项；other 要自己输入文字的；submit 多选题的提交行。 */
  kind: "option" | "other" | "submit";
}

/** 从终端画面里解析出的、需要你选择的提示（权限确认、选择题、审批等）。 */
export interface ScreenPrompt {
  title: string;
  /** 补充内容，例如权限确认里要执行的命令。 */
  detail: string[];
  /** 多个问题时顶部的标签页。 */
  tabs: { label: string; done: boolean }[];
  options: PromptOption[];
  /** 终端光标所在选项的 index。 */
  cursor: number;
  multi: boolean;
  hint: string;
  /** 提示内容的指纹：选择时带回来，提示已经变化（比如进了下一题）就拒绝，免得选错。 */
  fingerprint: string;
}

/** 「正在做什么」的状态行，例如 Clauding… (11s · ↓ 396 tokens)。 */
export interface Activity {
  label: string;
  detail: string;
}

/** 输入框里敲 `/` 时的命令列表项（name 不含开头的 `/`）。 */
export interface SlashCommand {
  name: string;
  description: string;
  source: "内置" | "自定义" | "项目" | "技能" | "插件";
}

export interface LiveState {
  activity: Activity | null;
  prompt: ScreenPrompt | null;
  /** 终端里开着一个解析不了的菜单（如需要打字搜索的 /resume）：只能去终端里操作。仅在 probe 查询时才有。 */
  needsTerminal?: boolean;
  /** needsTerminal 时，终端里那个面板的文字（如 /cost 的用量表），对话页直接显示。 */
  screenText?: string;
}

export interface TranscriptPage {
  /** 会话记录不可用时为 null，前端回退到终端视图。 */
  conversationId: string | null;
  entries: TranscriptEntry[];
  /** 后端自己的增量游标（herdr 对话为字节偏移，Harness 为事件修订游标）。 */
  cursor: number;
  /** cursor 超出文件（被截断或换了文件）时为 true，前端应丢弃旧数据。 */
  reset: boolean;
}

// ---- 请求体 ----

/** 新建时 git 默认为 true：初始化 git 仓库（claude-hud 等工具的 git 信息依赖它）。 */
export type CreateProjectBody = { name: string; git?: boolean; description: string } | { path: string; name?: string; description: string };
export interface UpdateProjectBody {
  notify?: boolean;
  /** 空字符串清除备注。 */
  note?: string;
  /** 项目描述；会同步写进 PROJECT.md。 */
  description?: string;
  /** 做完没留痕时提醒 agent。 */
  nudge?: boolean;
  /** 绑定的客户机器（整体替换）；会同步写进 PROJECT.md 的「服务器与连接」。 */
  machines?: ProjectMachine[];
  name?: string;
  archived?: boolean;
  defaultAgent?: AgentKind;
}
export interface StartSessionBody {
  kind: SessionKind;
}
export interface PromptBody {
  text: string;
  /** 已上传文件（图片或任意文件）的本地绝对路径，追加在消息末尾。 */
  files?: string[];
}
export interface KeysBody {
  keys: string[];
}
export interface UploadResult {
  path: string;
  name: string;
  size: number;
  /** 图片会在消息里显示缩略图，agent 也会当作图片附件处理。 */
  image: boolean;
}

/** 导入项目时浏览文件夹。 */
export interface FolderListing {
  /** 绝对路径；display 为把主目录写成 ~ 的形式。 */
  path: string;
  display: string;
  /** 上一级（已在主目录时为 null）。 */
  parent: string | null;
  dirs: { name: string; path: string; git: boolean }[];
}

// ---- 文件管理器 ----

export interface FileEntry {
  name: string;
  type: "dir" | "file";
  size: number;
  modifiedAt: string;
  symlink: boolean;
}

export interface DirListing {
  /** 相对项目根目录的路径，根目录为空字符串。 */
  path: string;
  entries: FileEntry[];
}

// ---- 网页终端外观（读取本机 Ghostty 配置） ----

export interface TerminalTheme {
  /** 来源：本机 Ghostty 配置，或 Ghostty 不可用时的内置默认值。 */
  source: "ghostty" | "default";
  /** Ghostty 配置的字体族；为空时使用 Ghostty 内置的 JetBrains Mono。 */
  fontFamily: string[];
  /** Ghostty 的字号单位是 pt，这里已换算为 CSS px（96 DPI）。 */
  fontSizePx: number;
  background: string;
  foreground: string;
  cursor: string;
  cursorText: string;
  selectionBackground: string;
  selectionForeground: string;
  /** 16 色调色板，索引 0–15。 */
  palette: string[];
  paddingX: number;
  paddingY: number;
}

// ---- WebSocket ----

export type ClientMessage =
  | { op: "watch"; paneId: string }
  | { op: "unwatch"; paneId: string }
  /** 输入框里的草稿：各端实时同步（谁在输入就以谁的为准） */
  | { op: "draft"; paneId: string; text: string };

export type ServerMessage =
  | { type: "overview"; overview: Overview }
  | { type: "transcript"; paneId: string; page: TranscriptPage }
  /** 本机 Ghostty 配色变了（例如 dankcolors 随壁纸重新生成），前端重新获取主题。 */
  | { type: "theme" }
  /** 某个会话的输入框草稿（另一台设备上改的，或者刚打开时同步过来的） */
  | { type: "draft"; paneId: string; text: string; at: number }
  /** Agent 主动展示的资源（图片） */
  | { type: "present"; resource: PresentedResource };

/** Agent 展示给 projdeck 的资源。 */
export interface PresentedResource {
  id: string;
  name: string;
  title: string;
  mime: string;
  at: number;
  /** 图片地址（同源，需要 projdeck 登录 Cookie） */
  url: string;
  /** 电脑上的绝对路径 */
  path: string;
}

/** CC Switch 里一个应用（Claude Code、Codex……）的供应商。不含任何配置和密钥。 */
export interface CcSwitchApp {
  /** CC Switch 的 app_type，例如 claude、codex。 */
  app: string;
  label: string;
  providers: { id: string; name: string; website: string | null; category: string | null; current: boolean }[];
}

/** CC Switch（AI 编程工具的供应商管理器）的状态。 */
export interface CcSwitchStatus {
  installed: boolean;
  /** 桌面上的 CC Switch 正在运行（切换经由它的托盘菜单完成）。 */
  running: boolean;
  apps: CcSwitchApp[];
}

export type CcUsageRange = "today" | "7d" | "30d" | "all";

/** 按模型或供应商汇总的一行用量。 */
export interface CcUsageRow {
  name: string;
  app: string;
  requests: number;
  cost: number;
  tokens: number;
  successRate: number;
  /** 输出速度（token/秒）；没有可用数据时为 null。 */
  speed: number | null;
  /** 速度是由会话日志估算的（含首字等待），不是经代理精确计时的。 */
  speedEstimated: boolean;
  /** 首字时间中位数（毫秒）。 */
  firstTokenMs: number | null;
  firstTokenEstimated: boolean;
}

/** CC Switch 的用量统计（只读，与它的「用量」页同口径）。 */
export interface CcUsage {
  range: CcUsageRange;
  /** 只看某个应用；null 表示全部。 */
  app: string | null;
  /** 有记录的应用（筛选用）。 */
  apps: { app: string; label: string }[];
  summary: { cost: number; requests: number; tokens: number; cacheHitRate: number; todayCost: number };
  /** 趋势：今天按小时，其他按天。 */
  series: { label: string; requests: number; cost: number; tokens: number }[];
  models: CcUsageRow[];
  providers: CcUsageRow[];
  /** 最近的请求（最多 100 条）。 */
  logs: {
    at: number;
    app: string;
    provider: string;
    model: string;
    input: number;
    output: number;
    cacheRead: number;
    cacheCreation: number;
    cost: number;
    status: number;
    latencyMs: number;
  }[];
}

/** 连进 projdeck 的设备（目前是通过远程 adb 中继连上来的安卓手机）。 */
export interface DeviceView {
  id: string;
  kind: "android";
  /** 品牌 + 型号 */
  name: string;
  model: string;
  brand: string;
  /** 例如 "Android 11" */
  os: string;
  online: boolean;
  /** 本次连上的时间（毫秒时间戳），不在线时为 null */
  since: number | null;
  /** 最后一次有消息的时间；在线时就是现在 */
  lastSeen: number;
  battery: number | null;
  charging: boolean | null;
  network: "wifi" | "mobile" | "none" | null;
  vpn: boolean | null;
  /** 手机上 adb 的 TCP 模式（5555）是否在监听 */
  tcpMode: boolean | null;
  appVersion: string | null;
  /** 电脑上连接这台手机的 adb 命令；不在线时为 null */
  adb: { command: string; connections: number } | null;
}

/** 被控端密钥（只能连 /ws/adb，访问不了服务器的其他接口）。 */
export interface AgentKeySummary {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}
