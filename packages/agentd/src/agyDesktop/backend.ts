import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { extname, join } from "node:path";
import { createInterface } from "node:readline";
import type { AgyDesktopStatus, TranscriptPage } from "@projdeck/shared";
import { agyRootDir, findAgyTranscript, listAgySessions, parseAgyRecords, type AgySummary } from "../transcript/agy.ts";
import { readJsonl } from "../transcript/jsonl.ts";

export const agyDesktopKey = (id: string): string => `agy-desktop:${id}`;
export const isAgyDesktopKey = (id: string): boolean => id.startsWith("agy-desktop:");

export interface AgyDesktopSession extends AgySummary {
  blank?: boolean;
}

export interface AcpProcess {
  stdin: NodeJS.WritableStream;
  stdout: NodeJS.ReadableStream;
  stderr?: NodeJS.ReadableStream;
  kill(): void;
  on(event: "exit", listener: (code: number | null, signal: NodeJS.Signals | null) => void): this;
  on(event: "error", listener: (err: Error) => void): this;
}

export type AcpSpawner = () => AcpProcess;

const IMAGE_MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const defaultSpawner: AcpSpawner = () =>
  spawn("agy", ["acp", "--app-data-dir", "antigravity", "--dangerously-skip-permissions"], {
    stdio: ["pipe", "pipe", "pipe"],
  }) as ChildProcessWithoutNullStreams;

/** 自动重试 ACP 的最长间隔。 */
const MAX_RETRY_MS = 5 * 60_000;

const ACP_AUTH_HINT = "Antigravity ACP 未授权，请在本机终端执行一次 agy acp --app-data-dir antigravity --login（当前为只读模式）";

/**
 * 本机 Antigravity 桌面版后端（~/.gemini/antigravity）：
 * - 列表/状态/气泡：直接只读读取 conversation_summaries.db 与 transcript.jsonl，不依赖额外服务；
 * - 双向对话/新建：通过 `agy acp --app-data-dir antigravity` 桥接，未登录 ACP 时自动降级为只读模式。
 */
export class AgyDesktopBackend {
  private readonly geminiDir: string;
  private readonly spawnAcp: AcpSpawner;
  private proc: AcpProcess | null = null;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private initialized = false;
  private readyPromise: Promise<boolean> | null = null;
  private acpReady = false;
  private acpError: string | undefined;
  private loadedSessions = new Set<string>();
  private readonly activePrompts = new Set<string>();
  private readonly freshSessions = new Map<string, AgyDesktopSession>();
  /**
   * 连不上 ACP 时自动重试：一次超时（例如 agentd 启动时电脑正忙）不能让所有会话一直卡在只读，
   * 以前只能手动「重新检测」。间隔从 retryMs 起逐次翻倍，最长 MAX_RETRY_MS；连上后复位。
   */
  private readonly retryMs: number;
  private retryDelay: number;
  private retryTimer: NodeJS.Timeout | undefined;
  private closed = false;
  onChange?: () => void;

  constructor(options?: { geminiDir?: string; spawnAcp?: AcpSpawner; retryMs?: number }) {
    this.geminiDir = options?.geminiDir ?? join(homedir(), ".gemini");
    this.spawnAcp = options?.spawnAcp ?? defaultSpawner;
    this.retryMs = options?.retryMs ?? 15_000;
    this.retryDelay = this.retryMs;
  }

  installed(): boolean {
    return existsSync(join(agyRootDir("antigravity", this.geminiDir), "conversation_summaries.db"));
  }

  status(): AgyDesktopStatus {
    const installed = this.installed();
    if (!installed) return { installed: false, acpReady: false };
    return { installed: true, acpReady: this.acpReady, ...(this.acpError ? { error: this.acpError } : {}) };
  }

  /** 启动时异步探测一次 ACP 是否已授权，不阻塞总览返回，也不弹出浏览器登录窗口。 */
  probeAsync(): void {
    if (!this.installed() || this.readyPromise || this.acpReady) return;
    void this.ensureReady().then(() => this.onChange?.(), () => this.onChange?.());
  }

  async recheck(): Promise<AgyDesktopStatus> {
    this.resetProc();
    this.acpError = undefined;
    this.retryDelay = this.retryMs;
    if (this.installed()) await this.ensureReady();
    return this.status();
  }

  list(): AgyDesktopSession[] {
    if (!this.installed()) return [];
    const rows = listAgySessions("antigravity", this.geminiDir);
    const seen = new Set(rows.map((r) => r.id));
    for (const id of this.freshSessions.keys()) {
      if (seen.has(id)) this.freshSessions.delete(id);
    }
    const merged: AgyDesktopSession[] = [...this.freshSessions.values(), ...rows];
    return merged.map((s) => (this.activePrompts.has(s.id) ? { ...s, status: "working" } : s));
  }

  async transcript(id: string, cursor: number): Promise<TranscriptPage> {
    const file = findAgyTranscript(id, "antigravity", this.geminiDir);
    if (!file) return { conversationId: id, entries: [], cursor: -1, reset: false };
    const chunk = await readJsonl(file, cursor);
    return {
      conversationId: id,
      entries: parseAgyRecords(chunk.records),
      cursor: chunk.cursor,
      reset: chunk.reset,
    };
  }

  async create(cwd: string | null): Promise<string> {
    if (!(await this.ensureReady())) {
      throw Object.assign(new Error(this.acpError ?? ACP_AUTH_HINT), { statusCode: 401 });
    }
    const dir = cwd || homedir();
    const res = (await this.rpc("session/new", { cwd: dir, mcpServers: [] })) as { sessionId?: string };
    if (!res?.sessionId) throw new Error("Antigravity ACP 未返回 sessionId");
    this.loadedSessions.add(res.sessionId);
    this.freshSessions.set(res.sessionId, {
      id: res.sessionId,
      title: "",
      cwd: dir,
      status: "idle",
      activeAt: Date.now(),
      blank: true,
    });
    return res.sessionId;
  }

  async prompt(id: string, text: string, files: string[] = []): Promise<void> {
    if (!(await this.ensureReady())) {
      throw Object.assign(new Error(this.acpError ?? ACP_AUTH_HINT), { statusCode: 401 });
    }
    const session = this.list().find((s) => s.id === id);
    const cwd = session?.cwd || homedir();
    if (!this.loadedSessions.has(id)) {
      try {
        await this.rpc("session/resume", { sessionId: id, cwd, mcpServers: [] });
      } catch {
        await this.rpc("session/load", { sessionId: id, cwd, mcpServers: [] });
      }
      this.loadedSessions.add(id);
    }

    const blocks: Record<string, unknown>[] = [];
    const extraPaths: string[] = [];
    for (const f of files) {
      const mime = IMAGE_MIME[extname(f).toLowerCase()];
      if (mime) {
        const data = (await readFile(f)).toString("base64");
        blocks.push({ type: "image", mimeType: mime, data });
      } else {
        extraPaths.push(f);
      }
    }
    const fullText = [text.trim(), extraPaths.join(" ")].filter(Boolean).join("\n\n");
    if (fullText) blocks.unshift({ type: "text", text: fullText });
    if (!blocks.length) throw Object.assign(new Error("消息为空"), { statusCode: 400 });

    this.activePrompts.add(id);
    const turn = this.rpc("session/prompt", { sessionId: id, prompt: blocks }, 0);
    const settled = turn.then(
      () => {
        this.activePrompts.delete(id);
        this.onChange?.();
      },
      (err: Error) => {
        this.activePrompts.delete(id);
        this.onChange?.();
        throw err;
      },
    );
    // 短暂等待同步 RPC 报错（如会话无效/未授权），正常执行则在后台流式写入 transcript.jsonl
    await Promise.race([settled, new Promise((r) => setTimeout(r, 200))]);
    void settled.catch(() => {});
  }

  async cancel(id: string): Promise<void> {
    this.activePrompts.delete(id);
    if (!this.proc || !this.initialized) return;
    this.notify("session/cancel", { sessionId: id });
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
    this.resetProc();
  }

  private scheduleRetry(): void {
    if (this.closed || this.retryTimer) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.closed || this.acpReady) return;
      // 成功时 onChange 让总览马上刷新（会话不再只读）；失败会在 ensureReady 里排下一次
      void this.ensureReady().then((ok) => ok && this.onChange?.());
    }, this.retryDelay);
    this.retryTimer.unref?.();
    this.retryDelay = Math.min(this.retryDelay * 2, MAX_RETRY_MS);
  }

  private resetProc(): void {
    this.initialized = false;
    this.readyPromise = null;
    this.acpReady = false;
    this.loadedSessions.clear();
    this.activePrompts.clear();
    for (const p of this.pending.values()) p.reject(new Error("Antigravity ACP 连接已关闭"));
    this.pending.clear();
    try {
      this.proc?.kill();
    } catch {
      // ignore
    }
    this.proc = null;
  }

  private async ensureReady(): Promise<boolean> {
    if (this.acpReady && this.proc && this.initialized) return true;
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = (async () => {
      try {
        await this.ensureProc();
        await this.rpc("session/list", {});
        this.acpReady = true;
        this.acpError = undefined;
        this.retryDelay = this.retryMs;
        clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
        return true;
      } catch (err) {
        const msg = (err as Error).message || String(err);
        this.acpReady = false;
        this.acpError = /auth/i.test(msg) ? ACP_AUTH_HINT : msg;
        this.resetProcKeepingStatus();
        this.scheduleRetry();
        return false;
      } finally {
        this.readyPromise = null;
      }
    })();
    return this.readyPromise;
  }

  private resetProcKeepingStatus(): void {
    const ready = this.acpReady;
    const err = this.acpError;
    this.resetProc();
    this.acpReady = ready;
    this.acpError = err;
  }

  private async ensureProc(): Promise<void> {
    if (this.proc && this.initialized) return;
    let proc: AcpProcess;
    try {
      proc = this.spawnAcp();
    } catch (err) {
      throw new Error((err as NodeJS.ErrnoException).code === "ENOENT" ? "未找到 agy 命令" : (err as Error).message);
    }
    this.proc = proc;
    proc.on("error", (err) => {
      if (this.proc !== proc) return;
      this.acpError = (err as NodeJS.ErrnoException).code === "ENOENT" ? "未找到 agy 命令" : err.message;
      this.resetProcKeepingStatus();
    });
    proc.on("exit", () => {
      if (this.proc !== proc) return;
      this.resetProcKeepingStatus();
      this.onChange?.();
    });
    createInterface({ input: proc.stdout }).on("line", (line) => this.onLine(line));
    await this.rpc("initialize", {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: "projdeck", version: "0.1.0" },
    });
    this.initialized = true;
  }

  private onLine(line: string): void {
    const trimmed = line.trim();
    if (!trimmed) return;
    let msg: { id?: number; method?: string; result?: unknown; error?: { code?: number; message?: string } };
    try {
      msg = JSON.parse(trimmed) as typeof msg;
    } catch {
      return;
    }
    if (typeof msg.id === "number" && msg.method === undefined) {
      const wait = this.pending.get(msg.id);
      if (!wait) return;
      this.pending.delete(msg.id);
      if (msg.error) wait.reject(new Error(msg.error.message || `ACP error ${msg.error.code ?? ""}`));
      else wait.resolve(msg.result);
      return;
    }
    // 服务端反向请求（如权限请求）：直接安全返回，避免子进程挂起
    if (msg.id !== undefined && msg.method) {
      const result = msg.method === "session/request_permission" ? { outcome: { outcome: "cancelled" } } : {};
      this.proc?.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\n");
    }
  }

  private notify(method: string, params: unknown): void {
    this.proc?.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  private rpc(method: string, params: unknown, timeoutMs = 15_000): Promise<unknown> {
    if (!this.proc) return Promise.reject(new Error("Antigravity ACP 未启动"));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer =
        timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id);
              reject(new Error(`Antigravity ACP ${method} 超时`));
            }, timeoutMs)
          : undefined;
      this.pending.set(id, {
        resolve: (v) => {
          if (timer) clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          if (timer) clearTimeout(timer);
          reject(e);
        },
      });
      this.proc!.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
}
