import { join } from "node:path";
import type { AgentKind, ArchivedSession, Project, Settings } from "@projdeck/shared";
import { configDir, readJson, writeJson } from "../config.ts";

interface State {
  /** terminalId → projectId，归属一旦确定就记住（见 attribution.ts）。 */
  sticky: Record<string, string>;
  /** 隐藏的会话，按 terminalId 与 conversationId 双键记录。 */
  hiddenTerminals: string[];
  hiddenConversations: string[];
  hideUnassigned: boolean;
  /** 手动为 Codex pane 指定的对话：terminalId → threadId。 */
  codexOverrides: Record<string, string>;
  /** 「已完成」已在网页上看过的 terminal；状态离开 done 后移除。 */
  seenDone: string[];
  /** 从 projdeck 的归档记录删除的 Harness 会话，不删除 Harness 原始历史，也不重新导入。 */
  harnessDismissed: string[];
  /** Antigravity 桌面版：从列表里去掉的会话（conversationId），以及用户改过的标题。 */
  agyDesktopDismissed: string[];
  agyDesktopTitles: Record<string, string>;
  /**
   * projdeck 刚新建、还没开始对话的 Harness 会话：项目 id（未归属为 ""）→ 会话 id。
   * 与原版侧栏一致，其余空会话不显示；再次新建时复用它。
   */
  harnessFresh: Record<string, string>;
}

export const defaultArgs: Record<AgentKind, string[]> = {
  claude: ["--dangerously-skip-permissions"],
  codex: ["--yolo"],
  // pi 的工具本来就不需要逐个确认（相当于 yolo），唯一的确认是「信任项目里的本地文件」，--approve 直接信任
  pi: ["--approve"],
  // Antigravity CLI（agy）：与 Claude 相同的全自动确认开关
  agy: ["--dangerously-skip-permissions"],
  // 独立后端，不通过终端启动，不使用 CLI 参数。
  agyDesktop: [],
  harness: [],
};

/** projdeck 自己持有的全部数据：项目登记、归档、隐藏、归属记忆。 */
export class ProjectStore {
  private readonly projectsFile = join(configDir, "projects.json");
  private readonly archiveFile = join(configDir, "archive.json");
  private readonly settingsFile = join(configDir, "settings.json");
  private readonly stateFile = join(configDir, "state.json");

  projects: Project[];
  archive: ArchivedSession[];
  settings: Settings;
  state: State;

  constructor() {
    this.projects = readJson<Project[]>(this.projectsFile, []);
    this.archive = readJson<ArchivedSession[]>(this.archiveFile, []);
    this.settings = { timeZone: null, autoTrust: true, ...readJson<Partial<Settings>>(this.settingsFile, {}) };
    this.state = {
      sticky: {},
      hiddenTerminals: [],
      hiddenConversations: [],
      hideUnassigned: false,
      codexOverrides: {},
      seenDone: [],
      harnessDismissed: [],
      agyDesktopDismissed: [],
      agyDesktopTitles: {},
      harnessFresh: {},
      ...readJson<Partial<State>>(this.stateFile, {}),
    };
  }

  saveProjects(): void {
    writeJson(this.projectsFile, this.projects);
  }
  saveSettings(): void {
    writeJson(this.settingsFile, this.settings);
  }
  saveArchive(): void {
    writeJson(this.archiveFile, this.archive);
  }
  saveState(): void {
    writeJson(this.stateFile, this.state);
  }

  getProject(id: string): Project {
    const p = this.projects.find((x) => x.id === id);
    if (!p) throw Object.assign(new Error(`项目不存在：${id}`), { statusCode: 404 });
    return p;
  }

  addProject(name: string, path: string): Project {
    if (this.projects.some((p) => p.path === path)) {
      throw Object.assign(new Error(`该文件夹已登记：${path}`), { statusCode: 409 });
    }
    const project: Project = {
      id: this.uniqueId(name),
      name,
      path,
      createdAt: new Date().toISOString(),
      archived: false,
      defaultAgent: "claude",
      agentArgs: structuredClone(defaultArgs),
    };
    this.projects.push(project);
    this.saveProjects();
    return project;
  }

  removeProject(id: string): void {
    this.getProject(id);
    this.projects = this.projects.filter((p) => p.id !== id);
    this.saveProjects();
    // 归属记录一起清掉，否则以后再登记同名项目时，这些会话会自己回到里面
    for (const [terminal, project] of Object.entries(this.state.sticky)) if (project === id) delete this.state.sticky[terminal];
    this.saveState();
  }

  private uniqueId(name: string): string {
    const base =
      name
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, "-")
        .replace(/^-+|-+$/g, "") || "project";
    let id = base;
    for (let i = 2; this.projects.some((p) => p.id === id); i++) id = `${base}-${i}`;
    return id;
  }

  /** 合并新的 sticky 归属；有变化才写盘。 */
  updateSticky(next: Record<string, string>): void {
    const changed = Object.entries(next).some(([k, v]) => this.state.sticky[k] !== v);
    if (!changed) return;
    Object.assign(this.state.sticky, next);
    this.saveState();
  }

  /** 清理已不存在的 terminal 的记录，防止 state.json 无限增长。 */
  pruneTerminals(alive: Set<string>): void {
    // herdr 的 pane.list 不包含 Harness；不能据此删除另一后端的隐藏/归属/已读记录。
    for (const key of [...Object.keys(this.state.sticky), ...this.state.hiddenTerminals, ...this.state.seenDone]) {
      if (key.startsWith("harness:")) alive.add(key);
    }
    const before = JSON.stringify(this.state);
    for (const key of Object.keys(this.state.sticky)) if (!alive.has(key)) delete this.state.sticky[key];
    for (const key of Object.keys(this.state.codexOverrides)) if (!alive.has(key)) delete this.state.codexOverrides[key];
    this.state.hiddenTerminals = this.state.hiddenTerminals.filter((t) => alive.has(t));
    this.state.seenDone = this.state.seenDone.filter((t) => alive.has(t));
    if (JSON.stringify(this.state) !== before) this.saveState();
  }

  /** 标记看过；返回是否有变化。 */
  markDoneSeen(terminalId: string, seen: boolean): boolean {
    if (this.state.seenDone.includes(terminalId) === seen) return false;
    this.state.seenDone = seen ? [...this.state.seenDone, terminalId] : this.state.seenDone.filter((t) => t !== terminalId);
    this.saveState();
    return true;
  }

  /** 手动指定会话所属的项目（优先于按目录判断）。 */
  setSticky(terminalId: string, projectId: string): void {
    this.state.sticky[terminalId] = projectId;
    this.saveState();
  }

  isHidden(terminalId: string, conversationId: string | null): boolean {
    return (
      this.state.hiddenTerminals.includes(terminalId) ||
      (conversationId !== null && this.state.hiddenConversations.includes(conversationId))
    );
  }

  setHidden(terminalId: string, conversationId: string | null, hidden: boolean): void {
    const without = <T>(xs: T[], x: T) => xs.filter((y) => y !== x);
    this.state.hiddenTerminals = without(this.state.hiddenTerminals, terminalId);
    if (conversationId) this.state.hiddenConversations = without(this.state.hiddenConversations, conversationId);
    if (hidden) {
      this.state.hiddenTerminals.push(terminalId);
      if (conversationId) this.state.hiddenConversations.push(conversationId);
    }
    this.saveState();
  }
}
