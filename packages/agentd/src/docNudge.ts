import { NUDGE_PROMPT } from "./projects/projectDoc.ts";

/** 一轮至少做这么久才算「做了实事」，短的聊天不催。可以用环境变量 PROJDECK_NUDGE_MIN_MS 调整（测试用）。 */
export const MIN_NUDGE_WORK_MS = Number(process.env.PROJDECK_NUDGE_MIN_MS) > 0 ? Number(process.env.PROJDECK_NUDGE_MIN_MS) : 60_000;
/** 同一个会话两次提醒之间至少隔这么久。 */
export const NUDGE_COOLDOWN_MS = 20 * 60_000;
/** 提醒之后马上开始的那一轮是在响应提醒，不再提醒。 */
const RESPONSE_WINDOW_MS = 3 * 60_000;
/** 补档案的对话本身就是在写 PROJECT.md，不提醒。 */
const BACKFILL_TITLE = "补全 PROJECT.md";
const KINDS = new Set(["claude", "codex", "harness", "agy"]);

export interface TurnInfo {
  paneId: string;
  kind: string;
  title: string;
  projectId: string | null;
  /** 这一轮开始工作的时间（毫秒时间戳）。 */
  startedAt: number;
  workedMs: number;
}

export interface NudgeProject {
  description?: string;
  /** 项目设置里的开关，没设置按开启。 */
  nudge?: boolean;
  /** PROJECT.md 最后修改时间（毫秒）；文件不存在为 null。 */
  docMtimeMs: number | null;
}

export interface NudgeDeps {
  project: (projectId: string) => NudgeProject | null;
  prompt: (paneId: string, text: string) => Promise<void>;
  now?: () => number;
  log?: (msg: string) => void;
}

/**
 * agent 做完一轮、PROJECT.md 的任务记录却没动时，提醒它留痕——只提醒一次，不循环。
 * 条件：在项目里、项目有描述且有 PROJECT.md、项目没关提醒、这一轮做了一阵子、这一轮期间文件没改过、
 * 不是响应上一次提醒的那一轮、距离上次提醒够久。
 */
export class DocNudger {
  private readonly lastNudge = new Map<string, number>();
  private readonly deps: NudgeDeps;

  constructor(deps: NudgeDeps) {
    this.deps = deps;
  }

  /** 返回是否发了提醒。 */
  async onTurnDone(t: TurnInfo): Promise<boolean> {
    const now = this.deps.now?.() ?? Date.now();
    if (process.env.PROJDECK_NUDGE_DEBUG) this.deps.log?.(`[nudge] 一轮结束 ${JSON.stringify(t)}`);
    if (!t.projectId || !KINDS.has(t.kind) || t.title === BACKFILL_TITLE) return false;
    if (t.workedMs < MIN_NUDGE_WORK_MS) return false;
    const p = this.deps.project(t.projectId);
    if (!p || !p.description || p.nudge === false || p.docMtimeMs === null) return false;
    if (p.docMtimeMs >= t.startedAt) return false; // 这一轮里已经更新过了
    const last = this.lastNudge.get(t.paneId);
    if (last !== undefined) {
      if (t.startedAt - last < RESPONSE_WINDOW_MS) return false; // 这一轮是在响应提醒
      if (now - last < NUDGE_COOLDOWN_MS) return false;
    }
    this.lastNudge.set(t.paneId, now);
    try {
      await this.deps.prompt(t.paneId, NUDGE_PROMPT);
      this.deps.log?.(`已提醒 ${t.paneId} 把这一轮记进 PROJECT.md`);
      return true;
    } catch (err) {
      this.deps.log?.(`提醒 ${t.paneId} 失败：${(err as Error).message}`);
      return false;
    }
  }
}
