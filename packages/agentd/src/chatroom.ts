import { createRequire } from "node:module";
import type { WebSocket as Socket, RawData } from "ws";

// Cookie-less client socket: reuse the ws package that @fastify/websocket already depends on.
const require = createRequire(import.meta.url);
const { WebSocket } = createRequire(require.resolve("@fastify/websocket"))("ws") as typeof import("ws");

const TOKEN_TIMEOUT = 3_000;

/**
 * AI 聊天室（agentchattr，电脑上另一个本机服务，默认 http://127.0.0.1:8300）的中转。
 * 手机连不到电脑的本机端口，经 agentd 的 /ws/chat 转过去：聊天室发来的事件原样转给手机；
 * 手机只能发「说一句话」（{type:"message", text}），发言人固定是聊天室里的人类用户，
 * 不能冒充 agent，也碰不到聊天室的其他管理操作。
 *
 * 聊天室每次启动随机生成会话 token，写在首页 HTML 里（window.__SESSION_TOKEN__），
 * 这里每次连接都像浏览器一样取一次，所以聊天室重启后手机重连就能用。
 */
export class ChatRoomRelay {
  private readonly base: string;
  /** 排查用：连上 / 断开 / 转发了多少帧。 */
  private readonly log: (message: string) => void;

  constructor(base: string, log: (message: string) => void = () => {}) {
    this.base = base.replace(/\/+$/, "");
    this.log = log;
  }

  private async token(): Promise<string> {
    const res = await fetch(`${this.base}/`, { signal: AbortSignal.timeout(TOKEN_TIMEOUT) });
    const m = /__SESSION_TOKEN__\s*=\s*"([0-9a-f]+)"/.exec(await res.text());
    if (!m) throw new Error("聊天室首页里没有会话 token");
    return m[1]!;
  }

  /** 接上一个手机连接，直到任一端断开。ua 只用于排查是哪个客户端。 */
  attach(client: Socket, ua = ""): void {
    let upstream: InstanceType<typeof WebSocket> | null = null;
    let closed = false;
    let frames = 0;
    const id = Math.random().toString(36).slice(2, 7);
    this.log(`chat relay ${id}: client connected (${ua.slice(0, 80) || "no user-agent"})`);
    const pending: string[] = [];
    const fail = (message: string) => {
      if (closed) return;
      this.log(`chat relay ${id}: failing: ${message}`);
      if (client.readyState === client.OPEN) client.send(JSON.stringify({ type: "relay_error", message }));
      client.close();
    };
    const shutdown = () => {
      closed = true;
      upstream?.close();
    };

    client.on("message", (data: RawData) => {
      const text = forwardable(data);
      if (!text) return;
      if (upstream?.readyState === WebSocket.OPEN) upstream.send(text);
      else if (pending.length < 20) pending.push(text);
    });
    client.on("close", () => {
      this.log(`chat relay ${id}: phone closed after ${frames} frames`);
      shutdown();
    });
    client.on("error", shutdown);

    void this.token().then(
      (token) => {
        if (closed) return;
        const ws = new WebSocket(`${this.base.replace(/^http/, "ws")}/ws?token=${token}`);
        upstream = ws;
        ws.on("open", () => {
          this.log(`chat relay ${id}: upstream open`);
          for (const t of pending.splice(0)) ws.send(t);
        });
        ws.on("message", (data: RawData) => {
          frames++;
          if (frames <= 12) {
            const text = data.toString();
            let type = "?";
            try { type = (JSON.parse(text) as { type?: string }).type ?? "?"; } catch { type = text.slice(0, 20); }
            this.log(`chat relay ${id}: frame ${frames} ${type}`);
          }
          if (client.readyState === client.OPEN) client.send(data.toString());
        });
        // 4003：token 失效（聊天室刚重启），断开让手机重连，重连时会取新 token
        ws.on("close", (code) => fail(`和聊天室的连接断开了（${code}，已转发 ${frames} 帧）`));
        ws.on("error", (err) => fail(`连不上聊天室：${(err as Error).message}`));
      },
      () => fail("聊天室没在运行：在电脑上运行 ~/projects/agentchattr/start_herdr.sh claude codex"),
    );
  }
}

const roomName = (v: unknown): string | null => (typeof v === "string" && v.trim() && v.length <= 40 ? v.trim() : null);

/**
 * 手机发来的内容里只放行「说一句话」和聊天室（频道）的新建 / 改名 / 删除，
 * 每种都重新组装，丢掉 sender 等其他字段。名字是否合法由聊天室自己再校验。
 */
function forwardable(data: RawData): string | null {
  try {
    const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
    const e = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
    if (e.type === "channel_create" || e.type === "channel_delete") {
      const name = roomName(e.name);
      return name ? JSON.stringify({ type: e.type, name }) : null;
    }
    if (e.type === "channel_rename") {
      const oldName = roomName(e.old_name);
      const newName = roomName(e.new_name);
      return oldName && newName ? JSON.stringify({ type: e.type, old_name: oldName, new_name: newName }) : null;
    }
    if (e.type !== "message" || typeof e.text !== "string" || !e.text.trim()) return null;
    const out: Record<string, unknown> = {
      type: "message",
      text: e.text.slice(0, 20_000),
      channel: typeof e.channel === "string" && e.channel ? e.channel : "general",
    };
    if (Number.isSafeInteger(e.reply_to)) out.reply_to = e.reply_to;
    return JSON.stringify(out);
  } catch {
    return null;
  }
}
