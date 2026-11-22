import type { Overview, Session } from "@projdeck/shared";
import type { TurnInfo } from "./docNudge.ts";
import type { HerdrClient } from "./herdr/client.ts";
import type { NotifyStream } from "./notifyStream.ts";
import type { PushPayload, PushService } from "./push.ts";
import type { ProjdeckService } from "./service.ts";

/** 「需处理」要持续这么久才通知：自动信任文件夹之类会被立刻处理掉的确认框不打扰。 */
const BLOCKED_GRACE_MS = 3_000;
/**
 * 自己多久刷新一次状态。网页 / 手机开着时总览每 2 秒刷新一次，这里直接复用那些结果（见 service.onRefresh）；
 * 没人开着时靠这个轮询。DeepSeek 一轮回复常常只有几秒，间隔太长会整轮错过「工作中」，也就收不到完成通知。
 */
const POLL_MS = 3_000;
/**
 * herdr 的 agent 完成后通常是 done（还没看过），但如果完成时有人正看着（手机 / 网页开着这个会话、
 * 或者电脑上 herdr 正聚焦在这个 pane），会直接从工作中回到空闲（idle）。这种也算完成，
 * 但要求至少工作了这么久：新开的 agent 启动时会短暂「工作」一下，不能当成完成。
 */
const MIN_WORK_MS = 4_000;
const KIND = { claude: "Claude", codex: "Codex", pi: "Pi", agy: "Agy", agyDesktop: "Agy 桌面", harness: "DeepSeek" } as const;

type Snapshot = Awaited<ReturnType<ProjdeckService["refresh"]>>;

/**
 * 盯着所有 agent 会话的状态，推送到手机：
 * - 工作中 → 完成：「Claude 完成了」，附上最后一句回复；
 * - 变成需处理（等待确认权限、选择选项）：「Claude 需要你处理」。
 * 不需要开着网页。正在看着也照样发：手机 App 自己会跳过「正在前台看着的那个会话」的通知（见 NotifyService），
 * 否则手机锁屏时 App 里还开着的会话、电脑网页上开着的会话都收不到完成提醒。
 * 项目设置里关掉通知的项目不通知。
 */
export class Notifier {
  private readonly prev = new Map<string, Session["status"]>(); // terminalId → 上次看到的状态
  /** terminalId → 这一轮开始工作的时间（第一次看到工作中）。 */
  private readonly workingSince = new Map<string, number>();
  private readonly blockedTimers = new Map<string, NodeJS.Timeout>();
  private timer: NodeJS.Timeout | undefined;
  private debounce: NodeJS.Timeout | undefined;
  private checking = false;
  private lastSnapshot: Snapshot | undefined;
  private lastStarted = 0;
  private unsubscribe: (() => void) | undefined;
  private readonly service: ProjdeckService;
  private readonly herdr: HerdrClient;
  private readonly push: PushService;
  /** 安卓 App 的通知连接。 */
  private readonly stream: NotifyStream | null;
  private readonly minWorkMs: number;
  /** 一轮做完时回调（不受「关闭通知」影响）：PROJECT.md 留痕提醒用。 */
  private readonly onTurnDone: ((t: TurnInfo) => void) | undefined;

  constructor(
    service: ProjdeckService,
    herdr: HerdrClient,
    push: PushService,
    stream: NotifyStream | null = null,
    options: { minWorkMs?: number; onTurnDone?: (t: TurnInfo) => void } = {},
  ) {
    this.onTurnDone = options.onTurnDone;
    this.service = service;
    this.herdr = herdr;
    this.push = push;
    this.stream = stream;
    this.minWorkMs = options.minWorkMs ?? MIN_WORK_MS;
  }

  private send(payload: PushPayload): void {
    this.stream?.send(payload);
    void this.push.send(payload);
  }

  start(): void {
    // 别处（网页 / 手机的总览推送）算出的新状态也立刻检查，不用等自己的轮询
    this.unsubscribe = this.service.onRefresh?.((snap) => this.observe(snap));
    this.herdr.on("event", this.onEvent);
    this.timer = setInterval(() => void this.check(false), POLL_MS);
    void this.check();
  }

  stop(): void {
    this.unsubscribe?.();
    this.herdr.off("event", this.onEvent);
    clearInterval(this.timer);
    clearTimeout(this.debounce);
    for (const t of this.blockedTimers.values()) clearTimeout(t);
  }

  private readonly onEvent = () => {
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.check(), 400);
  };

  /** 刷新一次状态。force 为 false 时，如果别处刚刷新过就跳过（结果已经通过 onRefresh 检查过了）。 */
  private async check(force = true): Promise<void> {
    // 不因为有/无接收者而跳过：状态变化必须始终跟踪，否则手机 App 后台连接断开的那段时间里
    // 状态已经 working→idle/unknown，等它重连后 before 又变成 undefined，永远错过完成通知。
    if (this.checking) return;
    if (!force && Date.now() - this.lastStarted < POLL_MS - 500) return;
    this.checking = true;
    try {
      this.observe(await this.service.refresh());
    } catch {
      // herdr 暂时不可用，下一轮再试
    } finally {
      this.checking = false;
    }
  }

  private observe(snap: Snapshot): void {
    // 同一份结果（自己刷新时 onRefresh 也会回调一次）只处理一次；并发的刷新晚到的旧结果丢掉，免得状态来回跳
    const started = (snap as { startedAt?: number }).startedAt ?? Date.now();
    if (snap === this.lastSnapshot || started < this.lastStarted) return;
    this.lastSnapshot = snap;
    this.lastStarted = started;
    const overview = snap.overview;
    if (!overview.herdr.online && !overview.harness?.online && !overview.agyDesktop?.installed) return;
    const now = Date.now();
    const muted = new Set(overview.projects.filter((p) => p.notify === false).map((p) => p.id));
    const entries = [
      ...overview.projects.flatMap((p) => p.sessions.map((s) => ({ s, project: p.id, projectName: p.name }))),
      ...overview.unassigned.map((s) => ({ s, project: null, projectName: null })),
    ];
    const alive = new Set<string>();
    for (const { s, project, projectName } of entries) {
      if (s.kind === "shell") continue;
      const id = s.terminalId;
      alive.add(id);
      const before = this.prev.get(id);
      this.prev.set(id, s.status);
      if (s.status === "working" && !this.workingSince.has(id)) this.workingSince.set(id, now);
      if (before === undefined || before === s.status) continue; // 第一次看到不通知（agentd 刚启动）
      const since = this.workingSince.get(id);
      if (s.status !== "working" && s.status !== "blocked") this.workingSince.delete(id);
      const workedMs = since === undefined ? 0 : now - since;
      const done = before === "working" && this.finished(s, overview, workedMs);
      if (done) this.onTurnDone?.({ paneId: s.paneId, kind: s.kind, title: s.title, projectId: project, startedAt: since ?? now, workedMs });
      if (project && muted.has(project)) continue;
      if (done) void this.notifyDone(s, projectName);
      if (s.status === "blocked") this.scheduleBlocked(s, projectName);
    }
    for (const id of this.prev.keys()) {
      if (alive.has(id)) continue;
      this.prev.delete(id);
      this.workingSince.delete(id);
    }
  }

  /** 从工作中变成 s.status，算不算「完成了」。 */
  private finished(s: Session, overview: Overview, workedMs: number): boolean {
    // 独立后端（DeepSeek Harness / Antigravity 桌面版）没有 done：完成后回到空闲（idle）或未知（unknown，agent 实例被回收），
    // 所以只要离开工作中（且不是去等确认）都算完成。Harness 断线时所有会话都会变成 unknown，那不是完成。
    if (s.kind === "harness" || s.kind === "agyDesktop") {
      if (s.status === "working" || s.status === "blocked") return false;
      return !(s.kind === "harness" && s.status === "unknown" && overview.harness?.online === false);
    }
    if (s.status === "done") return true;
    return s.status === "idle" && workedMs >= this.minWorkMs;
  }

  private async notifyDone(s: Session, projectName: string | null): Promise<void> {
    const reply = await this.service.lastReply(s.paneId).catch(() => null);
    this.send({
      title: `${KIND[s.kind as keyof typeof KIND]} 完成了 · ${s.title}`,
      body: [projectName, reply].filter(Boolean).join("\n") || "点开查看结果",
      tag: s.paneId,
      url: `/#/s/${encodeURIComponent(s.paneId)}`,
      paneId: s.paneId,
      event: "done",
    });
  }

  private scheduleBlocked(s: Session, projectName: string | null): void {
    clearTimeout(this.blockedTimers.get(s.terminalId));
    this.blockedTimers.set(
      s.terminalId,
      setTimeout(() => {
        this.blockedTimers.delete(s.terminalId);
        if (this.prev.get(s.terminalId) !== "blocked") return;
        this.send({
          title: `${KIND[s.kind as keyof typeof KIND]} 需要你处理 · ${s.title}`,
          body: [projectName, "在等你确认权限或选择选项"].filter(Boolean).join("\n"),
          tag: s.paneId,
          url: `/#/s/${encodeURIComponent(s.paneId)}`,
          paneId: s.paneId,
          event: "blocked",
        });
      }, BLOCKED_GRACE_MS),
    );
  }
}
