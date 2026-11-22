import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type {
  LiveState,
  FolderListing,
  AgentKind,
  ArchivedSession,
  Overview,
  Project,
  ProjectSuggestion,
  ProjectView,
  Session,
  SessionKind,
  SessionStatus,
  Settings,
  TranscriptPage,
} from "@projdeck/shared";
import type { Config } from "./config.ts";
import { HerdrError, type HerdrClient } from "./herdr/client.ts";
import type { HerdrAgent, HerdrPane } from "./herdr/types.ts";
import { attribute, isWithin } from "./projects/attribution.ts";
import { defaultArgs, type ProjectStore } from "./projects/store.ts";
import { findClaudeTranscript, parseClaudeRecords, type ClaudeParseContext } from "./transcript/claude.ts";
import { MediaStore, collapseById } from "./media.ts";
import { listSlashCommands, type SlashCommand } from "./commands.ts";
import { herdrAgentName } from "./herdr/agentName.ts";
import { cachedFocus, hasFocus } from "./focus.ts";
import { BACKFILL_PROMPT, DESCRIPTION_PLACEHOLDER, PROJECT_FILE, addTask, completeTask, ensureProjectDocs, filledDescription, hasOpenTask, introPrompt, renderRoomsBlock, renderServersBlock, startTask, taskPrompt } from "./projects/projectDoc.ts";
import { dialogText, fingerprintOf, looksLikeMenu, parseActivity, parsePrompt, planChoice } from "./screens/prompt.ts";
import { listCodexRollouts, matchCodexRollouts, parseCodexRecords, type CodexRollout } from "./transcript/codex.ts";
import { findPiSession, parsePiRecords, piSessionId } from "./transcript/pi.ts";
import { findAgyTranscript, parseAgyRecords } from "./transcript/agy.ts";
import { readJsonl } from "./transcript/jsonl.ts";
import { acceptTrustPrompt } from "./trust.ts";
import { tmpdir } from "node:os";
import { SHARED_UPLOAD_ROOT } from "./uploads.ts";
import { HarnessClient } from "./harness/client.ts";
import { harnessKey, isHarnessKey, type HarnessBackend, type HarnessSession } from "./harness/backend.ts";
import { AgyDesktopBackend, agyDesktopKey, isAgyDesktopKey } from "./agyDesktop/backend.ts";
import { REMOTE_ASSIST_KINDS } from "./remoteAssist.ts";

export function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

/** 前端快捷键条允许发送的按键。 */
const ALLOWED_KEYS = new Set([
  "esc", "enter", "up", "down", "left", "right", "tab", "shift+tab", "backspace", "space",
  "ctrl+c", "ctrl+d", "ctrl+l", "ctrl+r", "1", "2", "3", "4", "5", "6", "7", "8", "9", "y", "n",
]);

/** 在原 pane 里重启后用这些参数接上原对话（与恢复归档相同）。 */
function resumeArgs(kind: AgentKind, conversationId: string): string[] {
  return kind === "claude"
    ? ["--resume", conversationId]
    : kind === "pi"
      ? ["--session", conversationId]
      : kind === "agy"
        ? ["--conversation", conversationId]
        : ["resume", conversationId];
}

/** 能「重启并接着聊」的会话：跑在 herdr 终端里、能按对话 id 恢复的 agent。 */
const RESTARTABLE = new Set<SessionKind>(["claude", "codex", "pi", "agy"]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 终端标题前缀的状态符号（✳ ◐ ⠹ 等），显示时去掉。 */
function cleanTitle(title: string | undefined): string {
  return (title ?? "").replace(/^[^\p{L}\p{N}~/.]+/u, "").trim();
}

function expandHome(p: string): string {
  return p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

interface Snapshot {
  at: number;
  /** 开始计算的时间：并发的刷新可能晚到，用它分辨新旧。 */
  startedAt: number;
  overview: Overview;
  sessions: Map<string, { session: Session; projectId: string | null; rollout?: CodexRollout }>;
}

/** 会话最后活动的时间：对话记录文件最后修改的时间（每条新消息都会写入）。 */
/** 正在工作的对话：用户最近交代的那句话，概览的「正在改」用（Claude、Codex、Pi、Agy 命令行；其他类型用对话标题）。 */
function focusOf(kind: SessionKind, status: SessionStatus, conversationId: string | null, cwd: string, rollout?: CodexRollout): string | null {
  if (!hasFocus(kind) || status !== "working" || !conversationId) return null;
  const file =
    kind === "claude"
      ? findClaudeTranscript(cwd, conversationId)
      : kind === "codex"
        ? (rollout?.file ?? null)
        : kind === "pi"
          ? (findPiSession(cwd, conversationId)?.file ?? null)
          : findAgyTranscript(conversationId, "antigravity-cli");
  if (!file) return null;
  try {
    return cachedFocus(file, statSync(file).size, kind);
  } catch {
    return null;
  }
}

function lastActivity(kind: SessionKind, conversationId: string | null, cwd: string, rollout?: CodexRollout): number | null {
  if (kind === "codex") return rollout?.mtimeMs ?? null;
  if (kind === "pi") return conversationId ? (findPiSession(cwd, conversationId)?.mtimeMs ?? null) : null;
  if (kind === "agy") {
    const file = conversationId ? findAgyTranscript(conversationId, "antigravity-cli") : null;
    try {
      return file ? statSync(file).mtimeMs : null;
    } catch {
      return null;
    }
  }
  if (kind !== "claude" || !conversationId) return null;
  const file = findClaudeTranscript(cwd, conversationId);
  try {
    return file ? statSync(file).mtimeMs : null;
  } catch {
    return null;
  }
}


export class ProjdeckService {
  private readonly config: Config;
  private readonly herdr: HerdrClient;
  private readonly store: ProjectStore;
  private snapshot: Snapshot | undefined;
  private codexCache: { at: number; rollouts: CodexRollout[] } | undefined;
  readonly harness: HarnessBackend;
  readonly agyDesktop: AgyDesktopBackend;
  /** 断线时保留最后的列表，避免临时网络故障让正在看的会话消失。 */
  private harnessSessions: HarnessSession[] = [];
  /** 刚发过提问的 Harness 会话：dsh 的 running 字段要几秒才更新，先乐观显示为「工作中」。 */
  private readonly recentPrompts = new Map<string, number>();
  /** 正在网页上查看的会话：terminalId → 查看者数量（终端视图、对话视图各算一个）。 */
  private readonly viewers = new Map<string, number>();
  /** 当前处于 done 状态的 terminal。 */
  private readonly doneTerminals = new Set<string>();
  /** 看过一个「已完成」的会话后调用，用于推送新的总览。 */
  onSeen?: () => void;
  private readonly refreshListeners = new Set<(snapshot: Snapshot) => void>();

  constructor(
    config: Config,
    herdr: HerdrClient,
    store: ProjectStore,
    harness: HarnessBackend = new HarnessClient(),
    agyDesktop: AgyDesktopBackend = new AgyDesktopBackend(),
  ) {
    this.config = config;
    this.herdr = herdr;
    this.store = store;
    this.harness = harness;
    this.agyDesktop = agyDesktop;
  }

  async configureHarness(connectionUrl: string): Promise<void> {
    await this.harness.configure(connectionUrl);
    this.harnessSessions = [];
    this.snapshot = undefined;
  }

  /** 添加的是独立服务的真实会话，不创建 herdr pane。 */
  private async addHarness(overview: Overview, sessions: Snapshot["sessions"]): Promise<void> {
    if (!this.harness.status().configured) {
      overview.harness = this.harness.status();
      return;
    }
    try {
      // 按最近活动排序；刚新建的空会话活动时间就是创建时间，自然排在最前面，和其他 agent 新建后的表现一致。
      this.harnessSessions = (await this.harness.list()).sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0));
      // 已经开始对话或已不存在的，不再算「刚新建」
      const fresh = this.store.state.harnessFresh;
      const stale = Object.keys(fresh).filter((key) => !this.harnessSessions.some((h) => h.id === fresh[key] && h.blank));
      for (const key of stale) delete fresh[key];
      if (stale.length) this.store.saveState();
    } catch {
      // 适配器的 status 给出脱敏的离线原因；另一后端仍可继续使用。
    }
    overview.harness = this.harness.status();
    const archived = new Set(this.store.archive.filter((a) => a.kind === "harness").map((a) => a.conversationId));
    const fresh = new Set(Object.values(this.store.state.harnessFresh));
    for (const [index, h] of this.harnessSessions.entries()) {
      if (archived.has(h.id) || this.store.state.harnessDismissed.includes(h.id)) continue;
      // 原版也只显示当前的空会话：其他从未开始的会话（原版启动时自动建的、以前新建后没用的）不占列表
      if (h.blank && !fresh.has(h.id)) continue;
      const id = harnessKey(h.id);
      const sticky = overview.projects.find((p) => p.id === this.store.state.sticky[id]);
      const project = sticky ?? overview.projects.filter((p) => isWithin(h.cwd, p.path)).sort((a, b) => b.path.length - a.path.length)[0];
      // 提问后 dsh 的 running 还没更新，先乐观显示「工作中」，等它报告真实状态再修正
      const prompted = this.recentPrompts.get(h.id);
      const optimisticWorking = prompted !== undefined && Date.now() - prompted < 30_000
        && (h.status === "done" || h.status === "idle");
      const session: Session = {
        paneId: id,
        // 兼容原有身份/已读存储；不是终端地址，terminalIdOf 会拒绝对此做终端操作。
        terminalId: id,
        workspaceId: "",
        backend: "harness",
        capabilities: { terminal: false, chat: true, keys: false },
        kind: "harness",
        status: overview.harness.online ? this.seenStatus(id, optimisticWorking ? "working" : h.status) : "unknown",
        title: h.title || (h.blank ? "新对话" : "DeepSeek 对话"),
        cwd: h.cwd,
        conversationId: h.id,
        hidden: this.store.isHidden(id, id),
        order: 1_000_000 + index,
        activeAt: h.activeAt,
      };
      sessions.set(id, { session, projectId: project?.id ?? null });
      if (project) project.sessions.push(session);
      else overview.unassigned.push(session);
    }
  }

  /** 读取本机 Antigravity 桌面版会话，不经过 herdr。 */
  private addAgyDesktop(overview: Overview, sessions: Snapshot["sessions"]): void {
    overview.agyDesktop = this.agyDesktop.status();
    if (!overview.agyDesktop.installed) return;
    const list = this.agyDesktop.list().sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0));
    const archived = new Set(this.store.archive.filter((a) => a.kind === "agyDesktop").map((a) => a.conversationId));
    for (const [index, a] of list.entries()) {
      if (archived.has(a.id) || this.store.state.agyDesktopDismissed?.includes(a.id)) continue;
      const id = agyDesktopKey(a.id);
      const sticky = overview.projects.find((p) => p.id === this.store.state.sticky[id]);
      const project = sticky ?? (a.cwd ? overview.projects.filter((p) => isWithin(a.cwd, p.path)).sort((x, y) => y.path.length - x.path.length)[0] : undefined);
      const customTitle = this.store.state.agyDesktopTitles?.[a.id];
      const session: Session = {
        paneId: id,
        terminalId: id,
        workspaceId: "",
        backend: "agy-desktop",
        capabilities: {
          terminal: false,
          chat: true,
          keys: false,
          ...(!overview.agyDesktop.acpReady ? { readOnly: true } : {}),
        },
        kind: "agyDesktop",
        status: this.seenStatus(id, a.status),
        title: customTitle || a.title || (a.blank ? "新对话" : "Agy 桌面"),
        cwd: a.cwd,
        conversationId: a.id,
        hidden: this.store.isHidden(id, id),
        order: 2_000_000 + index,
        activeAt: a.activeAt,
        ...(customTitle ? { renamed: true } : {}),
      };
      sessions.set(id, { session, projectId: project?.id ?? null });
      if (project) project.sessions.push(session);
      else overview.unassigned.push(session);
    }
  }

  // ---- 总览 ----

  private async codexRollouts(): Promise<CodexRollout[]> {
    if (!this.codexCache || Date.now() - this.codexCache.at > 5_000) {
      this.codexCache = { at: Date.now(), rollouts: await listCodexRollouts() };
    }
    return this.codexCache.rollouts;
  }

  async overview(): Promise<Overview> {
    return (await this.refresh()).overview;
  }

  /** 每算出一份新的总览都通知（通知模块据此发现「完成了」，不用自己再频繁刷新）。返回取消订阅的函数。 */
  onRefresh(listener: (snapshot: Snapshot) => void): () => void {
    this.refreshListeners.add(listener);
    return () => this.refreshListeners.delete(listener);
  }

  /** 从 herdr 现场推导总览。projdeck 不缓存任何运行时状态，每次都重新计算。 */
  async refresh(): Promise<Snapshot> {
    const snapshot = await this.compute(Date.now());
    for (const listener of this.refreshListeners) {
      try {
        listener(snapshot);
      } catch {
        // 监听者自己的错误不影响总览
      }
    }
    return snapshot;
  }

  private async compute(startedAt: number): Promise<Snapshot> {
    const projects = this.store.projects;
    const views: ProjectView[] = projects.map((p) => ({ ...p, sessions: [] }));
    const viewById = new Map(views.map((v) => [v.id, v]));
    const sessions: Snapshot["sessions"] = new Map();
    const overview: Overview = {
      herdr: { online: true },
      projects: views,
      unassigned: [],
      archived: this.store.archive,
      settings: this.store.settings,
    };

    let panes: HerdrPane[];
    let agents: HerdrAgent[];
    let workspaces: { workspace_id: string; number: number }[];
    try {
      [panes, agents, workspaces] = await Promise.all([this.herdr.listPanes(), this.herdr.listAgents(), this.herdr.listWorkspaces()]);
    } catch (err) {
      overview.herdr = { online: false, error: (err as Error).message };
      await this.addHarness(overview, sessions);
      this.addAgyDesktop(overview, sessions);
      this.snapshot = { at: Date.now(), startedAt, overview, sessions };
      return this.snapshot;
    }

    const agentByPane = new Map(agents.map((a) => [a.pane_id, a]));
    const { assignments, newSticky } = attribute(
      panes.map((p) => ({ terminalId: p.terminal_id, workspaceId: p.workspace_id, cwd: p.cwd })),
      projects,
      this.store.state.sticky,
    );
    this.store.updateSticky(newSticky);
    this.store.pruneTerminals(new Set(panes.map((p) => p.terminal_id)));

    const codexPanes = agents.filter((a) => a.agent === "codex");
    const codexMatches = codexPanes.length
      ? matchCodexRollouts(
          codexPanes.filter((a) => !this.store.state.codexOverrides[a.terminal_id]).map((a) => ({ terminalId: a.terminal_id, cwd: a.cwd })),
          await this.codexRollouts(),
        )
      : new Map<string, CodexRollout>();

    const workspaceNumber = new Map(workspaces.map((w) => [w.workspace_id, w.number]));
    for (const pane of panes) {
      const agent = agentByPane.get(pane.pane_id);
      const kind: SessionKind =
        agent?.agent === "claude" || agent?.agent === "codex" || agent?.agent === "pi" || agent?.agent === "agy" ? agent.agent : "shell";
      let conversationId: string | null = null;
      let rollout: CodexRollout | undefined;
      if (kind === "claude" || kind === "agy") conversationId = agent?.agent_session?.value ?? null;
      // pi：herdr 报的是会话文件的路径（文件在第一条消息之后才出现），取出其中的会话 id
      if (kind === "pi") conversationId = piSessionId(agent?.agent_session?.value);
      if (kind === "codex") {
        const override = this.store.state.codexOverrides[pane.terminal_id];
        rollout = override ? (await this.codexRollouts()).find((r) => r.threadId === override) : codexMatches.get(pane.terminal_id);
        conversationId = override ?? rollout?.threadId ?? null;
      }
      const status: SessionStatus = kind === "shell" ? "unknown" : this.seenStatus(pane.terminal_id, agent?.agent_status ?? pane.agent_status);
      const focus = focusOf(kind, status, conversationId, pane.cwd, rollout);
      const session: Session = {
        paneId: pane.pane_id,
        terminalId: pane.terminal_id,
        workspaceId: pane.workspace_id,
        kind,
        status,
        title: pane.label || cleanTitle(agent?.terminal_title_stripped ?? pane.terminal_title_stripped) || basename(pane.cwd),
        cwd: pane.cwd,
        conversationId,
        hidden: this.store.isHidden(pane.terminal_id, conversationId),
        order: (workspaceNumber.get(pane.workspace_id) ?? 999) * 1000 + panes.indexOf(pane),
        activeAt: lastActivity(kind, conversationId, pane.cwd, rollout),
        ...(pane.label ? { renamed: true } : {}),
        ...(focus ? { focus } : {}),
        ...(pane.restore_error ? { restoreError: pane.restore_error } : {}),
      };
      const projectId = assignments.get(pane.terminal_id) ?? null;
      sessions.set(pane.pane_id, { session, projectId, rollout });
      const view = projectId ? viewById.get(projectId) : undefined;
      if (view) view.sessions.push(session);
      else overview.unassigned.push(session);
    }

    await this.addHarness(overview, sessions);
    this.addAgyDesktop(overview, sessions);
    this.snapshot = { at: Date.now(), startedAt, overview, sessions };
    return this.snapshot;
  }

  /**
   * herdr 的 done 表示「完成了但还没看过」，只有在 herdr 里聚焦 pane 才算看过；
   * 聚焦会切换电脑上的 pane，不能代用。所以 projdeck 自己记：网页上看过的完成显示为空闲。
   * 新开的 agent 启动时也会短暂工作一下，不这样处理就会一打开就显示「已完成」。
   */
  private seenStatus(terminalId: string, status: Session["status"]): Session["status"] {
    if (status !== "done") {
      this.doneTerminals.delete(terminalId);
      this.store.markDoneSeen(terminalId, false);
      return status;
    }
    this.doneTerminals.add(terminalId);
    if (this.viewers.has(terminalId)) this.store.markDoneSeen(terminalId, true);
    return this.store.state.seenDone.includes(terminalId) ? "idle" : "done";
  }

  /** 是否有网页正在看这个会话（终端或对话视图）。 */
  isViewed(terminalId: string): boolean {
    return this.viewers.has(terminalId);
  }

  /** 会话最后一条回复（通知里显示），过长时截断。 */
  async lastReply(paneId: string): Promise<string | null> {
    const page = await this.transcript(paneId, -1);
    const last = page.entries.findLast((e) => e.kind === "assistant");
    if (!last || last.kind !== "assistant") return null;
    const text = last.text.replace(/\s+/g, " ").trim();
    return text.length > 140 ? `${text.slice(0, 140)}…` : text;
  }

  /** 网页开始查看一个会话（终端或对话视图）。返回结束查看的函数。 */
  async beginView(paneId: string): Promise<() => void> {
    const terminalId = (await this.lookup(paneId)).session.terminalId;
    const seen = () => {
      if (this.doneTerminals.has(terminalId) && this.store.markDoneSeen(terminalId, true)) this.onSeen?.();
    };
    this.viewers.set(terminalId, (this.viewers.get(terminalId) ?? 0) + 1);
    seen();
    return () => {
      const n = (this.viewers.get(terminalId) ?? 1) - 1;
      if (n > 0) this.viewers.set(terminalId, n);
      else this.viewers.delete(terminalId);
      seen();
    };
  }

  private async lookup(paneId: string) {
    const snap = this.snapshot && Date.now() - this.snapshot.at < 2_000 ? this.snapshot : await this.refresh();
    const entry = snap.sessions.get(paneId) ?? (await this.refresh()).sessions.get(paneId);
    if (!entry) throw httpError(404, `会话不存在：${paneId}`);
    return entry;
  }

  // ---- 设置 ----

  updateSettings(patch: Partial<Settings>): Settings {
    if (patch.timeZone !== undefined) {
      if (patch.timeZone !== null) {
        try {
          new Intl.DateTimeFormat("en-US", { timeZone: patch.timeZone });
        } catch {
          throw httpError(400, `无效的时区：${patch.timeZone}`);
        }
      }
      this.store.settings.timeZone = patch.timeZone;
    }
    if (patch.autoTrust !== undefined) this.store.settings.autoTrust = patch.autoTrust === true;
    this.store.saveSettings();
    this.snapshot = undefined;
    return this.store.settings;
  }

  // ---- 项目 ----

  /** Agent 可以展示的资源所在目录：项目、上传目录、临时目录。 */
  presentRoots(): string[] {
    return [...this.store.projects.map((p) => p.path), SHARED_UPLOAD_ROOT, tmpdir()];
  }

  /** 文件管理器使用的项目根目录。 */
  projectPath(id: string): string {
    return this.store.getProject(id).path;
  }

  /** 项目描述：新建 / 导入时必填，几句话说明做什么、给谁用、现状。 */
  private cleanDescription(raw: unknown): string {
    const d = String(raw ?? "").trim();
    if (d.length < 2) throw httpError(400, "请填写项目描述：几句话说明这个项目做什么、给谁用、现在做到哪了");
    return d.slice(0, 2000);
  }

  /** 在项目文件夹里准备 PROJECT.md 和给 agent 的规矩（CLAUDE.md、AGENTS.md）。写失败不影响项目本身。 */
  private writeProjectDocs(project: Project): void {
    try {
      ensureProjectDocs(project.path, { name: project.note || project.name, description: project.description ?? "" });
    } catch (err) {
      console.warn(`写 ${project.path} 的 PROJECT.md 失败：${(err as Error).message}`);
    }
  }

  readProjectDoc(id: string): { exists: boolean; content: string } {
    const project = this.store.getProject(id);
    const file = join(project.path, PROJECT_FILE);
    try {
      const content = readFileSync(file, "utf8");
      // 旧项目没有描述（或只是随手存了个项目名），agent 在 PROJECT.md 里补好简介之后，把它也记成项目的描述（项目卡片、手机上都要用）
      const current = project.description?.trim() ?? "";
      const trivial = !current || current === project.name || current === project.id || current.length <= 8;
      if (trivial) {
        const filled = filledDescription(content);
        if (filled && filled !== current) {
          project.description = filled.slice(0, 2000);
          this.store.saveProjects();
        }
      }
      return { exists: true, content };
    } catch {
      return { exists: false, content: "" };
    }
  }

  /**
   * 旧项目补档案：先在项目文件夹里生成 PROJECT.md 骨架和给 agent 的约定，再新开一个 Claude 对话，
   * 让它读项目、把简介、服务器、已完成和待办补进去。返回新对话的 id。
   */
  async backfillProjectDocs(id: string): Promise<{ paneId: string }> {
    const project = this.store.getProject(id);
    ensureProjectDocs(project.path, { name: project.note || project.name, description: project.description ?? DESCRIPTION_PLACEHOLDER });
    const { paneId } = await this.startSession(id, "claude");
    // 新开的 agent 要先启动好，不然发给它的消息会被吞掉
    for (let i = 0; i < 40; i++) {
      const { session } = await this.lookup(paneId);
      if (session.status === "idle" || session.status === "done") break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    await new Promise((r) => setTimeout(r, 1500));
    await this.rename(paneId, "补全 PROJECT.md").catch(() => undefined);
    await this.prompt(paneId, BACKFILL_PROMPT);
    return { paneId };
  }

  /** 还没有描述的、没归档的项目。 */
  projectsWithoutDescription(): Project[] {
    return this.store.projects.filter((p) => !p.archived && !p.description);
  }

  createProject(name: string, git = true, description?: string): Project {
    const desc = this.cleanDescription(description);
    if (!/^[\w.\-\p{L}\p{N} ]+$/u.test(name) || name.startsWith(".")) throw httpError(400, "项目名只能包含字母、数字、中文、空格和 - _ .");
    const path = join(expandHome(this.config.projectsRoot), name);
    try {
      statSync(path);
      throw httpError(409, `文件夹已存在：${path}，请使用导入`);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
    }
    mkdirSync(path, { recursive: true });
    if (git) {
      // 失败（比如没装 git）不影响建项目
      try {
        execFileSync("git", ["init", "-q"], { cwd: path, timeout: 10_000, stdio: "ignore" });
      } catch {
        // 忽略
      }
    }
    const project = this.store.addProject(name, path);
    project.description = desc;
    this.store.saveProjects();
    this.writeProjectDocs(project);
    return project;
  }

  importProject(rawPath: string, name?: string, description?: string): Project {
    const desc = this.cleanDescription(description);
    const expanded = expandHome(rawPath.trim());
    if (!isAbsolute(expanded)) throw httpError(400, "请输入绝对路径或 ~/ 开头的路径");
    let path: string;
    try {
      path = realpathSync(resolve(expanded));
      if (!statSync(path).isDirectory()) throw new Error();
    } catch {
      throw httpError(400, `文件夹不存在：${expanded}`);
    }
    if (path === homedir() || path === "/") throw httpError(400, "不能把整个主目录登记为项目");
    const project = this.store.addProject(name?.trim() || basename(path), path);
    project.description = desc;
    this.store.saveProjects();
    this.writeProjectDocs(project);
    return project;
  }

  /**
   * 把绑定的机器、聊天室这些 projdeck 托管的内容同步进项目的 PROJECT.md。
   * 项目还没有描述、或还没有 PROJECT.md（旧项目没确认过）时不写，避免没经同意就往你的文件夹里写文件。
   */
  syncProjectBlocks(project: Project, rooms?: { name: string; purpose?: string }[]): void {
    if (!project.description || !existsSync(join(project.path, PROJECT_FILE))) return;
    try {
      ensureProjectDocs(project.path, {
        name: project.note || project.name,
        description: project.description,
        servers: renderServersBlock(project.machines ?? []),
        ...(rooms ? { rooms: renderRoomsBlock(rooms) } : {}),
      });
    } catch (err) {
      console.warn(`同步 ${project.path} 的 PROJECT.md 失败：${(err as Error).message}`);
    }
  }

  updateProject(id: string, patch: { name?: string; archived?: boolean; defaultAgent?: AgentKind; notify?: boolean; note?: string; description?: string; machines?: unknown; nudge?: boolean }): Project {
    const p = this.store.getProject(id);
    if (patch.machines !== undefined) {
      if (!Array.isArray(patch.machines)) throw httpError(400, "machines 必须是数组");
      const seen = new Set<string>();
      p.machines = patch.machines
        .map((m) => m as { id?: unknown; name?: unknown; os?: unknown; rustdeskId?: unknown })
        .filter((m) => typeof m.id === "string" && m.id && typeof m.name === "string" && m.name && !seen.has(m.id) && seen.add(m.id))
        .slice(0, 50)
        .map((m) => ({
          id: String(m.id),
          name: String(m.name).slice(0, 80),
          ...(typeof m.os === "string" ? { os: m.os.slice(0, 40) } : {}),
          ...(typeof m.rustdeskId === "string" ? { rustdeskId: m.rustdeskId.slice(0, 40) } : {}),
        }));
      if (p.machines.length === 0) delete p.machines;
      this.store.saveProjects();
      this.syncProjectBlocks(p);
    }
    if (patch.description !== undefined) {
      p.description = this.cleanDescription(patch.description);
      this.store.saveProjects();
      this.writeProjectDocs(p);
    }
    if (patch.note !== undefined) {
      const note = String(patch.note).trim().slice(0, 100);
      if (note) p.note = note;
      else delete p.note;
    }
    if (patch.notify !== undefined) p.notify = patch.notify === true;
    if (patch.nudge !== undefined) p.nudge = patch.nudge === true;
    if (patch.name !== undefined) p.name = patch.name.trim() || p.name;
    if (patch.archived !== undefined) p.archived = patch.archived;
    if (patch.defaultAgent !== undefined) p.defaultAgent = patch.defaultAgent;
    this.store.saveProjects();
    return p;
  }

  /** 「自定义」排序：按给出的顺序排列这些项目（拖动排序）。 */
  reorderProjects(ids: string[]): void {
    ids.forEach((id, i) => (this.store.getProject(id).order = i));
    this.store.saveProjects();
  }

  removeProject(id: string): void {
    this.store.removeProject(id);
  }

  /**
   * 导入项目时浏览文件夹：列出子文件夹（不含隐藏的），标出 git 仓库。只允许主目录之内。
   * 路径不存在时退到最近一级存在的上级目录，方便边输入边浏览。
   */
  async listFolders(rawPath: string): Promise<FolderListing> {
    const home = homedir();
    let dir = resolve(expandHome(rawPath.trim() || "~"));
    while (dir !== home && !existsSync(dir)) dir = dirname(dir);
    try {
      dir = realpathSync(dir);
    } catch {
      dir = home;
    }
    if (!isWithin(dir, home) || !statSync(dir).isDirectory()) dir = home;
    const dirs: FolderListing["dirs"] = [];
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      const isDir = entry.isDirectory() || (entry.isSymbolicLink() && (await stat(path).then((s) => s.isDirectory(), () => false)));
      if (isDir) dirs.push({ name: entry.name, path, git: existsSync(join(path, ".git")) });
    }
    dirs.sort((a, b) => a.name.localeCompare(b.name));
    const display = (p: string) => (p === home ? "~" : p.startsWith(home + "/") ? `~/${p.slice(home.length + 1)}` : p);
    return { path: dir, display: display(dir), parent: dir === home ? null : dirname(dir), dirs: dirs.slice(0, 500) };
  }

  /** 从 herdr 现有会话的目录推测可导入的项目。 */
  async suggestions(): Promise<ProjectSuggestion[]> {
    const snap = await this.refresh();
    const counts = new Map<string, number>();
    for (const s of snap.overview.unassigned) {
      if (s.kind === "shell" || s.cwd === homedir() || s.cwd === "/") continue;
      counts.set(s.cwd, (counts.get(s.cwd) ?? 0) + 1);
    }
    return [...counts]
      .map(([path, sessionCount]) => ({ path, name: basename(path), sessionCount }))
      .sort((a, b) => b.sessionCount - a.sessionCount);
  }

  // ---- 会话 ----

  /** 在项目所在的 herdr workspace 中新开一个 tab；没有则新建 workspace。返回新 pane。 */
  /** 新开一个 pane：项目已有 herdr workspace 时开在其中的新标签页，否则新建 workspace。cwd 默认为项目目录。 */
  private async openPane(project: Project | null, cwd = project?.path ?? homedir()): Promise<string> {
    if (project) {
      const snap = await this.refresh();
      const workspaceId = snap.overview.projects
        .find((p) => p.id === project.id)
        ?.sessions.find((s) => s.backend !== "harness" && s.backend !== "agy-desktop")?.workspaceId;
      if (workspaceId) return (await this.herdr.createTab(workspaceId, cwd)).paneId;
    }
    return (await this.herdr.createWorkspace(cwd, project?.name ?? basename(cwd))).paneId;
  }

  private async launchAgent(paneId: string, project: Project | null, kind: AgentKind, extraArgs: string[]): Promise<void> {
    const name = herdrAgentName(project?.id ?? "session", kind, Date.now());
    await this.herdr.startAgent(paneId, kind, name, [...extraArgs, ...(project?.agentArgs[kind] ?? defaultArgs[kind])]);
    // 项目目录是用户主动新建或导入的，自动通过「信任此文件夹」确认；后台进行，不阻塞请求
    // （其他目录由设置里的「自动信任文件夹」处理）
    if (project && kind !== "pi") void acceptTrustPrompt(this.herdr, paneId).catch(() => {});
  }

  /**
   * pane 在桌面客户端里的终端尺寸。布局区域比终端多出右侧一列滚动条（herdr 默认 ui.pane_scrollbars）。
   * 网页 attach 时用这个尺寸，pane 就不会被改成网页的尺寸，电脑上的显示不受影响。
   */
  async desktopSize(paneId: string): Promise<{ cols: number; rows: number } | null> {
    if (isHarnessKey(paneId) || isAgyDesktopKey(paneId)) return null;
    const rect = await this.herdr.paneRect(paneId);
    return rect && rect.width > 20 && rect.height > 5 ? { cols: rect.width - 1, rows: rect.height } : null;
  }

  /** 会话上传文件的根目录：所属项目的目录；未归属时为 null。 */
  async uploadRootOf(paneId: string): Promise<string | null> {
    const { projectId } = await this.lookup(paneId);
    return projectId ? (this.store.projects.find((p) => p.id === projectId)?.path ?? null) : null;
  }

  /** 网页终端 attach 的目标。 */
  async terminalIdOf(paneId: string): Promise<string> {
    const { session } = await this.lookup(paneId);
    if (session.backend === "harness") throw httpError(400, "DeepSeek Harness 会话没有 herdr 终端，请使用对话视图");
    if (session.backend === "agy-desktop") throw httpError(400, "Antigravity 桌面版会话没有 herdr 终端，请使用对话视图");
    return session.terminalId;
  }

  private async startAgyDesktop(project: Project | null): Promise<{ paneId: string }> {
    const id = await this.agyDesktop.create(project?.path ?? null);
    const paneId = agyDesktopKey(id);
    if (project) this.store.setSticky(paneId, project.id);
    this.snapshot = undefined;
    return { paneId };
  }

  private async startHarness(project: Project | null): Promise<{ paneId: string }> {
    const key = project?.id ?? "";
    // 上次新建的还没开始对话：直接打开它（原版新建会话时也复用空会话）
    const previous = this.store.state.harnessFresh[key];
    if (previous && !this.store.archive.some((a) => a.kind === "harness" && a.conversationId === previous)
      && !this.store.state.harnessDismissed.includes(previous)
      && (await this.harness.list().catch(() => [])).some((h) => h.id === previous && h.blank)) {
      return { paneId: harnessKey(previous) };
    }
    const id = project ? await this.harness.create(project.path)
      : ((await this.harness.createDefault?.()) ?? (await this.harness.create(null)));
    this.store.state.harnessFresh[key] = id;
    this.store.saveState();
    const paneId = harnessKey(id);
    if (project) this.store.setSticky(paneId, project.id);
    this.snapshot = undefined;
    return { paneId };
  }

  async startSession(projectId: string, kind: SessionKind): Promise<{ paneId: string }> {
    const project = this.store.getProject(projectId);
    if (kind === "harness") {
      const r = await this.startHarness(project);
      // DeepSeek 不会自动读 CLAUDE.md / AGENTS.md：项目有 PROJECT.md 时，开场就把项目约定告诉它
      if (existsSync(join(project.path, PROJECT_FILE))) void this.prompt(r.paneId, introPrompt(project.note || project.name, project.path)).catch(() => undefined);
      return r;
    }
    if (kind === "agyDesktop") return this.startAgyDesktop(project);
    const paneId = await this.openPane(project);
    if (kind !== "shell") await this.launchAgent(paneId, project, kind, []);
    this.snapshot = undefined;
    return { paneId };
  }

  /** 不属于任何项目的会话：在用户主目录里新开（未归属页的按钮）。 */
  async startUnassignedSession(kind: SessionKind): Promise<{ paneId: string }> {
    if (kind === "harness") return this.startHarness(null);
    if (kind === "agyDesktop") return this.startAgyDesktop(null);
    const paneId = await this.openPane(null, homedir());
    if (kind !== "shell") await this.launchAgent(paneId, null, kind, []);
    this.snapshot = undefined;
    return { paneId };
  }

  async output(paneId: string, lines?: number): Promise<string> {
    await this.terminalIdOf(paneId);
    return this.herdr.readPane(paneId, lines);
  }

  /** 终端当前可见画面（ANSI），多个网页视图共享一个 attach 时给新视图补屏。 */
  async terminalSnapshot(paneId: string): Promise<string> {
    return this.herdr.readVisibleAnsi(paneId);
  }

  async prompt(paneId: string, text: string, files: string[] = []): Promise<void> {
    const { session } = await this.lookup(paneId);
    for (const f of files) if (!isAbsolute(f)) throw httpError(400, `文件路径无效：${f}`);
    const full = [text.trim(), files.join(" ")].filter(Boolean).join("\n\n");
    if (!full) throw httpError(400, "消息为空");
    if (session.kind === "harness") {
      if (files.length) throw httpError(400, "Harness 附件上传尚未接入，请先发送文本消息");
      await this.harness.prompt(session.conversationId!, text);
      this.recentPrompts.set(session.conversationId!, Date.now());
      this.snapshot = undefined;
      return;
    }
    if (session.kind === "agyDesktop") {
      await this.agyDesktop.prompt(session.conversationId!, text, files);
      this.snapshot = undefined;
      return;
    }
    if (session.kind === "shell") await this.herdr.sendInput(paneId, full, ["enter"]);
    else {
      try {
        await this.herdr.prompt(paneId, full);
      } catch (err) {
        // 刚启动的 agent，herdr 在它真正干过活之前一直标着「启动中」，agent.prompt 会拒绝（Pi 上能碰到）；
        // 这时退回到往终端里输入文字再按回车，效果一样
        if (err instanceof HerdrError && /not an active named agent/.test(err.message)) await this.herdr.sendInput(paneId, full, ["enter"]);
        else throw err;
      }
    }
  }

  /** 远程协助只允许配了 remote-ops 工具的 AI 对话（见 REMOTE_ASSIST_KINDS）。 */
  async assertRemoteAssistSession(paneId: string): Promise<void> {
    const { session } = await this.lookup(paneId);
    if (!REMOTE_ASSIST_KINDS.includes(session.kind)) throw httpError(400, "远程协助目前只支持 Claude Code、Codex、DeepSeek 和 Antigravity 的对话");
  }

  /** 留痕提醒要看的：项目描述、开关、PROJECT.md 最后修改时间。 */
  nudgeState(projectId: string): { description?: string; nudge?: boolean; docMtimeMs: number | null } | null {
    let project: Project;
    try {
      project = this.store.getProject(projectId);
    } catch {
      return null;
    }
    let docMtimeMs: number | null = null;
    try {
      docMtimeMs = statSync(join(project.path, PROJECT_FILE)).mtimeMs;
    } catch {
      // 没有 PROJECT.md
    }
    return { ...(project.description ? { description: project.description } : {}), ...(project.nudge !== undefined ? { nudge: project.nudge } : {}), docMtimeMs };
  }

  /** 在项目的 PROJECT.md 里加一条待办。文件还不存在就先按描述生成（没有描述不能生成）。 */
  addProjectTask(id: string, title: string, note?: string): void {
    const project = this.store.getProject(id);
    const t = String(title ?? "").trim();
    if (t.length < 2) throw httpError(400, "请写任务标题（至少 2 个字）");
    if (!project.description) throw httpError(409, "这个项目还没有描述。先在项目页补描述（或让 Claude 补全），再建任务");
    const file = join(project.path, PROJECT_FILE);
    if (!existsSync(file)) ensureProjectDocs(project.path, { name: project.note || project.name, description: project.description });
    const doc = readFileSync(file, "utf8");
    const next = addTask(doc, t.slice(0, 200), note ? String(note).slice(0, 500) : undefined);
    if (next === null) throw httpError(409, "PROJECT.md 里没有「### 待办」这一节，没法加任务");
    writeFileSync(file, next);
  }

  /** 把待办里的一条标成完成。 */
  completeProjectTask(id: string, title: string, summary?: string): void {
    const project = this.store.getProject(id);
    const file = join(project.path, PROJECT_FILE);
    if (!existsSync(file)) throw httpError(404, "项目文件夹里还没有 PROJECT.md");
    const next = completeTask(readFileSync(file, "utf8"), String(title ?? ""), summary ? String(summary).slice(0, 300) : undefined);
    if (next === null) throw httpError(404, "进行中和待办里都没有找到这条任务");
    writeFileSync(file, next);
  }

  /** 建一个任务并交给一个新开的 agent 去做（先写进待办，再开对话发任务）。返回新对话的 id。 */
  async startProjectTask(id: string, title: string, kind: SessionKind, note?: string): Promise<{ paneId: string }> {
    if (!["claude", "codex", "harness", "agy"].includes(kind)) throw httpError(400, "这个类型的对话不能接任务");
    const file = join(this.store.getProject(id).path, PROJECT_FILE);
    const exists = existsSync(file) && hasOpenTask(readFileSync(file, "utf8"), String(title ?? "").trim());
    if (!exists) this.addProjectTask(id, title, note); // 已经在待办里的（从列表里点「交给」）不重复加
    const { paneId } = await this.startSession(id, kind);
    // 交给 agent 的这一刻起就是「进行中」
    const cur = readFileSync(file, "utf8");
    const doing = startTask(cur, String(title).trim().slice(0, 200));
    if (doing !== null && doing !== cur) writeFileSync(file, doing);
    for (let i = 0; i < 40; i++) {
      const { session } = await this.lookup(paneId);
      if (session.status === "idle" || session.status === "done") break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    await new Promise((r) => setTimeout(r, 1500));
    await this.rename(paneId, `任务：${String(title).trim().slice(0, 30)}`).catch(() => undefined);
    await this.prompt(paneId, taskPrompt(String(title), note));
    return { paneId };
  }

  getProjectForDoc(projectId: string): Project {
    return this.store.getProject(projectId);
  }

  /** 项目不存在时抛出 404。 */
  assertProjectExists(projectId: string): void {
    this.store.getProject(projectId);
  }

  /** 能拉进聊天室的已有会话：经 projdeck 转发消息，所以只要是能收消息、能读回复的 AI 对话。 */
  async assertChatAttachable(paneId: string): Promise<void> {
    if (!paneId) throw httpError(400, "没有指定要拉进聊天室的会话");
    const { session } = await this.lookup(paneId);
    if (!["claude", "codex", "pi", "agy", "harness"].includes(session.kind)) throw httpError(400, "只有 Claude、Codex、Pi、Agy 和 DeepSeek 的对话能拉进聊天室");
  }

  async cancel(paneId: string): Promise<void> {
    const { session } = await this.lookup(paneId);
    if (session.kind === "harness") return this.harness.cancel(session.conversationId!);
    if (session.kind === "agyDesktop") return this.agyDesktop.cancel(session.conversationId!);
    // Claude Code 和 Codex 都是按一次 Esc 中断当前这一轮；Ctrl+C 连按两次会直接退出，不适合当「停止」
    await this.keys(paneId, [session.kind === "claude" || session.kind === "codex" ? "esc" : "ctrl+c"]);
  }

  /**
   * 对话视图的实时状态：正在做什么（状态行）、是否有需要选择的提示。
   * 只有跑在终端里的 agent 才有；Harness / Antigravity 桌面版有自己的通道。
   * 选择提示只在状态是「等待处理」时才解析，减少把普通编号列表误当成提示的机会。
   */
  /** 输入框里敲 `/` 时的命令列表。 */
  async slashCommands(paneId: string): Promise<SlashCommand[]> {
    const { session } = await this.lookup(paneId);
    return listSlashCommands(session.kind, session.cwd);
  }

  async liveState(paneId: string, probe = false): Promise<LiveState> {
    const { session } = await this.lookup(paneId);
    if (session.kind === "shell" || session.kind === "harness" || session.kind === "agyDesktop") return { activity: null, prompt: null };
    const screen = await this.herdr.readPane(paneId, 60);
    const activity = session.status === "working" ? parseActivity(screen) : null;
    // probe：刚发过斜杠命令（/model、/resume…）时，菜单弹出来了但会话状态不是「等待」，所以不看状态直接解析画面
    const parsed = session.status === "blocked" || probe ? parsePrompt(screen) : null;
    const prompt = parsed ? { ...parsed, fingerprint: fingerprintOf(parsed) } : null;
    return { activity, prompt, ...(probe && !prompt && looksLikeMenu(screen) ? { needsTerminal: true, screenText: dialogText(screen) } : {}) };
  }

  /**
   * 在对话视图里回答终端里的选择提示。重新读一遍屏幕再换算按键，并核对指纹：
   * 如果提示已经变了（比如已经进了下一题），拒绝执行，免得把上一题的选择按到下一题上。
   */
  async choose(paneId: string, picks: number[], fingerprint: string): Promise<void> {
    const { session } = await this.lookup(paneId);
    if (session.kind === "shell" || session.kind === "harness" || session.kind === "agyDesktop") throw httpError(400, "这个对话不支持在这里选择");
    if (!Array.isArray(picks) || picks.some((n) => !Number.isInteger(n) || n < 0 || n > 50)) throw httpError(400, "选择无效");
    const parsed = parsePrompt(await this.herdr.readPane(paneId, 60));
    if (!parsed) throw httpError(409, "现在没有需要选择的提示，可能已经处理了");
    if (fingerprintOf(parsed) !== fingerprint) throw httpError(409, "提示已经变了，请看最新的内容再选");
    const keys = planChoice(parsed, picks);
    if (!keys) throw httpError(400, "这个选项需要自己输入文字，请切到终端处理");
    for (let i = 0; i < keys.length; i += 16) await this.herdr.sendKeys(paneId, keys.slice(i, i + 16));
  }

  async keys(paneId: string, keys: string[]): Promise<void> {
    await this.terminalIdOf(paneId);
    const bad = keys.find((k) => !ALLOWED_KEYS.has(k));
    if (bad || keys.length === 0 || keys.length > 16) throw httpError(400, `不支持的按键：${bad ?? "(空)"}`);
    await this.herdr.sendKeys(paneId, keys);
  }

  async setHidden(paneId: string, hidden: boolean): Promise<void> {
    const { session } = await this.lookup(paneId);
    const convId = session.kind === "harness" || session.kind === "agyDesktop" ? session.paneId : session.conversationId;
    this.store.setHidden(session.terminalId, convId, hidden);
    this.snapshot = undefined;
  }

  /** 重命名会话（herdr 的 pane 名字，电脑上同步显示）；空名字恢复自动标题。 */
  async rename(paneId: string, label: string | null): Promise<void> {
    const { session } = await this.lookup(paneId);
    const name = label?.trim().slice(0, 200) || null;
    if (session.kind === "harness") await this.harness.rename(session.conversationId!, name ?? "DeepSeek 对话");
    else if (session.kind === "agyDesktop") {
      const titles = (this.store.state.agyDesktopTitles ??= {});
      if (name) titles[session.conversationId!] = name;
      else delete titles[session.conversationId!];
      this.store.saveState();
    } else await this.herdr.renamePane(paneId, name);
    this.snapshot = undefined;
  }

  /** 把会话所在的 herdr 工作区移到另一个会话的工作区之前（null = 移到最后），用于拖动排序，herdr 侧栏同步变化。 */
  async moveBefore(paneId: string, beforePaneId: string | null): Promise<void> {
    const { session } = await this.lookup(paneId);
    if (
      session.backend === "harness" ||
      session.backend === "agy-desktop" ||
      (beforePaneId && (isHarnessKey(beforePaneId) || isAgyDesktopKey(beforePaneId)))
    ) {
      throw httpError(400, "独立后端会话不属于 herdr 工作区，不能拖动 herdr 排序");
    }
    const before = beforePaneId ? (await this.lookup(beforePaneId)).session.workspaceId : null;
    if (before === session.workspaceId) return;
    await this.herdr.moveWorkspaces([session.workspaceId], before);
    this.snapshot = undefined;
  }

  /**
   * 把会话移到指定项目。用于不在项目目录里启动的会话（例如在上级目录启动 Claude，再让它进入项目目录工作），
   * 按目录无法自动归属。记为 sticky，之后一直留在这个项目。
   */
  async moveToProject(paneId: string, projectId: string): Promise<void> {
    const { session } = await this.lookup(paneId);
    this.store.getProject(projectId); // 不存在时抛出 404
    this.store.setSticky(session.terminalId, projectId);
    this.snapshot = undefined;
  }

  async setCodexConversation(paneId: string, threadId: string | null): Promise<void> {
    const { session } = await this.lookup(paneId);
    if (session.kind !== "codex") throw httpError(400, "只有 Codex 会话需要手动选择对话");
    if (threadId) this.store.state.codexOverrides[session.terminalId] = threadId;
    else delete this.store.state.codexOverrides[session.terminalId];
    this.store.saveState();
    this.snapshot = undefined;
  }

  /** 列出与会话同目录的 Codex 对话，供手动选择。 */
  async codexCandidates(paneId: string): Promise<{ threadId: string; modifiedAt: string }[]> {
    const { session } = await this.lookup(paneId);
    return (await listCodexRollouts())
      .filter((r) => r.cwd === session.cwd)
      .sort((a, b) => b.mtimeMs - a.mtimeMs)
      .slice(0, 20)
      .map((r) => ({ threadId: r.threadId, modifiedAt: new Date(r.mtimeMs).toISOString() }));
  }

  // ---- 归档 ----

  async archive(paneId: string): Promise<ArchivedSession> {
    const { session, projectId } = await this.lookup(paneId);
    if (session.kind === "shell") throw httpError(400, "临时终端没有对话可归档，请直接关闭");
    if (!session.conversationId) throw httpError(409, "找不到该会话的对话 ID，无法归档后恢复");
    const item: ArchivedSession = {
      id: `${Date.now().toString(36)}-${session.conversationId.slice(0, 8)}`,
      projectId,
      kind: session.kind,
      conversationId: session.conversationId,
      title: session.title,
      cwd: session.cwd,
      archivedAt: new Date().toISOString(),
    };
    // 独立后端归档只影响 projdeck，不删除其持久历史；先停止本次任务，失败时不隐藏会话。
    if (session.kind === "harness") {
      if (session.status === "working") await this.harness.cancel(session.conversationId!);
    } else if (session.kind === "agyDesktop") {
      if (session.status === "working") await this.agyDesktop.cancel(session.conversationId!);
    } else await this.herdr.closePane(paneId);
    this.store.archive.unshift(item);
    this.store.saveArchive();
    this.snapshot = undefined;
    return item;
  }

  /** 直接关闭 pane（临时终端用；agent 会话应归档以便恢复）。 */
  async close(paneId: string): Promise<void> {
    await this.terminalIdOf(paneId);
    await this.herdr.closePane(paneId);
    this.snapshot = undefined;
  }

  async restore(archiveId: string): Promise<{ paneId: string }> {
    const item = this.store.archive.find((a) => a.id === archiveId);
    if (!item) throw httpError(404, "归档记录不存在");
    if (item.kind === "harness") {
      if (!(await this.harness.list()).some((s) => s.id === item.conversationId)) throw httpError(404, "Harness 中的原会话已不存在，未创建替代对话");
      this.store.archive = this.store.archive.filter((a) => a.id !== archiveId);
      this.store.saveArchive();
      this.snapshot = undefined;
      return { paneId: harnessKey(item.conversationId) };
    }
    if (item.kind === "agyDesktop") {
      if (!this.agyDesktop.list().some((s) => s.id === item.conversationId)) throw httpError(404, "Antigravity 桌面版中的原会话已不存在，未创建替代对话");
      this.store.archive = this.store.archive.filter((a) => a.id !== archiveId);
      this.store.saveArchive();
      this.snapshot = undefined;
      return { paneId: agyDesktopKey(item.conversationId) };
    }
    // 项目可能已取消登记，那就按未归属恢复
    const project = this.store.projects.find((p) => p.id === item.projectId) ?? null;
    // 在原来的目录里恢复：Claude 按启动目录保存对话，换了目录 --resume 找不到。
    // 原目录不在项目里时（例如在上级目录启动后手动移到项目的会话），记为 sticky 让它仍归在原项目
    const paneId = await this.openPane(project, existsSync(item.cwd) ? item.cwd : (project?.path ?? homedir()));
    if (project) this.store.setSticky(await this.terminalIdOf(paneId), project.id);
    await this.launchAgent(paneId, project, item.kind, resumeArgs(item.kind, item.conversationId));
    this.store.archive = this.store.archive.filter((a) => a.id !== archiveId);
    this.store.saveArchive();
    this.snapshot = undefined;
    return { paneId };
  }

  /**
   * 在原来的终端里重启 agent 并接上原对话。用 CC Switch 换了供应商 / 模型后用：Claude、Codex 只在启动时
   * 读一次接口地址和密钥，开着的会话要重启才会改用新的。正在工作 / 等确认的会话默认不动（force 才动）。
   */
  async restartSession(paneId: string, force = false): Promise<void> {
    const { session, projectId } = await this.lookup(paneId);
    if (!RESTARTABLE.has(session.kind)) throw httpError(400, "这个会话不能重启接着聊");
    if (!session.conversationId) throw httpError(409, "还没识别出这个会话的对话，没法接着聊（先发一条消息再试）");
    if ((session.status === "working" || session.status === "blocked") && !force) {
      throw httpError(409, session.status === "working" ? "会话正在工作，等它停下来再重启" : "会话在等你确认，处理完再重启");
    }
    const kind = session.kind as AgentKind;
    const conversationId = session.conversationId;
    const agentIn = async () => (await this.herdr.listAgents()).some((a) => a.pane_id === paneId);
    // 退出 agent：第一下 Ctrl+C 清掉输入框里的草稿（或打断），再按一次退出；不行再试 Ctrl+D。
    // agent 退出后多按的一下落在 shell 上，只是换一行提示符。
    for (let i = 0; i < 6 && (await agentIn()); i++) {
      await this.herdr.sendKeys(paneId, [i < 4 ? "ctrl+c" : "ctrl+d"]);
      await sleep(i === 0 ? 300 : 600);
    }
    if (await agentIn()) throw httpError(500, "agent 没有退出，请在终端里手动退出后再试");
    await sleep(400); // 等 shell 提示符回来
    const project = projectId ? this.store.getProject(projectId) : null;
    await this.launchAgent(paneId, project, kind, resumeArgs(kind, conversationId));
    this.snapshot = undefined;
  }

  deleteArchive(archiveId: string): void {
    const item = this.store.archive.find((a) => a.id === archiveId);
    if (item?.kind === "harness") {
      this.store.state.harnessDismissed.push(item.conversationId);
      this.store.saveState();
    } else if (item?.kind === "agyDesktop") {
      (this.store.state.agyDesktopDismissed ??= []).push(item.conversationId);
      this.store.saveState();
    }
    this.store.archive = this.store.archive.filter((a) => a.id !== archiveId);
    this.store.saveArchive();
  }

  // ---- 会话记录 ----

  async transcript(paneId: string, cursor: number): Promise<TranscriptPage> {
    const { session, rollout } = await this.lookup(paneId);
    const empty: TranscriptPage = { conversationId: null, entries: [], cursor: -1, reset: false };
    if (!session.conversationId) return empty;
    if (session.kind === "harness") return this.harness.transcript(session.conversationId, cursor);
    if (session.kind === "agyDesktop") return this.agyDesktop.transcript(session.conversationId, cursor);

    let file: string | null = null;
    if (session.kind === "claude") file = findClaudeTranscript(session.cwd, session.conversationId);
    if (session.kind === "codex") file = rollout?.file ?? null;
    if (session.kind === "pi") file = findPiSession(session.cwd, session.conversationId)?.file ?? null;
    if (session.kind === "agy") file = findAgyTranscript(session.conversationId, "antigravity-cli");
    if (!file) return { ...empty, conversationId: session.conversationId };

    const chunk = await readJsonl(file, cursor);
    const entries = collapseById(
      session.kind === "claude"
        ? parseClaudeRecords(chunk.records, this.claudeContext(paneId, session.conversationId))
        : session.kind === "pi"
          ? parsePiRecords(chunk.records)
          : session.kind === "agy"
            ? parseAgyRecords(chunk.records)
            : parseCodexRecords(chunk.records, chunk.cursor),
    );
    return { conversationId: session.conversationId, entries, cursor: chunk.cursor, reset: chunk.reset };
  }

  /** 每个对话一份「工具调用记忆」：工具结果可能在后一批记录里才出现。 */
  private readonly claudeCalls = new Map<string, ClaudeParseContext["calls"]>();
  /** 对话里 AI 产出的图片（工具结果里的截图等）。 */
  readonly media = new MediaStore();

  private claudeContext(paneId: string, conversationId: string): ClaudeParseContext {
    let calls = this.claudeCalls.get(conversationId);
    if (!calls) {
      if (this.claudeCalls.size > 50) this.claudeCalls.delete(this.claudeCalls.keys().next().value!);
      this.claudeCalls.set(conversationId, (calls = new Map()));
    }
    return {
      calls,
      storeImage: (id, mime, b64) =>
        this.media.put(`${conversationId}:${id}`, mime, Buffer.from(b64, "base64"))
          ? `/api/sessions/${encodeURIComponent(paneId)}/media/${encodeURIComponent(id)}`
          : null,
    };
  }

  /** 取对话里的一张图片。 */
  async mediaFor(paneId: string, id: string) {
    const { session } = await this.lookup(paneId);
    return session.conversationId ? this.media.get(`${session.conversationId}:${id}`) : undefined;
  }

  /** 独立后端有原生事件订阅时优先用它；herdr 仍使用现有 JSONL 轮询。 */
  watchTranscript(paneId: string, onPage: (page: TranscriptPage) => void): (() => void) | null {
    if (!isHarnessKey(paneId) || !this.harness.watch) return null;
    return this.harness.watch(paneId.slice("harness:".length), onPage);
  }

  projectFor(paneId: string): Promise<string | null> {
    return this.lookup(paneId).then((e) => e.projectId);
  }

  /**
   * 项目是否包含某路径（上传文件访问校验用）。
   * 先解析 .. 和符号链接再比较，防止 `项目/../别处` 或项目内软链接绕过检查。
   */
  projectContains(projectId: string, path: string): boolean {
    try {
      return isWithin(realpathSync(resolve(path)), realpathSync(this.store.getProject(projectId).path));
    } catch {
      return false;
    }
  }
}
