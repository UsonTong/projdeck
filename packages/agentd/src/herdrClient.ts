import type { IPty } from "node-pty";
import pty from "node-pty";
import type { WebSocket } from "ws";
import type { Config } from "./config.ts";

/** 同时打开的完整 herdr 终端上限，防止忘关的标签页无限占用 PTY。 */
const MAX_CLIENTS = 6;
/** WebSocket 发送缓冲超过此值时暂停读取 PTY，避免慢网络下内存堆积。 */
const HIGH_WATER = 2 * 1024 * 1024;

type ClientFrame = { t: "i"; d: string } | { t: "r"; c: number; r: number };

/**
 * herdr 客户端靠 --session 选会话（HERDR_SOCKET_PATH 对它不起作用）。
 * 默认会话不用带参数；socket 在 .../sessions/<名字>/herdr.sock 的是命名会话。
 */
export function sessionArgs(herdrSocket: string): string[] {
  const m = /[/\\]sessions[/\\]([^/\\]+)[/\\]herdr\.sock$/.exec(herdrSocket);
  return m ? ["--session", m[1]!] : [];
}

const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, Math.floor(n) || min));

/**
 * 完整的 herdr 终端：每个 WebSocket 起一个 PTY，里面跑 `herdr` 客户端本身（左边 spaces、agents 列表、
 * 顶部标签页、中间的会话，和电脑上 Ghostty 里看到的一模一样）。
 *
 * 和 terminal.ts 的区别：那边是 `herdr terminal attach` 只显示单个会话，多个查看端共用一个 PTY；
 * 这里每个查看端是 herdr 服务端的一个独立客户端，各自按自己的屏幕大小排版，状态（当前 space、标签页、
 * 会话内容）与电脑上的 herdr 是同一份，所以不需要协调尺寸。
 *
 * 帧格式与 terminal.ts 相同：服务端 → 客户端，二进制帧为终端原始输出；客户端 → 服务端，
 * {t:"i",d} 输入，{t:"r",c,r} 改变尺寸。Ctrl+B 是 herdr 自己的前缀键，原样转发，不做转义。
 */
export class HerdrClientBridge {
  private readonly config: Config;
  private readonly active = new Set<IPty>();

  constructor(config: Config) {
    this.config = config;
  }

  open(ws: WebSocket, cols: number, rows: number): void {
    if (this.active.size >= MAX_CLIENTS) {
      this.control(ws, { t: "error", message: "打开的 herdr 终端太多了，请先关闭一些页面" });
      return ws.close();
    }

    // 去掉 HERDR_* 变量：agentd 自己可能运行在某个 herdr pane 里，避免被当成嵌套客户端
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (v !== undefined && !k.startsWith("HERDR_") && k !== "TERM_PROGRAM") env[k] = v;
    }
    env.HERDR_SOCKET_PATH = this.config.herdrSocket;
    env.TERM = "xterm-256color";
    env.COLORTERM = "truecolor";

    let term: IPty;
    try {
      term = pty.spawn(this.config.herdrBin, sessionArgs(this.config.herdrSocket), {
        name: "xterm-256color",
        cols: clamp(cols, 20, 500),
        rows: clamp(rows, 5, 200),
        cwd: process.env.HOME,
        env,
        encoding: null,
      });
    } catch (err) {
      this.control(ws, { t: "error", message: `无法启动 herdr：${(err as Error).message}` });
      return ws.close();
    }
    this.active.add(term);

    term.onData((data) => {
      if (ws.readyState !== ws.OPEN) return;
      ws.send(data as unknown as Buffer, { binary: true });
      if (ws.bufferedAmount > HIGH_WATER) {
        term.pause();
        const resume = setInterval(() => {
          if (ws.readyState !== ws.OPEN || ws.bufferedAmount < HIGH_WATER / 4) {
            clearInterval(resume);
            term.resume();
          }
        }, 50);
      }
    });
    term.onExit(() => {
      this.active.delete(term);
      this.control(ws, { t: "exit" });
      ws.close();
    });

    ws.on("message", (raw, isBinary) => {
      if (isBinary) return;
      let frame: ClientFrame;
      try {
        frame = JSON.parse(String(raw)) as ClientFrame;
      } catch {
        return;
      }
      if (frame.t === "i" && typeof frame.d === "string") term.write(frame.d);
      if (frame.t === "r") {
        const c = clamp(frame.c, 20, 500);
        const r = clamp(frame.r, 5, 200);
        if (c !== term.cols || r !== term.rows) term.resize(c, r);
      }
    });
    const leave = () => {
      if (this.active.delete(term)) term.kill();
    };
    ws.on("close", leave);
    ws.on("error", leave);
  }

  private control(ws: WebSocket, msg: { t: "error"; message: string } | { t: "exit" }): void {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }

  closeAll(): void {
    for (const term of this.active) term.kill();
    this.active.clear();
  }
}
