import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/*
 * 远程协助：对话里输入客户的编号（RustDesk ID），就在这台电脑上拉起 RustDesk 连过去，
 * 同时告诉对话里的 AI「已连上哪台客户机、用 remote-ops 的 run_command 操作它」。
 *
 * 客户机、中继服务器、命令通道都由 remote-ops 项目（~/projects/remote-ops）提供：
 * 这里只读它的配置（~/.config/remote-ops/env 里的 RO_SERVER / RO_ADMIN_KEY），向它的服务器查在线机器。
 * RustDesk 的无人值守密码只在本机拉起 RustDesk 时用，不返回给网页/手机，也不写进发给 AI 的消息。
 */

/**
 * 能用「远程协助」的对话类型：这些 agent 都已经接入了 remote-ops 的 MCP 工具，能调用 run_command：
 * claude / codex / agy（remote-ops setup-ai 或 `agy mcp add`）、harness（DeepSeek，写在 ~/.dsh/cordis.patch.yml）、
 * agyDesktop（桌面版，走同一份 agy 的 MCP 配置）。
 * shell 不行：发过去的文字会被当成命令敲进终端；pi 没确认过。
 * 网页端 RemoteAssistButton.tsx 的 canRemoteAssist、手机端 remote_assist_page.dart 的 _remoteKinds 需与此保持一致。
 */
export const REMOTE_ASSIST_KINDS: readonly string[] = ["claude", "codex", "harness", "agy", "agyDesktop"];

/** 与 service.ts 的 httpError 相同（那边反过来引用本文件，这里自带一份避免循环引用）。 */
function httpError(statusCode: number, message: string): Error {
  return Object.assign(new Error(message), { statusCode });
}

export interface Machine {
  id: string;
  name: string;
  os: string;
  host?: string;
  rustdesk_id?: string;
  rustdesk_pw?: string;
  last_seen?: string;
}

export interface RemoteAssistConfig {
  server: string;
  adminKey: string;
  /** 网页客户端入口（部署在 remote-ops 服务器上，路径里带随机串），手机页面嵌它来显示画面；没配置就不提供 */
  viewerUrl?: string;
}

export interface ConnectResult {
  machine: { name: string; os: string; rustdeskId: string };
  /** RustDesk 窗口是否已在本机拉起（没装 RustDesk 或没有图形环境时为 false，AI 终端通道仍可用） */
  launched: boolean;
  /** 发给对话里 AI 的说明 */
  prompt: string;
  /** 请求了 viewer 才有：手机页面嵌入的网页客户端链接，以及要自动填的无人值守密码（只给已登录的 App，不进 AI 的消息） */
  viewer?: { url: string; password: string };
}

export interface ConnectOptions {
  /** 在这台电脑上拉起 RustDesk 窗口，默认 true；手机页面用网页客户端显示画面，传 false */
  launch?: boolean;
  /** 同时返回网页客户端的链接和密码 */
  viewer?: boolean;
}

export interface RemoteAssistDeps {
  config: () => RemoteAssistConfig | null;
  fetch: typeof fetch;
  /** 在本机拉起 RustDesk 连接；返回是否成功拉起 */
  launch: (rustdeskId: string, password: string | undefined) => Promise<boolean>;
}

/** 解析 `export K=V` / `K=V` 形式的 env 文件。 */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split("\n")) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
  }
  return out;
}

/** 环境变量优先，否则读 ~/.config/remote-ops/env；缺任何一项都返回 null。 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, read: (path: string) => string = (p) => readFileSync(p, "utf8")): RemoteAssistConfig | null {
  let file: Record<string, string> = {};
  try {
    file = parseEnvFile(read(join(env.HOME ?? homedir(), ".config", "remote-ops", "env")));
  } catch {
    // 没有配置文件：只看环境变量
  }
  const server = (env.RO_SERVER || file.RO_SERVER || "").replace(/\/+$/, "");
  const adminKey = env.RO_ADMIN_KEY || file.RO_ADMIN_KEY || "";
  const viewerUrl = env.RO_VIEWER_URL || file.RO_VIEWER_URL || "";
  return server && adminKey ? { server, adminKey, ...(viewerUrl ? { viewerUrl } : {}) } : null;
}

/** 按 RustDesk ID（忽略空格）、机器名（不分大小写）、remote-ops id 找在线机器；名字有歧义时当作没找到。 */
export function findMachine(list: Machine[], query: string): Machine | null {
  const q = query.trim();
  if (!q) return null;
  const digits = q.replace(/\s+/g, "");
  const byRustdesk = list.filter((m) => m.rustdesk_id && m.rustdesk_id === digits);
  if (byRustdesk.length === 1) return byRustdesk[0]!;
  const byId = list.filter((m) => m.id === q);
  if (byId.length === 1) return byId[0]!;
  const byName = list.filter((m) => m.name.toLowerCase() === q.toLowerCase());
  return byName.length === 1 ? byName[0]! : null;
}

export function assistPrompt(m: Machine): string {
  const shell = /windows/i.test(m.os) ? "Windows 用 PowerShell 语法" : "Linux 用 sh 语法";
  return [
    `【远程协助】已连接客户机「${m.name}」（${m.os}，远程编号 ${m.rustdesk_id ?? "未知"}）。你有两套工具可以操作它，machine 都填 "${m.name}"：`,
    `1. remote-ops 的 run_command：在客户机上执行命令（${shell}）。能用命令解决的事优先用它，更快更稳。`,
    "2. remote-screen 的 remote_screenshot / remote_click / remote_type / remote_key / remote_scroll / remote_drag：真正操作客户机的图形界面。" +
      "先 remote_screenshot 看屏幕，用截图上的坐标点击；每次点击前都要看最新截图，不要用旧坐标；" +
      "客户机画面有一两秒延迟，窗口没出现就再截一次图，不要重复点击。",
    "先用 run_command 执行 whoami 确认通道可用，然后简短告诉我结果，等我下一步指示。不要擅自做修改性操作。",
  ].join("\n");
}

/** 默认的拉起方式：本机 `rustdesk --connect <id> --password <pw>`（agentd 进程带着图形环境变量）。 */
export function launchRustdesk(rustdeskId: string, password: string | undefined): Promise<boolean> {
  return new Promise((resolve) => {
    const args = ["--connect", rustdeskId, ...(password ? ["--password", password] : [])];
    try {
      const child = spawn("rustdesk", args, { detached: true, stdio: "ignore" });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

export class RemoteAssist {
  private readonly deps: RemoteAssistDeps;

  constructor(deps?: RemoteAssistDeps) {
    this.deps = deps ?? { config: () => loadConfig(), fetch: (...a) => fetch(...a), launch: launchRustdesk };
  }

  /** 在线的客户机（不含密码），项目里「绑定机器」时选。 */
  async list(): Promise<{ id: string; name: string; os: string; rustdeskId?: string }[]> {
    const cfg = this.deps.config();
    if (!cfg) throw httpError(503, "远程协助未配置（缺少 ~/.config/remote-ops/env 里的 RO_SERVER / RO_ADMIN_KEY）");
    try {
      const res = await this.deps.fetch(`${cfg.server}/api/agents`, { headers: { authorization: `Bearer ${cfg.adminKey}` }, signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw httpError(502, `远程协助服务器返回 ${res.status}`);
      const list = (await res.json()) as Machine[];
      return list.map((m) => ({ id: m.id, name: m.name, os: m.os, ...(m.rustdesk_id ? { rustdeskId: m.rustdesk_id } : {}) }));
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode) throw err;
      throw httpError(502, `连不上远程协助服务器：${(err as Error).message}`);
    }
  }

  async connect(target: string, opts: ConnectOptions = {}): Promise<ConnectResult> {
    const query = target.trim();
    if (!query) throw httpError(400, "请输入客户的编号");
    if (query.length > 64) throw httpError(400, "编号太长");
    const cfg = this.deps.config();
    if (!cfg) throw httpError(503, "远程协助未配置（缺少 ~/.config/remote-ops/env 里的 RO_SERVER / RO_ADMIN_KEY）");

    let list: Machine[];
    try {
      const res = await this.deps.fetch(`${cfg.server}/api/agents`, {
        headers: { authorization: `Bearer ${cfg.adminKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw httpError(502, `远程协助服务器返回 ${res.status}`);
      list = (await res.json()) as Machine[];
    } catch (err) {
      if ((err as { statusCode?: number }).statusCode) throw err;
      throw httpError(502, `连不上远程协助服务器：${(err as Error).message}`);
    }

    const m = findMachine(list, query);
    if (!m) throw httpError(404, `没有找到在线的客户机「${query}」。请确认客户已安装并开机联网`);
    if (!m.rustdesk_id) throw httpError(409, `客户机「${m.name}」已在线，但还没上报远程编号，请稍后再试`);

    let viewer: ConnectResult["viewer"];
    if (opts.viewer) {
      if (!cfg.viewerUrl) throw httpError(503, "远程协助的网页客户端未配置（缺少 RO_VIEWER_URL）");
      if (!m.rustdesk_pw) throw httpError(409, `客户机「${m.name}」没有上报无人值守密码，无法自动登录远程桌面`);
      viewer = { url: `${cfg.viewerUrl}?peer=${encodeURIComponent(m.rustdesk_id)}`, password: m.rustdesk_pw };
    }
    const launched = opts.launch === false ? false : await this.deps.launch(m.rustdesk_id, m.rustdesk_pw || undefined);
    return { machine: { name: m.name, os: m.os, rustdeskId: m.rustdesk_id }, launched, prompt: assistPrompt(m), ...(viewer ? { viewer } : {}) };
  }
}
