import type { IPty } from "node-pty";
import pty from "node-pty";
import type { WebSocket } from "ws";
import type { Config } from "./config.ts";
import { desktopClientConnected } from "./desktop.ts";
import type { DesktopFocus } from "./desktopFocus.ts";
import type { ProjdeckService } from "./service.ts";

/** 同时打开的网页终端上限，防止忘关的标签页无限占用 PTY。 */
const MAX_TERMINALS = 12;
/** WebSocket 发送缓冲超过此值时暂停读取 PTY，避免慢网络下内存堆积。 */
const HIGH_WATER = 2 * 1024 * 1024;

/** a：网页刚被操作过（获得焦点、点击、按键）。 */
type ClientFrame = { t: "i"; d: string } | { t: "r"; c: number; r: number } | { t: "a"; active: boolean };
type ServerFrame =
  | { t: "error"; message: string }
  | { t: "exit" }
  /** follow 不为空：跟随电脑上的尺寸，网页按这个行列数显示并缩放字号；为空：网页自己决定尺寸。 */
  | {
      t: "size";
      /** 不为空：按这个统一网格显示（缩放字号）；为空：按自己的容器自适应，并把它作为 PTY 尺寸。 */
      follow: { cols: number; rows: number } | null;
      /** 这次通知伴随 PTY 尺寸变化：跟随的查看端先清屏，免得旧宽度的折行残影留在画面上。 */
      changed?: boolean;
    };

/**
 * 网页终端的尺寸策略。
 * - fit：pane 改为网页的尺寸（手机等，电脑上的 herdr 会被裁切）；
 * - desktop：保持电脑上的尺寸，网页缩放显示；
 * - auto：谁最近在操作谁优先。网页被操作后适配网页；电脑上切到 Ghostty（niri 报告的窗口焦点切换）后，
 *   且电脑上开着 herdr 客户端时，恢复电脑上的尺寸。网页只是失去焦点（例如在另一台电脑上点了任务栏）不算。
 *
 * 多个查看端同时看同一个 pane：PTY 只有一个尺寸，所有查看端必须按同一个网格渲染，否则程序按别人的列数
 * 排版、这个查看端按自己的列数折行，画面会错位、重叠、留下残影（手机和网页同时打开时最明显）。
 * 所以尺寸由「一个」查看端决定，其余查看端收到 {t:"size", follow:{cols,rows}} 按这个统一网格显示（缩放字号）。
 * 纯终端页（手机 native 终端、只显示终端的网页）总是优先：它没法缩放着显示别人的宽网格，只能让它自己正确，
 * 电脑上的网页跟着它变窄。没有这类查看端时，按上面的 fit/desktop/auto 策略。
 */
export type TerminalSizing = "fit" | "desktop" | "auto";

/** 跟随电脑时多久检查一次电脑上的尺寸（窗口改变大小、关掉 herdr 客户端）。 */
const FOLLOW_POLL_MS = 2_000;

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.floor(n) || min));

/** 最近被操作过的那个查看端和它的尺寸。 */
function mostRecent(views: [WebSocket, View][]): [WebSocket, { cols: number; rows: number }] {
  const [ws, v] = views.reduce((a, b) => (b[1].activeAt > a[1].activeAt ? b : a));
  return [ws, { cols: v.cols, rows: v.rows }];
}

/**
 * 网页终端：每个 WebSocket 对应一个 PTY，PTY 里运行 `herdr terminal attach <terminal_id>`。
 * 用 terminal attach 而不是 agent attach：前者对 agent 和普通 shell pane 都适用。
 *
 * 不使用 --takeover：电脑上的 herdr TUI 与网页可以同时连接（已验证）。
 * attach 期间 pane 尺寸由 attach 客户端决定（herdr 锁定尺寸，电脑上的布局只能裁切显示），断开后恢复。
 * 所以电脑上也在看时，按电脑上的尺寸 attach（见 TerminalSizing），网页缩放显示。
 *
 * attach 客户端把 Ctrl+B 当作前缀键（Ctrl+B q 断开），网页发来的 Ctrl+B 一律转义为 Ctrl+B Ctrl+B，
 * 由 herdr 还原为一个字面的 Ctrl+B，避免用户按键意外断开连接。
 *
 * 帧格式：服务端 → 客户端，二进制帧为终端原始输出，文本帧为 JSON 控制消息；
 * 客户端 → 服务端，文本帧 JSON：{t:"i",d} 输入，{t:"r",c,r} 改变尺寸。
 */
export class TerminalBridge {
  private readonly config: Config;
  private readonly service: ProjdeckService;
  private readonly active = new Set<IPty>();
  /** terminalId → 一条共享的 herdr attach；多个网页/手机视图复用，避免 herdr 的「已有客户端」错误。 */
  private readonly shared = new Map<string, Shared>();

  private readonly desktopFocus: DesktopFocus;

  constructor(config: Config, service: ProjdeckService, desktopFocus: DesktopFocus) {
    this.config = config;
    this.service = service;
    this.desktopFocus = desktopFocus;
  }

  async open(
    ws: WebSocket,
    paneId: string,
    cols: number,
    rows: number,
    sizing: TerminalSizing = "fit",
    initiallyActive = true,
  ): Promise<void> {
    if (this.active.size >= MAX_TERMINALS) {
      this.control(ws, { t: "error", message: "打开的终端太多了，请先关闭一些页面" });
      return ws.close();
    }
    let terminalId: string;
    try {
      terminalId = await this.service.terminalIdOf(paneId);
    } catch (err) {
      this.control(ws, { t: "error", message: (err as Error).message });
      return ws.close();
    }
    if (ws.readyState !== ws.OPEN) return;

    const existing = this.shared.get(terminalId);
    if (existing) {
      this.join(existing, ws, paneId, cols, rows, sizing);
      return;
    }

    // 去掉 HERDR_* 变量：agentd 自己可能运行在某个 herdr pane 里，避免被当成嵌套客户端或连错 socket
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !k.startsWith("HERDR_") && k !== "TERM_PROGRAM") env[k] = v;
    }
    env.HERDR_SOCKET_PATH = this.config.herdrSocket;
    env.TERM = "xterm-256color";
    env.COLORTERM = "truecolor";

    const desired = async () => {
      if (sizing === "fit") return null;
      // 「自动」时看网页最近有没有被操作：有就用网页的尺寸，电脑上切回 Ghostty 后再让回去。
      // 所有查看端里最近一次被操作的时间（之前这里读的是闭包里的旧值，网页一操作就再也不会让回电脑）。
      const lastWebActive = Math.max(0, ...[...this.shared.values()].flatMap((s) => [...s.views.values()].filter((v) => !v.fit).map((v) => v.activeAt)));
      if (sizing === "auto" && lastWebActive >= this.desktopFocus.focusedAt) return null;
      if (sizing === "auto" && !(await desktopClientConnected(this.config.herdrSocket))) return null;
      return this.service.desktopSize(paneId).catch(() => null);
    };
    const follow = await desired();
    if (ws.readyState !== ws.OPEN) return;
    const web = { cols: clamp(cols, 20, 500), rows: clamp(rows, 5, 200) };

    const term = pty.spawn(this.config.herdrBin, ["terminal", "attach", terminalId], {
      name: "xterm-256color",
      cols: (follow ?? web).cols,
      rows: (follow ?? web).rows,
      cwd: process.env.HOME,
      env,
      encoding: null,
    });
    this.active.add(term);

    const shared: Shared = {
      paneId,
      terminalId,
      term,
      clients: new Set(),
      follow,
      views: new Map([[ws, { cols: clamp(cols, 20, 500), rows: clamp(rows, 5, 200), fit: sizing === "fit", activeAt: initiallyActive ? Date.now() : 0 }]]),
      sizing,
      started: false,
      apply: async () => {},
      poll: undefined,
      onDesktopFocus: () => {},
      endView: undefined,
    };
    this.shared.set(terminalId, shared);

    // 打开网页终端即算看过这个会话；最后一个视图离开时才结束
    const viewing = this.service.beginView(paneId).catch(() => () => {});
    shared.endView = () => void viewing.then((end) => end());

    shared.follow = follow;
    shared.apply = async () => {
      if (shared.views.size === 0) return;
      // 纯终端页优先；没有的话才按 fit/desktop/auto 让电脑决定
      const fits = [...shared.views].filter(([, v]) => v.fit);
      let grid: { cols: number; rows: number } | null = null;
      let owner: WebSocket | null = null;
      if (fits.length) {
        [owner, grid] = mostRecent(fits);
        shared.follow = null;
      } else {
        const desktopGrid = await desired();
        shared.follow = desktopGrid;
        if (desktopGrid) grid = desktopGrid;
        else [owner, grid] = mostRecent([...shared.views]);
      }
      if (!grid || shared.views.size === 0) return;
      // 先改 PTY 尺寸再通知：程序收到 SIGWINCH 会整屏重画，查看端先拿到新网格，重画的字节随后就到
      const resized = grid.cols !== term.cols || grid.rows !== term.rows;
      if (resized) term.resize(grid.cols, grid.rows);
      const gridKey = `${grid.cols}x${grid.rows}:${owner ? "own" : "follow"}`;
      // 自己是尺寸的主人就不跟（按自己的容器渲染，正好等于这个网格）；别人按统一网格缩放显示。
      // 加了 --pin 的查看端收到新网格时先清屏，免得旧宽度的折行残影留在画面上。
      for (const [client, view] of shared.views) {
        // 只有这个查看端要显示的网格变了才让它清屏
        const changed = resized || view.gridKey !== gridKey;
        view.gridKey = gridKey;
        const frame = JSON.stringify({ t: "size", follow: client === owner ? null : grid, changed });
        if (view.lastFrame === frame) continue; // 每 2 秒的轮询只在真有变化时才发
        view.lastFrame = frame;
        this.control(client, { t: "size", follow: client === owner ? null : grid, changed: resized });
      }
    };
    shared.poll = setInterval(() => void shared.apply(), FOLLOW_POLL_MS);
    shared.onDesktopFocus = () => void shared.apply();
    this.desktopFocus.on("change", shared.onDesktopFocus);

    term.onData((data) => {
      const buf = data as unknown as Buffer;
      if (!shared.started) {
        shared.started = true;
        const head = buf.subarray(0, 300).toString("utf8");
        if (head.startsWith('{"error"')) {
          const message = /"message":"([^"]*)"/.exec(head)?.[1] ?? head;
          this.broadcast(shared, JSON.stringify({ t: "error", message: `无法连接终端：${message}` }));
          return;
        }
      }
      for (const client of shared.clients) {
        if (client.readyState !== client.OPEN) continue;
        client.send(buf, { binary: true });
        if (client.bufferedAmount > HIGH_WATER) {
          term.pause();
          const resume = setInterval(() => {
            if (client.readyState !== client.OPEN || client.bufferedAmount < HIGH_WATER / 4) {
              clearInterval(resume);
              term.resume();
            }
          }, 50);
        }
      }
    });

    term.onExit(() => {
      clearInterval(shared.poll);
      this.desktopFocus.off("change", shared.onDesktopFocus);
      this.active.delete(term);
      this.shared.delete(terminalId);
      this.broadcast(shared, JSON.stringify({ t: "exit" }));
      for (const client of shared.clients) client.close();
      shared.clients.clear();
      this.finishView(shared);
    });

    this.control(ws, { t: "size", follow: shared.follow, changed: true });
    this.bind(shared, ws);
  }

  /** 第二个及之后的网页/手机视图：复用同一条 attach，并补当前屏幕。 */
  private join(
    shared: Shared,
    ws: WebSocket,
    paneId: string,
    cols: number,
    rows: number,
    sizing: TerminalSizing,
  ): void {
    if (ws.readyState !== ws.OPEN) return;
    shared.views.set(ws, { cols: clamp(cols, 20, 500), rows: clamp(rows, 5, 200), fit: sizing === "fit", activeAt: Date.now() });
    this.bind(shared, ws);
    // 新加入的查看端：先清屏再补一份当前画面（共享的 attach 不会把已有的内容重放给它）
    void this.service
      .terminalSnapshot(paneId)
      .then((text) => {
        if (ws.readyState === ws.OPEN && text) ws.send(Buffer.from("\x1b[H\x1b[2J" + text), { binary: true });
      })
      .catch(() => {});
    // 「适配网页」的视图（手机纯终端页）加入时接管尺寸：程序按它的窄网格重排，其他查看端跟着缩放显示。
    void shared.apply();
  }

  private bind(shared: Shared, ws: WebSocket): void {
    shared.clients.add(ws);
    ws.on("message", (raw, isBinary) => {
      if (isBinary) return;
      let frame: ClientFrame;
      try {
        frame = JSON.parse(String(raw)) as ClientFrame;
      } catch {
        return;
      }
      const view = shared.views.get(ws);
      if (!view) return;
      if (frame.t === "i" && typeof frame.d === "string") {
        view.activeAt = Date.now();
        shared.term.write(frame.d.replaceAll("\x02", "\x02\x02"));
      }
      if (frame.t === "a" && frame.active === true) {
        view.activeAt = Date.now();
        void shared.apply();
      }
      // 只记下这个查看端要的尺寸，不在收到时直接改 PTY：谁说了算由 apply() 统一决定，
      // 否则后到的一个 r 帧就能把别人的尺寸改掉。
      if (frame.t === "r") {
        view.cols = clamp(frame.c, 20, 500);
        view.rows = clamp(frame.r, 5, 200);
        void shared.apply();
      }
    });
    ws.on("close", () => this.leave(shared, ws));
    ws.on("error", () => this.leave(shared, ws));
  }

  private leave(shared: Shared, ws: WebSocket): void {
    if (!shared.clients.has(ws)) return;
    shared.clients.delete(ws);
    shared.views.delete(ws);
    if (shared.clients.size > 0) {
      // 走掉的是尺寸的主人（比如手机退到后台）：剩下的查看端接着决定尺寸
      void shared.apply();
      return;
    }
    clearInterval(shared.poll);
    this.desktopFocus.off("change", shared.onDesktopFocus);
    this.shared.delete(shared.terminalId);
    if (this.active.delete(shared.term)) shared.term.kill();
    this.finishView(shared);
  }

  private finishView(shared: Shared): void {
    const end = shared.endView;
    shared.endView = undefined;
    end?.();
  }

  private control(ws: WebSocket, msg: ServerFrame): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  private broadcast(shared: Shared, text: string): void {
    for (const client of shared.clients) if (client.readyState === client.OPEN) client.send(text);
  }

  closeAll(): void {
    for (const shared of this.shared.values()) {
      clearInterval(shared.poll);
      this.desktopFocus.off("change", shared.onDesktopFocus);
      this.finishView(shared);
      for (const client of shared.clients) client.close();
      shared.clients.clear();
      shared.term.kill();
    }
    this.shared.clear();
    this.active.clear();
  }
}

interface View {
  cols: number;
  rows: number;
  /** 纯终端页（手机 native 终端、只显示终端的网页）：尺寸由它说了算。 */
  fit: boolean;
  /** 最近被操作（按键、点击、获得焦点）的时间。 */
  activeAt: number;
  /** 上次发给它的 size 帧：内容一样就不再重复发。 */
  lastFrame?: string;
  /** 它上次被要求显示的网格（尺寸 + 是否自己说了算）。 */
  gridKey?: string;
}

interface Shared {
  paneId: string;
  terminalId: string;
  term: IPty;
  clients: Set<WebSocket>;
  follow: { cols: number; rows: number } | null;
  /** 每个查看端各自最新的尺寸；fit 的（纯终端页）优先决定 PTY 尺寸。 */
  views: Map<WebSocket, View>;
  sizing: TerminalSizing;
  started: boolean;
  apply: () => Promise<void>;
  poll: ReturnType<typeof setInterval> | undefined;
  onDesktopFocus: () => void;
  endView: (() => void) | undefined;
}
