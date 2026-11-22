import type {
  AgyDesktopStatus,
  ArchivedSession,
  CcSwitchStatus,
  LiveState,
  SlashCommand,
  RemoteMachineView,
  CcUsage,
  CcUsageRange,
  AgentKeySummary,
  CreateProjectBody,
  DeviceView,
  DirListing,
  FolderListing,
  HarnessStatus,
  Overview,
  Project,
  ProjectSuggestion,
  SessionKind,
  Settings,
  TerminalTheme,
  UpdateProjectBody,
  UploadResult,
} from "@projdeck/shared";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** 未登录时通知 App 回到登录页。 */
export const authEvents = new EventTarget();

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin" };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  const res = await fetch(path, init);
  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (res.status === 401 && path !== "/api/auth/login") authEvents.dispatchEvent(new Event("logout"));
  if (!res.ok) throw new ApiError(res.status, data.error ?? `请求失败（${res.status}）`);
  return data as T;
}

const pane = (paneId: string) => `/api/sessions/${encodeURIComponent(paneId)}`;
const files = (projectId: string) => `/api/projects/${encodeURIComponent(projectId)}/files`;

export const api = {
  authStatus: () => request<{ authenticated: boolean; configured: boolean }>("GET", "/api/auth/status"),
  login: (password: string) => request("POST", "/api/auth/login", { password }),
  logout: () => request("POST", "/api/auth/logout"),

  harness: () => request<HarnessStatus>("GET", "/api/harness"),
  connectHarness: (connectionUrl: string) => request<HarnessStatus>("PUT", "/api/harness", { connectionUrl }),
  recheckAgyDesktop: () => request<AgyDesktopStatus>("POST", "/api/agy-desktop/recheck"),
  cancel: (paneId: string) => request("POST", `${pane(paneId)}/cancel`),
  /** 对话视图的实时状态：正在做什么、是否有需要选择的提示。 */
  live: (paneId: string, probe = false) => request<LiveState>("GET", `${pane(paneId)}/live${probe ? "?probe=1" : ""}`),
  /** 输入框里敲 / 时的命令列表。 */
  commands: (paneId: string) => request<{ commands: SlashCommand[] }>("GET", `${pane(paneId)}/commands`),
  /** 回答终端里的选择提示；fingerprint 来自 live() 返回的 prompt，提示变了服务端会拒绝（409）。 */
  choose: (paneId: string, picks: number[], fingerprint: string) => request("POST", `${pane(paneId)}/choose`, { picks, fingerprint }),
  /** 在原终端里重启 agent 并接上原对话（换了 CC Switch 供应商后用）。 */
  restartSession: (paneId: string, force = false) => request("POST", `${pane(paneId)}/restart`, { force }),
  overview: () => request<Overview>("GET", "/api/overview"),
  // 推送通知
  pushKey: () => request<{ publicKey: string }>("GET", "/api/push/key"),
  pushStatus: (endpoint: string) => request<{ subscribed: boolean }>("POST", "/api/push/status", { endpoint }),
  pushSubscribe: (sub: { endpoint: string; keys: { p256dh: string; auth: string }; label: string }) =>
    request("POST", "/api/push/subscribe", sub),
  pushUnsubscribe: (endpoint: string) => request("POST", "/api/push/unsubscribe", { endpoint }),
  pushTest: (endpoint: string) => request("POST", "/api/push/test", { endpoint }),
  startHerdr: () => request("POST", "/api/herdr/start"),
  terminalTheme: () => request<TerminalTheme>("GET", "/api/terminal-theme"),
  updateSettings: (patch: Partial<Settings>) => request<Settings>("PATCH", "/api/settings", patch),
  folders: (path: string) => request<FolderListing>("GET", `/api/folders?path=${encodeURIComponent(path)}`),
  suggestions: () => request<ProjectSuggestion[]>("GET", "/api/projects/suggestions"),
  createProject: (body: CreateProjectBody) => request<Project>("POST", "/api/projects", body),
  updateProject: (id: string, body: UpdateProjectBody) => request<Project>("PATCH", `/api/projects/${id}`, body),
  removeProject: (id: string) => request("DELETE", `/api/projects/${id}`),
  startSession: (projectId: string, kind: SessionKind) =>
    request<{ paneId: string }>("POST", `/api/projects/${projectId}/sessions`, { kind }),

  /** 不属于任何项目的新会话（在主目录里启动）。 */
  startUnassignedSession: (kind: SessionKind) => request<{ paneId: string }>("POST", "/api/sessions", { kind }),

  prompt: (paneId: string, text: string, files: string[]) => request("POST", `${pane(paneId)}/prompt`, { text, files }),
  /** 远程协助：输入客户编号，电脑上拉起远程桌面，并告诉这个对话里的 AI 去操作该客户机。 */
  remoteAssist: (paneId: string, target: string, opts: { launch?: boolean; viewer?: boolean; announce?: boolean } = {}) =>
    request<{ machine: { name: string; os: string; rustdeskId: string }; launched: boolean; viewer?: { url: string; password: string } }>(
      "POST",
      `${pane(paneId)}/remote-assist`,
      { target, ...opts },
    ),
  keys: (paneId: string, keys: string[]) => request("POST", `${pane(paneId)}/keys`, { keys }),
  setHidden: (paneId: string, hidden: boolean) => request("POST", `${pane(paneId)}/hidden`, { hidden }),
  /** 拖动排序：把会话所在的 herdr 工作区移到另一个会话之前（null = 移到最后）。 */
  devices: () => request<{ devices: DeviceView[] }>("GET", "/api/devices"),
  agentKeys: () => request<{ keys: AgentKeySummary[] }>("GET", "/api/agents"),
  createAgentKey: (name: string) => request<{ key: AgentKeySummary; token: string }>("POST", "/api/agents", { name }),
  deleteAgentKey: (id: string) => request<void>("DELETE", `/api/agents/${encodeURIComponent(id)}`),
  ccswitch: () => request<CcSwitchStatus>("GET", "/api/ccswitch"),
  ccswitchSwitch: (app: string, id: string) => request<CcSwitchStatus & { launched: boolean }>("POST", "/api/ccswitch/switch", { app, id }),
  ccswitchBridge: () => request<{ available: boolean; ui: { version: string; exact: boolean } | null }>("GET", "/api/ccswitch/bridge"),
  ccswitchEnableBridge: () => request<{ available: boolean }>("POST", "/api/ccswitch/bridge/enable"),
  /** 调用电脑上 CC Switch 的命令（经调试端口转发，等同于在它界面里操作）。 */
  ccInvoke: <T,>(cmd: string, args: Record<string, unknown> = {}) =>
    request<{ result: T }>("POST", "/api/ccswitch/invoke", { cmd, args }).then((r) => r.result),
  ccswitchUsage: (range: CcUsageRange, app: string) =>
    request<CcUsage>("GET", `/api/ccswitch/usage?range=${range}${app ? `&app=${encodeURIComponent(app)}` : ""}`),
  reorderProjects: (ids: string[]) => request("POST", "/api/projects/order", { ids }),
  androidApp: () => request<{ version: string; size: number; builtAt: string } | null>("GET", "/api/app"),
  notifyTest: () => request<void>("POST", "/api/notify/test").then(() => undefined),
  /** 在聊天室里新建一个 agent 实例，name 为空就保留 claude-2 这样的默认名。 */
  createChatAgent: (base: "claude" | "codex" | "agy" | "deepseek", name: string, project?: string) => request<void>("POST", "/api/chat/agents", { base, name, ...(project ? { project } : {}) }),
  /** 任务：写在项目 PROJECT.md 的「任务记录」里。 */
  addTask: (projectId: string, title: string, note?: string) => request<{ ok: true }>("POST", `/api/projects/${encodeURIComponent(projectId)}/tasks`, { title, note }),
  completeTask: (projectId: string, title: string, summary?: string) =>
    request<{ ok: true }>("POST", `/api/projects/${encodeURIComponent(projectId)}/tasks/complete`, { title, summary }),
  /** 建任务并交给一个新开的 agent 去做；返回新对话。 */
  startTask: (projectId: string, title: string, kind: SessionKind, note?: string) =>
    request<{ paneId: string }>("POST", `/api/projects/${encodeURIComponent(projectId)}/tasks/start`, { title, kind, note }),
  /** 旧项目补档案：新开一个 Claude 对话，读项目、补全 PROJECT.md。 */
  backfillProjectDocs: (id: string) => request<{ paneId: string }>("POST", `/api/projects/${encodeURIComponent(id)}/backfill-docs`),
  /** 项目文件夹里的 PROJECT.md。 */
  projectDoc: (id: string) => request<{ exists: boolean; content: string }>("GET", `/api/projects/${encodeURIComponent(id)}/doc`),
  /** 聊天室属于哪个项目（房间名 → 项目 id；没记录的是临时的）。 */
  chatRoomProjects: () => request<{ projects: Record<string, string>; purposes: Record<string, string> }>("GET", "/api/chat/rooms"),
  setChatRoomPurpose: (room: string, purpose: string) => request<{ ok: true }>("PUT", `/api/chat/rooms/${encodeURIComponent(room)}/purpose`, { purpose }),
  /** remote-ops 当前在线的客户机（不含密码），项目里绑定机器时选。 */
  remoteMachines: () => request<{ machines: RemoteMachineView[] }>("GET", "/api/remote/machines"),
  setChatRoomProject: (room: string, projectId: string | null) =>
    request<{ ok: true }>("PUT", `/api/chat/rooms/${encodeURIComponent(room)}/project`, { projectId }),
  chatRoomRenamed: (room: string, to: string) => request<{ ok: true }>("POST", `/api/chat/rooms/${encodeURIComponent(room)}/renamed`, { to }),
  chatRoomDeleted: (room: string) => request<{ ok: true }>("DELETE", `/api/chat/rooms/${encodeURIComponent(room)}`),
  /** 把已经存在的会话拉进聊天室：聊天室里 @ 这个名字，消息就转发给那个会话。 */
  attachChatSession: (pane: string, name: string) => request<void>("POST", "/api/chat/agents", { base: "session", name, pane }),
  rename: (paneId: string, label: string | null) => request("POST", `${pane(paneId)}/rename`, { label }),
  moveBefore: (paneId: string, beforePaneId: string | null) => request("POST", `${pane(paneId)}/move-before`, { beforePaneId }),
  moveToProject: (paneId: string, projectId: string) => request("POST", `${pane(paneId)}/project`, { projectId }),
  close: (paneId: string) => request("POST", `${pane(paneId)}/close`),
  archive: (paneId: string) => request<ArchivedSession>("POST", `${pane(paneId)}/archive`),
  codexCandidates: (paneId: string) =>
    request<{ threadId: string; modifiedAt: string }[]>("GET", `${pane(paneId)}/codex-candidates`),
  setCodexConversation: (paneId: string, threadId: string | null) =>
    request("POST", `${pane(paneId)}/codex-conversation`, { threadId }),

  restore: (id: string) => request<{ paneId: string }>("POST", `/api/archive/${id}/restore`),
  deleteArchive: (id: string) => request("DELETE", `/api/archive/${id}`),

  /** 会话的附件（终端里粘贴 / 拖入、对话输入框）：属于项目时存到项目的 .uploads/，未归属时存到共享目录。 */
  upload: (paneId: string, file: Blob, filename: string) => {
    const form = new FormData();
    form.append("file", file, filename);
    return request<UploadResult>("POST", `${pane(paneId)}/uploads`, form);
  },
  // ---- 文件管理器（路径为项目内相对路径） ----
  listDir: (projectId: string, path: string, hidden: boolean) =>
    request<DirListing>("GET", `${files(projectId)}?path=${encodeURIComponent(path)}&hidden=${hidden ? 1 : 0}`),
  /** 编辑器：完整内容与修改时间。 */
  readForEdit: (projectId: string, path: string) =>
    request<{ text: string; mtimeMs: number }>("GET", `${files(projectId)}/edit?path=${encodeURIComponent(path)}`),
  /** 保存；文件在 baseMtimeMs 之后被改过时返回 409（ApiError.status）。baseMtimeMs 为 null 表示确认覆盖。 */
  saveFile: (projectId: string, path: string, text: string, baseMtimeMs: number | null) =>
    request<{ mtimeMs: number }>("PUT", `${files(projectId)}/edit`, { path, text, baseMtimeMs }),
  readText: (projectId: string, path: string) =>
    request<{ text: string; truncated: boolean } | { binary: true }>("GET", `${files(projectId)}/text?path=${encodeURIComponent(path)}`),
  mkdir: (projectId: string, path: string, name: string) => request("POST", `${files(projectId)}/mkdir`, { path, name }),
  renameFile: (projectId: string, path: string, name: string) => request("POST", `${files(projectId)}/rename`, { path, name }),
  deleteFile: (projectId: string, path: string) => request("DELETE", `${files(projectId)}?path=${encodeURIComponent(path)}`),
  downloadUrl: (projectId: string, path: string) => `${files(projectId)}/download?path=${encodeURIComponent(path)}`,
  rawUrl: (projectId: string, path: string) => `${files(projectId)}/raw?path=${encodeURIComponent(path)}`,
  /** 上传到项目内的文件夹。用 XHR 而不是 fetch：fetch 拿不到上传进度。 */
  uploadToDir: (projectId: string, path: string, list: File[], onProgress: (ratio: number) => void) =>
    new Promise<{ name: string; size: number }[]>((resolve, reject) => {
      const form = new FormData();
      for (const f of list) form.append("file", f, f.name);
      const xhr = new XMLHttpRequest();
      xhr.open("POST", `${files(projectId)}/upload?path=${encodeURIComponent(path)}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
      xhr.onload = () => {
        const data = JSON.parse(xhr.responseText || "{}") as { error?: string };
        if (xhr.status === 401) authEvents.dispatchEvent(new Event("logout"));
        if (xhr.status >= 200 && xhr.status < 300) resolve(data as unknown as { name: string; size: number }[]);
        else reject(new ApiError(xhr.status, data.error ?? `上传失败（${xhr.status}）`));
      };
      xhr.onerror = () => reject(new ApiError(0, "网络错误，上传中断"));
      xhr.send(form);
    }),

  fileUrl: (projectId: string, path: string) =>
    `/api/file?project=${encodeURIComponent(projectId)}&path=${encodeURIComponent(path)}`,
};
