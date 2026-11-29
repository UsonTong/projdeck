import { execFile, execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { unlink } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import compress from "@fastify/compress";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import type {
  CreateProjectBody,
  DeviceView,
  KeysBody,
  PromptBody,
  SessionKind,
  Settings,
  StartSessionBody,
  UpdateProjectBody,
} from "@projdeck/shared";
import { ACCESS_KEY_COOKIE, AGENT_COOKIE, AccessKey, AgentKeys, LoginLimiter, SESSION_COOKIE, SESSION_TTL_MS, SessionStore, verifyPassword } from "./auth.ts";
import type { Config } from "./config.ts";
import type { HerdrClient } from "./herdr/client.ts";
import {
  deleteEntry,
  type FileDownload,
  listDir,
  makeDir,
  MAX_FILE_BYTES,
  openForDownload,
  readForEdit,
  readText,
  renameEntry,
  saveToDir,
  writeText,
} from "./files.ts";
import { DesktopFocus } from "./desktopFocus.ts";
import type { PushService } from "./push.ts";
import { loadGhosttyTheme, watchGhosttyTheme } from "./ghosttyTheme.ts";
import { LiveHub } from "./live.ts";
import { HerdrClientBridge } from "./herdrClient.ts";
import { TerminalBridge } from "./terminal.ts";
import { httpError, type ProjdeckService } from "./service.ts";
import { MAX_UPLOAD_BYTES, saveUpload, SHARED_UPLOAD_ROOT } from "./uploads.ts";
import { AdbRelay, parseReport } from "./adbRelay.ts";
import { RemoteAssist } from "./remoteAssist.ts";
import { CcSwitch } from "./ccswitch.ts";
import { NotifyStream } from "./notifyStream.ts";
import { ChatRoomRelay } from "./chatroom.ts";
import { ChatRoomProjects, chatAgentCommand, chatAgentEnv } from "./chatRooms.ts";
import { CcSwitchBridge, type CcSwitchEvent } from "./ccswitchBridge.ts";
import { readUsage } from "./ccswitchUsage.ts";
import { registerHarnessWeb } from "./harness/webProxy.ts";
import { PresentStore } from "./present.ts";
import { createReadStream } from "node:fs";

/** 解析 Origin 头的 host；格式异常（如 "null"）时返回 null，按跨站处理。 */
function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

/** systemd-run 的路径；没有就是 null（见 chatAgentCommand）。 */
function systemdRunPath(): string | null {
  return ["/usr/bin/systemd-run", "/bin/systemd-run"].find((p) => existsSync(p)) ?? null;
}

const webDist = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "web", "dist");

/** 解析 Range 头。返回区间、null（无 / 不理解，按整文件 200）、或 "invalid"（越界，回 416）。 */
function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | "invalid" {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null; // 多段或无法理解的 Range：退回整文件
  const hasStart = m[1] !== "";
  const hasEnd = m[2] !== "";
  if (!hasStart && !hasEnd) return "invalid";
  if (size === 0) return "invalid";
  let start = hasStart ? Number(m[1]) : NaN;
  let end = hasEnd ? Number(m[2]) : NaN;
  if (!hasStart) {
    // bytes=-N：最后 N 字节
    start = Math.max(0, size - end);
    end = size - 1;
  } else if (!hasEnd) {
    end = size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start < 0 || end >= size) return "invalid";
  return { start, end };
}

/**
 * 发送单个文件，支持 HTTP Range（断点续传、音视频拖动）与条件请求（ETag / If-Modified-Since → 304）。
 * 调用方须在此之前设置好 Content-Type、Content-Disposition 以及（raw 预览）CSP sandbox + nosniff，
 * 这些安全头在 200 / 206 / 304 三条路径上都会随响应发出。本函数只负责校验器、缓存与区间头。
 */
function serveFile(req: FastifyRequest, reply: FastifyReply, f: FileDownload, cacheControl: string) {
  const etag = `W/"${f.size.toString(16)}-${Math.floor(f.mtimeMs).toString(16)}"`;
  const lastModified = new Date(f.mtimeMs).toUTCString();
  void reply.header("ETag", etag).header("Last-Modified", lastModified).header("Cache-Control", cacheControl).header("Accept-Ranges", "bytes");

  const inm = req.headers["if-none-match"];
  const ims = req.headers["if-modified-since"];
  const notModified =
    (inm !== undefined && inm === etag) ||
    (inm === undefined && ims !== undefined && Number.isFinite(Date.parse(ims)) && Math.floor(f.mtimeMs / 1000) * 1000 <= Date.parse(ims));
  if (notModified) return reply.code(304).send();

  const range = parseRange(req.headers.range, f.size);
  if (range === "invalid") return reply.code(416).header("Content-Range", `bytes */${f.size}`).send();
  if (range) {
    void reply.code(206).header("Content-Range", `bytes ${range.start}-${range.end}/${f.size}`).header("Content-Length", range.end - range.start + 1);
    return reply.send(createReadStream(f.path, { start: range.start, end: range.end }));
  }
  void reply.header("Content-Length", f.size);
  return reply.send(createReadStream(f.path));
}

export async function buildServer(config: Config, service: ProjdeckService, herdr: HerdrClient, push: PushService, notifyStream = new NotifyStream()) {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL ?? "info" },
    // 生产环境经服务器 Caddy → SSH 隧道 → 本机，真实 IP 在 X-Forwarded-For 中
    trustProxy: "127.0.0.1",
    bodyLimit: 1024 * 1024,
  });
  const sessions = new SessionStore();
  const accessKey = new AccessKey(config.accessKeyFile);
  // 被控端密钥只能连 /ws/adb，不算「已登录」，访问不了其他接口
  const agentKeys = new AgentKeys();
  if (accessKey.enabled) app.log.info("已启用访问 key：带有效 key 的请求无需密码");
  const limiter = new LoginLimiter();
  const live = new LiveHub(service, herdr);
  const present = new PresentStore();
  app.addHook("onClose", async () => service.harness.close());
  if (service.agyDesktop) {
    service.agyDesktop.onChange = () => live.scheduleOverview();
    service.agyDesktop.probeAsync();
    app.addHook("onClose", async () => service.agyDesktop.close());
  }
  service.onSeen = () => live.scheduleOverview();
  const stopThemeWatch = watchGhosttyTheme(() => live.broadcast({ type: "theme" }));
  app.addHook("onClose", async () => stopThemeWatch());
  // 电脑上 Ghostty 是否被切到前台（终端尺寸「自动」模式用）
  const desktopFocus = new DesktopFocus();
  desktopFocus.start();
  app.addHook("onClose", async () => desktopFocus.stop());
  const terminals = new TerminalBridge(config, service, desktopFocus);
  app.addHook("onClose", async () => terminals.closeAll());
  const herdrClients = new HerdrClientBridge(config);
  app.addHook("onClose", async () => herdrClients.closeAll());

  await app.register(cookie);
  // 响应压缩：目录列表、文本预览、编辑内容等 JSON/文本经 SSH 隧道传输时省 70-85% 字节。
  // 默认只压 mime-db 标记可压缩的类型：图片 / tar.gz / 已预压缩的静态资源自动跳过；
  // SSE（reply.hijack）与 WebSocket 不走 reply 生命周期，不受影响。
  // 文件下载 / raw 预览走流式 + Range，单独用 { config: { compress: false } } 退出（见下方路由）。
  await app.register(compress, { global: true, threshold: 1024, encodings: ["br", "gzip", "deflate"] });
  await app.register(multipart, { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
  await app.register(websocket, { options: { perMessageDeflate: true, maxPayload: 64 * 1024 } });

  app.setErrorHandler((err: Error & { statusCode?: number }, req, reply) => {
    const status = err.statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    void reply.status(status).send({ error: err.message });
  });

  // 已登录 = 有效的密码登录会话，或有效的访问 key（公网入口）
  const authed = (req: FastifyRequest) =>
    sessions.valid(req.cookies[SESSION_COOKIE]) || accessKey.valid(req.cookies[ACCESS_KEY_COOKIE]);

  // 除登录外所有 /api 与 /ws 都需要登录
  app.addHook("onRequest", async (req, reply) => {
    const url = req.url.split("?")[0]!;
    const harnessWeb = url === "/harness" || url.startsWith("/harness/");
    const isWs = url === "/ws" || url === "/ws/term" || url === "/ws/herdr" || url === "/ws/adb" || (harnessWeb && req.headers.upgrade?.toLowerCase() === "websocket");
    if (!url.startsWith("/api/") && !isWs && !harnessWeb) return;
    if (url === "/api/auth/login" || url === "/api/auth/status") return;
    // 被控端只允许连转发通道；它的密钥对别的接口一概无效
    const agentOnly = url === "/ws/adb" && agentKeys.valid(req.cookies[AGENT_COOKIE]);
    if (!authed(req) && !agentOnly) return reply.status(401).send({ error: "未登录" });
    // WebSocket 与写操作校验 Origin，防止跨站请求
    if (isWs || req.method !== "GET") {
      const origin = req.headers.origin;
      if (origin && originHost(origin) !== req.headers.host) return reply.status(403).send({ error: "来源不被允许" });
    }
  });

  const harnessWebProxy = await registerHarnessWeb(app, service.harness);

  // Agent 主动展示资源：本机 CLI 调用，推送到所有网页/手机
  app.post<{ Body: { path?: string; title?: string } }>("/api/present", async (req) => {
    const item = present.add(String(req.body?.path ?? ""), req.body?.title, service.presentRoots());
    live.broadcast({ type: "present", resource: item });
    return item;
  });
  app.get("/api/present", async () => ({ items: present.list() }));
  app.get<{ Params: { id: string } }>("/api/present/:id", async (req, reply) => {
    const entry = present.get(req.params.id);
    if (!entry) throw httpError(404, "资源不存在");
    void reply.header("Content-Type", entry.item.mime).header("Cache-Control", "private, no-store");
    return reply.send(createReadStream(entry.path));
  });

  // ---- 认证 ----

  app.get("/api/auth/status", async (req) => ({ authenticated: authed(req), configured: config.passwordHash !== null }));

  app.post<{ Body: { password?: string } }>("/api/auth/login", async (req, reply) => {
    if (limiter.blocked(req.ip)) throw httpError(429, "尝试次数过多，请 15 分钟后再试");
    if (!(await verifyPassword(req.body?.password ?? "", config.passwordHash))) {
      limiter.fail(req.ip);
      throw httpError(401, config.passwordHash ? "密码错误" : "尚未设置密码，请在本机运行 pnpm cli set-password");
    }
    limiter.reset(req.ip);
    const token = sessions.create(req.headers["user-agent"] ?? "");
    void reply.setCookie(SESSION_COOKIE, token, {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      secure: req.protocol === "https",
      maxAge: SESSION_TTL_MS / 1000,
    });
    return { ok: true };
  });

  app.post("/api/auth/logout", async (req, reply) => {
    sessions.revoke(req.cookies[SESSION_COOKIE]);
    void reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.post("/api/auth/revoke-all", async (_req, reply) => {
    sessions.revokeAll();
    void reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  // ---- 总览与项目 ----

  app.get("/api/overview", async () => service.overview());
  app.get("/api/terminal-theme", async () => loadGhosttyTheme());

  // CC Switch：检测到安装了就可以在网页上看用量、切换各应用的供应商（全局，之后新开的会话生效）
  const ccswitch = new CcSwitch(undefined, config.ccswitchInspector);
  const bridge = new CcSwitchBridge(config.ccswitchInspector);
  // 网页上的 CC Switch 原版界面：编译好的前端（deploy/ccswitch-ui/build.sh），加载前注入 ccswitchShim.js
  const uiRoot = join(homedir(), ".cache", "projdeck", "cc-switch-ui");
  const uiDir = () => {
    const installed = (() => {
      try {
        return execFileSync("rpm", ["-q", "--qf", "%{VERSION}", "cc-switch"], { encoding: "utf8" }).trim();
      } catch {
        return null;
      }
    })();
    if (installed && existsSync(join(uiRoot, installed, "index.html"))) return { dir: join(uiRoot, installed), version: installed, exact: true };
    const any = existsSync(uiRoot) ? readdirSync(uiRoot).filter((v) => existsSync(join(uiRoot, v, "index.html"))).sort().pop() : undefined;
    return any ? { dir: join(uiRoot, any), version: any, exact: false } : null;
  };
  app.get("/api/ccswitch/bridge", async () => {
    const ui = uiDir();
    return { available: await bridge.available(), ui: ui ? { version: ui.version, exact: ui.exact } : null };
  });
  app.post("/api/ccswitch/bridge/enable", async () => {
    await ccswitch.enableBridge();
    for (let i = 0; i < 40; i++) {
      if (await bridge.available()) return { available: true };
      await new Promise((r) => setTimeout(r, 500));
    }
    throw httpError(504, "CC Switch 重启后调试端口没有出现");
  });
  // 会在电脑屏幕上弹出窗口、或者控制它的窗口和进程的命令，网页不能转发（界面里的替身已经拦下，这里再挡一次）
  const desktopOnly = /^(plugin:(window|webview|process|dialog|opener|updater)\||open_file_dialog$|open_zip_file_dialog$|save_file_dialog$|pick_directory$|open_app_config_folder$|open_config_folder$|open_cc_switch_skills_dir$|open_workspace_directory$|reveal_|launch_session_terminal$|open_provider_terminal$|launch_hermes_dashboard$|open_hermes_web_ui$|restart_app$|install_update_and_restart$|open_portable_update_download$|set_window_theme$|tray_panel_)/;
  app.post<{ Body: { cmd?: string; args?: unknown } }>("/api/ccswitch/invoke", { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const cmd = String(req.body?.cmd ?? "");
    if (!/^[\w:|-]+$/.test(cmd)) throw httpError(400, "命令无效");
    if (desktopOnly.test(cmd)) throw httpError(403, "这个操作要在电脑上的 CC Switch 里做");
    return { result: (await bridge.invoke(cmd, req.body?.args ?? {})) ?? null };
  });
  // CC Switch 推给界面的事件（Server-Sent Events）
  app.get<{ Querystring: { e?: string } }>("/api/ccswitch/events", async (req, reply) => {
    const names = new Set((req.query.e ?? "").split(",").filter(Boolean));
    await Promise.all([...names].map((n) => bridge.listen(n).catch(() => undefined)));
    reply.hijack();
    reply.raw.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no", connection: "keep-alive" });
    const onEvent = (e: CcSwitchEvent) => names.has(e.event) && reply.raw.write(`data: ${JSON.stringify(e)}\n\n`);
    bridge.on("event", onEvent);
    const ping = setInterval(() => reply.raw.write(": ping\n\n"), 25_000);
    req.raw.on("close", () => {
      bridge.off("event", onEvent);
      clearInterval(ping);
    });
  });
  const shim = readFileSync(new URL("./ccswitchShim.js", import.meta.url), "utf8");
  app.get("/ccswitch-ui/projdeck-shim.js", async (_req, reply) => reply.type("text/javascript").header("cache-control", "no-cache").send(shim));
  app.get("/ccswitch-ui/", async (_req, reply) => {
    const ui = uiDir();
    if (!ui) throw httpError(404, "还没有编译 CC Switch 的界面，请运行 deploy/ccswitch-ui/build.sh");
    const html = readFileSync(join(ui.dir, "index.html"), "utf8").replace("<head>", '<head>\n    <script src="./projdeck-shim.js"></script>');
    return reply.type("text/html").header("cache-control", "no-cache").send(html);
  });
  app.get<{ Params: { "*": string } }>("/ccswitch-ui/assets/*", async (req, reply) => {
    const ui = uiDir();
    const name = req.params["*"];
    if (!ui || name.includes("..")) throw httpError(404, "文件不存在");
    return reply.sendFile(name, join(ui.dir, "assets"), { maxAge: 31_536_000_000, immutable: true });
  });
  app.get("/api/ccswitch", async () => ccswitch.status());
  app.get<{ Querystring: { range?: string; app?: string } }>("/api/ccswitch/usage", async (req) => {
    if (!ccswitch.installed()) throw httpError(404, "没有检测到 CC Switch");
    const range = (["today", "7d", "30d", "all"] as const).find((r) => r === req.query.range) ?? "7d";
    return readUsage(ccswitch.dbFile, range, req.query.app || null);
  });
  app.post<{ Body: { app: string; id: string } }>("/api/ccswitch/switch", async (req) => {
    const r = await ccswitch.switchProvider(String(req.body?.app ?? ""), String(req.body?.id ?? ""));
    return { ...(await ccswitch.status()), launched: r.launched };
  });

  // herdr 没在运行（电脑重启后还没开、或被关掉了）时从网页启动。服务端由 systemd 托管，见 deploy/herdr-server.service
  app.post("/api/herdr/start", async () => {
    if (herdr.online) return { ok: true };
    try {
      await promisify(execFile)("systemctl", ["--user", "start", config.herdrUnit], { timeout: 15_000 });
    } catch (err) {
      const stderr = String((err as { stderr?: string }).stderr ?? "");
      throw httpError(
        500,
        /not (found|loaded)/i.test(stderr)
          ? `没有安装 ${config.herdrUnit}，见 deploy/herdr-server.service`
          : `启动失败：${stderr.trim() || (err as Error).message}`,
      );
    }
    herdr.reconnectNow();
    for (let i = 0; i < 20 && !herdr.online; i++) await new Promise((r) => setTimeout(r, 250));
    if (!herdr.online) throw httpError(502, "herdr 已启动，但暂时连不上，请稍后再看");
    return { ok: true };
  });

  app.patch<{ Body: Partial<Settings> }>("/api/settings", async (req) => {
    const settings = service.updateSettings(req.body ?? {});
    live.scheduleOverview();
    return settings;
  });
  app.get("/api/projects/suggestions", async () => service.suggestions());
  app.get<{ Querystring: { path?: string } }>("/api/folders", async (req) => service.listFolders(req.query.path ?? "~"));

  app.post<{ Body: CreateProjectBody }>("/api/projects", async (req) => {
    const body = req.body;
    const project = "path" in body ? service.importProject(body.path, body.name, body.description) : service.createProject(body.name, body.git ?? true, body.description);
    live.scheduleOverview();
    return project;
  });

  // ---- 推送通知（手机上的完成 / 需处理提醒，见 notifier.ts）----
  type PushBody = { Body: { endpoint?: string; keys?: { p256dh?: string; auth?: string }; label?: string } };
  app.get("/api/push/key", async () => ({ publicKey: push.publicKey }));
  app.post<PushBody>("/api/push/status", async (req) => ({ subscribed: push.has(String(req.body?.endpoint ?? "")) }));
  app.post<PushBody>("/api/push/subscribe", async (req) => {
    const { endpoint, keys, label } = req.body ?? {};
    if (!endpoint?.startsWith("https://") || !keys?.p256dh || !keys.auth) throw httpError(400, "订阅信息无效");
    push.subscribe({ endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth }, label: String(label ?? "").slice(0, 80) });
    return { ok: true };
  });
  app.post<PushBody>("/api/push/unsubscribe", async (req) => {
    push.unsubscribe(String(req.body?.endpoint ?? ""));
    return { ok: true };
  });
  app.post<PushBody>("/api/push/test", async (req) => {
    const delivered = await push.send(
      { title: "projdeck 通知测试", body: "能看到这条，说明这台设备会收到完成 / 需处理的提醒。", url: "/" },
      String(req.body?.endpoint ?? ""),
    );
    if (!delivered) throw httpError(502, "推送服务没有接受这条通知，请重新开启通知");
    return { ok: true };
  });

  // 安卓 App 的安装包（packages/mobile/release.sh 发布），手机在网页设置里下载安装
  const appDir = join(homedir(), ".cache", "projdeck", "android");
  app.get("/api/app", async () => {
    try {
      return JSON.parse(readFileSync(join(appDir, "version.json"), "utf8")) as { version: string; size: number; builtAt: string };
    } catch {
      return null;
    }
  });
  app.get("/app/projdeck.apk", { config: { compress: false } }, async (_req, reply) => {
    if (!existsSync(join(appDir, "projdeck.apk"))) throw httpError(404, "还没有发布安卓 App");
    void reply.header("Content-Type", "application/vnd.android.package-archive").header("Content-Disposition", 'attachment; filename="projdeck.apk"');
    return reply.sendFile("projdeck.apk", appDir, { maxAge: 0, cacheControl: false });
  });
  // 独立的「被控端」App（packages/agent）：只负责被远程控制，不含 projdeck 的界面
  app.get("/app/projdeck-agent.json", async (_req, reply) => {
    if (!existsSync(join(appDir, "projdeck-agent.json"))) throw httpError(404, "还没有发布被控端 App");
    void reply.header("Cache-Control", "no-store");
    return reply.send(readFileSync(join(appDir, "projdeck-agent.json"), "utf8"));
  });
  app.get("/app/projdeck-agent.apk", { config: { compress: false } }, async (_req, reply) => {
    if (!existsSync(join(appDir, "projdeck-agent.apk"))) throw httpError(404, "还没有发布被控端 App");
    void reply.header("Content-Type", "application/vnd.android.package-archive").header("Content-Disposition", 'attachment; filename="projdeck-agent.apk"');
    return reply.sendFile("projdeck-agent.apk", appDir, { maxAge: 0, cacheControl: false });
  });

  // 远程 adb：手机 App 连上 /ws/adb，电脑上 adb 连 127.0.0.1:<adbRelayPort>（见 adbRelay.ts、docs/REMOTE_ADB.md）
  const remoteAssist = new RemoteAssist();
  const adbRelay = new AdbRelay(config.adbRelayPort, "127.0.0.1", (m) => app.log.info(m));
  app.addHook("onClose", async () => adbRelay.stop());
  app.get("/api/adb", async () => ({ ...adbRelay.status(), command: `adb connect 127.0.0.1:${config.adbRelayPort}` }));
  // 被控端密钥：生成后只在生成时显示一次；一台设备一把，可以单独吊销
  app.get("/api/agents", async () => ({ keys: agentKeys.list() }));
  app.post<{ Body: { name?: string } }>("/api/agents", async (req) => agentKeys.issue(String(req.body?.name ?? "")));
  app.delete<{ Params: { id: string } }>("/api/agents/:id", async (req, reply) => {
    if (!agentKeys.revoke(req.params.id)) throw httpError(404, "没有这把密钥");
    return reply.status(204).send();
  });

  app.get("/api/devices", async (): Promise<{ devices: DeviceView[] }> => {
    const d = adbRelay.device();
    if (!d) return { devices: [] };
    const st = adbRelay.status();
    const { id, model, brand, os, ...rest } = d.report;
    return {
      devices: [
        {
          ...rest,
          id,
          kind: "android",
          name: [brand, model].filter(Boolean).join(" "),
          model,
          brand,
          os,
          online: d.online,
          since: d.since,
          lastSeen: d.lastSeen,
          adb: d.online ? { command: `adb connect 127.0.0.1:${config.adbRelayPort}`, connections: st.connections } : null,
        },
      ],
    };
  });
  // AI 聊天室（agentchattr）的中转，见 chatroom.ts；和其他接口一样要求已登录
  const chatRoom = new ChatRoomRelay(config.chatroomUrl, (m) => app.log.info(m));
  app.get("/ws/chat", { websocket: true }, (socket, req) => chatRoom.attach(socket, String(req.headers["user-agent"] ?? "")));

  // 聊天室属于哪个项目（没记录的是临时的）；房间本身的增删改名在聊天室里，这里只记归属
  const roomProjects = new ChatRoomProjects();
  // 房间归属或用途变了：把受影响项目的 PROJECT.md「聊天室」块更新一下
  const syncRooms = (projectId: string | null) => {
    if (!projectId) return;
    try {
      service.syncProjectBlocks(service.getProjectForDoc(projectId), roomProjects.roomsOf(projectId));
    } catch {
      // 项目已经不存在就算了
    }
  };
  app.get("/api/chat/rooms", async () => roomProjects.all());
  app.put<{ Params: { name: string }; Body: { projectId?: string | null } }>("/api/chat/rooms/:name/project", async (req) => {
    const projectId = req.body?.projectId ?? null;
    if (projectId) service.assertProjectExists(projectId);
    const before = roomProjects.projectOf(req.params.name);
    roomProjects.set(req.params.name, projectId);
    syncRooms(before);
    syncRooms(projectId);
    return { ok: true };
  });
  app.put<{ Params: { name: string }; Body: { purpose?: string } }>("/api/chat/rooms/:name/purpose", async (req) => {
    roomProjects.setPurpose(req.params.name, String(req.body?.purpose ?? ""));
    syncRooms(roomProjects.projectOf(req.params.name));
    return { ok: true };
  });
  app.post<{ Params: { name: string }; Body: { to?: string } }>("/api/chat/rooms/:name/renamed", async (req) => {
    roomProjects.rename(req.params.name, String(req.body?.to ?? ""));
    syncRooms(roomProjects.projectOf(String(req.body?.to ?? "")));
    return { ok: true };
  });
  app.delete<{ Params: { name: string } }>("/api/chat/rooms/:name", async (req) => {
    const before = roomProjects.projectOf(req.params.name);
    roomProjects.forget(req.params.name);
    syncRooms(before);
    return { ok: true };
  });

  // 在线的客户机（不含密码），项目里绑定机器时选
  app.get("/api/remote/machines", async () => ({ machines: await remoteAssist.list() }));

  /** 能在聊天室里新建的 agent 类型。agy / deepseek 经 projdeck 转发，各自占一个 projdeck 会话。 */
  const CHAT_AGENT_BASES = new Set(["claude", "codex", "agy", "deepseek", "session"]);

  // 在聊天室里新建一个 agent 实例（claude / codex / agy / deepseek），可以顺便起个名字。
  // 实际启动交给 agentchattr 的 start_agent.sh：它在 herdr 里开面板、注册、再改名。
  // base 为 session 时是「把已经存在的会话拉进聊天室」：带上那个会话的 id（pane），聊天室的消息转发给它。
  app.post<{ Body: { base?: string; name?: string; pane?: string; project?: string } }>("/api/chat/agents", async (req, reply) => {
    const base = String(req.body?.base ?? "");
    if (!CHAT_AGENT_BASES.has(base)) throw httpError(400, `不支持的 agent 类型：${base}`);
    const name = String(req.body?.name ?? "").trim().slice(0, 20);
    const args = [base, name];
    if (base === "session") {
      const pane = String(req.body?.pane ?? "");
      await service.assertChatAttachable(pane);
      if (!name) throw httpError(400, "请给它起个名字，聊天室里要用这个名字 @ 它");
      args.push(pane);
    }
    if (!existsSync(config.chatroomAgentsScript)) throw httpError(409, "找不到聊天室的启动脚本 start_agent.sh");
    // 从属于某个项目的聊天室里新建：让新 agent 的会话落在这个项目里（拉已有会话不需要）
    const projectId = base === "session" ? "" : String(req.body?.project ?? "");
    if (projectId) service.assertProjectExists(projectId);
    const project = projectId ? service.getProjectForDoc(projectId) : null;
    const launch = chatAgentCommand(config.chatroomAgentsScript, args, systemdRunPath());
    const child = spawn(launch.command, launch.args, {
      detached: true,
      stdio: "ignore",
      cwd: dirname(config.chatroomAgentsScript),
      env: chatAgentEnv(process.env, project ? { id: project.id, path: project.path } : null),
    });
    child.unref();
    return reply.status(202).send({ ok: true });
  });

  app.get("/ws/adb", { websocket: true }, (socket) => {
    const link = adbRelay.attach({
      send: (f) => socket.send(f, { binary: true }),
      bufferedAmount: () => socket.bufferedAmount,
      close: () => socket.close(),
    });
    socket.on("message", (data: Buffer | Buffer[] | ArrayBuffer, isBinary: boolean) => {
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      if (isBinary) return link.receive(buf);
      // 文本消息是手机的自我介绍（JSON），见 DeviceReport
      try {
        const report = parseReport(JSON.parse(buf.toString("utf8")));
        if (report) link.report(report);
      } catch {
        // 格式不对就忽略
      }
    });
    socket.on("close", () => link.detach());
    socket.on("error", () => link.detach());
  });

  // 安卓 App 的通知连接（见 notifyStream.ts）
  app.get("/api/notify/stream", async (req, reply) => {
    reply.hijack();
    // App 重连时带上收到的最后一条通知的 id，断线期间的通知补发过来
    const last = req.headers["last-event-id"];
    notifyStream.add(reply.raw, typeof last === "string" ? last : null);
  });
  app.post("/api/notify/test", async () => {
    const n = notifyStream.send({ title: "projdeck 测试通知", body: "能看到这条，说明 App 的通知可以正常收到", tag: "test", url: "/#/", event: "test" }, false);
    if (!n) throw httpError(409, "App 的通知连接还没有建立");
    return { ok: true };
  });

  app.post<{ Body: { ids?: string[] } }>("/api/projects/order", async (req) => {
    service.reorderProjects((req.body?.ids ?? []).map(String));
    live.scheduleOverview();
    return { ok: true };
  });

  app.patch<{ Params: { id: string }; Body: UpdateProjectBody }>("/api/projects/:id", async (req) => {
    const project = service.updateProject(req.params.id, req.body);
    // 描述或机器变了：把聊天室的内容也一起补进 PROJECT.md（这几块托管内容要一致）
    if (req.body?.description !== undefined || req.body?.machines !== undefined) service.syncProjectBlocks(project, roomProjects.roomsOf(project.id));
    live.scheduleOverview();
    return project;
  });

  // 旧项目补档案：让 Claude 读项目、补全 PROJECT.md。不带 id 就是所有还没有描述的项目（一个一个开，后台进行）。
  app.post<{ Params: { id: string } }>("/api/projects/:id/backfill-docs", async (req) => service.backfillProjectDocs(req.params.id));
  app.post("/api/projects/backfill-docs", async (_req, reply) => {
    const ids = service.projectsWithoutDescription().map((p) => p.id);
    void (async () => {
      for (const id of ids) {
        try {
          await service.backfillProjectDocs(id);
        } catch (err) {
          app.log.warn(`补 ${id} 的 PROJECT.md 失败：${(err as Error).message}`);
        }
      }
      live.scheduleOverview();
    })();
    return reply.status(202).send({ started: ids });
  });

  // 任务：写在项目 PROJECT.md 的「任务记录」里（待办 / 已完成）
  app.post<{ Params: { id: string }; Body: { title?: string; note?: string } }>("/api/projects/:id/tasks", async (req) => {
    service.addProjectTask(req.params.id, String(req.body?.title ?? ""), req.body?.note);
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body: { title?: string; summary?: string } }>("/api/projects/:id/tasks/complete", async (req) => {
    service.completeProjectTask(req.params.id, String(req.body?.title ?? ""), req.body?.summary);
    return { ok: true };
  });
  app.post<{ Params: { id: string }; Body: { title?: string; kind?: string; note?: string } }>("/api/projects/:id/tasks/start", async (req) =>
    service.startProjectTask(req.params.id, String(req.body?.title ?? ""), String(req.body?.kind ?? "claude") as SessionKind, req.body?.note),
  );

  // 项目文件夹里的 PROJECT.md（简介、服务器、聊天室、任务记录）
  app.get<{ Params: { id: string } }>("/api/projects/:id/doc", async (req) => service.readProjectDoc(req.params.id));

  app.delete<{ Params: { id: string } }>("/api/projects/:id", async (req) => {
    service.removeProject(req.params.id);
    live.scheduleOverview();
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: StartSessionBody }>("/api/projects/:id/sessions", async (req) => {
    const result = await service.startSession(req.params.id, req.body.kind);
    live.scheduleOverview();
    return result;
  });

  // 未归属：在主目录里新开 agent / 终端（不属于任何项目）
  app.post<{ Body: StartSessionBody }>("/api/sessions", async (req) => {
    const result = await service.startUnassignedSession(req.body.kind);
    live.scheduleOverview();
    return result;
  });

  // 独立的 Harness 后端。启动链接含凭据，只通过请求体接收，不返回、不写请求 URL 日志。
  app.get("/api/harness/embed.js", async (_req, reply) => {
    return reply.type("text/javascript; charset=utf-8").header("Cache-Control", "private, no-store")
      .send(readFileSync(new URL("./harness/embed.js", import.meta.url), "utf8"));
  });
  app.get("/api/harness", async () => service.harness.status());
  app.put<{ Body: { connectionUrl?: string } }>("/api/harness", async (req) => {
    if (typeof req.body?.connectionUrl !== "string") throw httpError(400, "请粘贴本机 Harness 的启动链接");
    try {
      await service.configureHarness(req.body.connectionUrl);
    } finally {
      harnessWebProxy.reset();
      live.reconnectHarness();
    }
    return service.harness.status();
  });

  app.post("/api/agy-desktop/recheck", async () => {
    const status = (await service.agyDesktop?.recheck()) ?? { installed: false, acpReady: false };
    live.scheduleOverview();
    return status;
  });

  // ---- 会话 ----

  type PaneParams = { Params: { paneId: string } };

  app.get<PaneParams & { Querystring: { lines?: string } }>("/api/sessions/:paneId/output", async (req) => ({
    text: await service.output(req.params.paneId, req.query.lines ? Number(req.query.lines) : undefined),
  }));

  app.get<PaneParams & { Querystring: { cursor?: string } }>("/api/sessions/:paneId/transcript", async (req) =>
    service.transcript(req.params.paneId, req.query.cursor ? Number(req.query.cursor) : -1),
  );

  app.post<PaneParams & { Body: PromptBody }>("/api/sessions/:paneId/prompt", async (req) => {
    await service.prompt(req.params.paneId, req.body.text ?? "", req.body.files);
    live.scheduleOverview();
    return { ok: true };
  });

  // 远程协助：输入客户编号 → 本机拉起 RustDesk 连过去，并告诉这个对话里的 AI 用 remote-ops 操作该机器
  // 网页对话：默认在电脑上拉起 RustDesk 窗口；手机页面传 { launch: false, viewer: true }，改用网页客户端显示画面
  app.post<PaneParams & { Body: { target?: string; launch?: boolean; viewer?: boolean; announce?: boolean } }>("/api/sessions/:paneId/remote-assist", async (req) => {
    await service.assertRemoteAssistSession(req.params.paneId);
    const r = await remoteAssist.connect(req.body?.target ?? "", { launch: req.body?.launch, viewer: req.body?.viewer === true });
    // 网页刷新后只是重新取画面的登录信息，不用再告诉 AI 一遍
    if (req.body?.announce !== false) await service.prompt(req.params.paneId, r.prompt);
    live.scheduleOverview();
    return { machine: r.machine, launched: r.launched, ...(r.viewer ? { viewer: r.viewer } : {}) };
  });

  // 对话里 AI 产出的图片（工具结果里的截图等）。只回传 MediaStore 放行的位图类型
  app.get<{ Params: { paneId: string; id: string } }>("/api/sessions/:paneId/media/:id", async (req, reply) => {
    const m = await service.mediaFor(req.params.paneId, req.params.id);
    if (!m) return reply.status(404).send({ error: "图片已不在缓存里" });
    return reply
      .header("content-type", m.mime)
      .header("cache-control", "private, max-age=86400")
      .header("x-content-type-options", "nosniff")
      .send(m.data);
  });

  // 对话视图的实时状态：正在做什么、需要选择什么
  app.get<PaneParams>("/api/sessions/:paneId/commands", async (req) => ({ commands: await service.slashCommands(req.params.paneId) }));
  app.get<PaneParams & { Querystring: { probe?: string } }>("/api/sessions/:paneId/live", async (req) => service.liveState(req.params.paneId, req.query.probe === "1"));

  // 在对话视图里回答终端里的选择提示（权限确认、选择题）
  app.post<PaneParams & { Body: { picks?: number[]; fingerprint?: string } }>("/api/sessions/:paneId/choose", async (req) => {
    await service.choose(req.params.paneId, req.body?.picks ?? [], String(req.body?.fingerprint ?? ""));
    live.scheduleOverview();
    return { ok: true };
  });

  // 重启会话里的 agent 并接上原对话（换了 CC Switch 供应商后用）
  app.post<PaneParams & { Body: { force?: boolean } }>("/api/sessions/:paneId/restart", async (req) => {
    await service.restartSession(req.params.paneId, req.body?.force === true);
    live.scheduleOverview();
    return { ok: true };
  });

  app.post<PaneParams>("/api/sessions/:paneId/cancel", async (req) => {
    await service.cancel(req.params.paneId);
    live.scheduleOverview();
    return { ok: true };
  });

  app.post<PaneParams & { Body: KeysBody }>("/api/sessions/:paneId/keys", async (req) => {
    await service.keys(req.params.paneId, req.body.keys ?? []);
    return { ok: true };
  });

  app.post<PaneParams & { Body: { hidden: boolean } }>("/api/sessions/:paneId/hidden", async (req) => {
    await service.setHidden(req.params.paneId, req.body.hidden);
    live.scheduleOverview();
    return { ok: true };
  });

  app.post<PaneParams & { Body: { label?: string | null } }>("/api/sessions/:paneId/rename", async (req) => {
    await service.rename(req.params.paneId, req.body?.label ?? null);
    live.scheduleOverview();
    return { ok: true };
  });

  app.post<PaneParams & { Body: { beforePaneId?: string | null } }>("/api/sessions/:paneId/move-before", async (req) => {
    await service.moveBefore(req.params.paneId, req.body?.beforePaneId ?? null);
    live.scheduleOverview();
    return { ok: true };
  });

  app.post<PaneParams & { Body: { projectId: string } }>("/api/sessions/:paneId/project", async (req) => {
    await service.moveToProject(req.params.paneId, String(req.body?.projectId ?? ""));
    live.scheduleOverview();
    return { ok: true };
  });

  app.post<PaneParams>("/api/sessions/:paneId/archive", async (req) => {
    const item = await service.archive(req.params.paneId);
    live.scheduleOverview();
    return item;
  });

  app.post<PaneParams>("/api/sessions/:paneId/close", async (req) => {
    await service.close(req.params.paneId);
    live.scheduleOverview();
    return { ok: true };
  });

  app.get<PaneParams>("/api/sessions/:paneId/codex-candidates", async (req) => service.codexCandidates(req.params.paneId));

  app.post<PaneParams & { Body: { threadId: string | null } }>("/api/sessions/:paneId/codex-conversation", async (req) => {
    await service.setCodexConversation(req.params.paneId, req.body.threadId);
    live.scheduleOverview();
    return { ok: true };
  });

  // ---- 归档 ----

  app.post<{ Params: { id: string } }>("/api/archive/:id/restore", async (req) => {
    const result = await service.restore(req.params.id);
    live.scheduleOverview();
    return result;
  });

  app.delete<{ Params: { id: string } }>("/api/archive/:id", async (req) => {
    service.deleteArchive(req.params.id);
    live.scheduleOverview();
    return { ok: true };
  });

  // ---- 文件管理器（范围限定在项目目录内，见 files.ts） ----

  type FilesReq = { Params: { id: string }; Querystring: { path?: string; hidden?: string } };
  const rootOf = (req: { params: { id: string } }) => service.projectPath(req.params.id);
  /** RFC 5987：中文文件名下载。 */
  const disposition = (kind: "attachment" | "inline", name: string) =>
    `${kind}; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name)}`;

  app.get<FilesReq>("/api/projects/:id/files", async (req) => listDir(rootOf(req), req.query.path ?? "", req.query.hidden === "1"));

  // 流式 + Range，关闭压缩：octet-stream 在 mime-db 里标记可压缩，不关掉的话几乎所有二进制下载
  // 都会被白白 gzip（已压缩格式纯浪费 CPU）并丢掉 Content-Length / 进度条。
  app.get<FilesReq>("/api/projects/:id/files/download", { config: { compress: false } }, async (req, reply) => {
    const f = await openForDownload(rootOf(req), req.query.path ?? "");
    void reply.header("Content-Type", f.contentType).header("Content-Disposition", disposition("attachment", f.name));
    if (f.isDir) return reply.send(f.stream); // 文件夹：tar.gz 流，无 Range
    return serveFile(req, reply, f, "private, no-cache");
  });

  /**
   * 预览原文件：图片 / 音视频内联（加沙箱 CSP 防止 SVG / HTML 在本站域名下执行脚本），其余作为附件。
   * 支持 Range（音视频拖动进度）与 ETag/304（重复查看、网格缩略图与预览弹窗复用同一 URL 时零字节复用）。
   */
  app.get<FilesReq>("/api/projects/:id/files/raw", { config: { compress: false } }, async (req, reply) => {
    const f = await openForDownload(rootOf(req), req.query.path ?? "");
    if (f.isDir) throw httpError(400, "文件夹不能预览");
    const inline = /^(image\/(png|jpeg|gif|webp)|video\/|audio\/)/.test(f.contentType);
    void reply
      .header("Content-Type", inline ? f.contentType : "application/octet-stream")
      .header("Content-Disposition", disposition(inline ? "inline" : "attachment", f.name))
      .header("Content-Security-Policy", "default-src 'none'; sandbox")
      .header("X-Content-Type-Options", "nosniff");
    return serveFile(req, reply, f, "private, no-cache");
  });

  app.get<FilesReq>("/api/projects/:id/files/text", async (req) => {
    const r = await readText(rootOf(req), req.query.path ?? "");
    return r ?? { binary: true };
  });

  // 网页编辑器：读取完整内容与修改时间；保存时检查打开之后是否被改过（409 时由用户决定覆盖或重新加载）
  app.get<FilesReq>("/api/projects/:id/files/edit", async (req) => readForEdit(rootOf(req), req.query.path ?? ""));
  app.put<FilesReq & { Body: { path?: string; text?: string; baseMtimeMs?: number | null } }>(
    "/api/projects/:id/files/edit",
    { bodyLimit: 5 * 1024 * 1024 }, // 文件上限 2MB，JSON 转义后会变大
    async (req, reply) => {
      const { path = "", text, baseMtimeMs = null } = req.body ?? {};
      if (typeof text !== "string") throw httpError(400, "缺少文件内容");
      try {
        return await writeText(rootOf(req), path, text, typeof baseMtimeMs === "number" ? baseMtimeMs : null);
      } catch (e) {
        const conflict = e as { statusCode?: number; mtimeMs?: number; message: string };
        if (conflict.statusCode === 409) return reply.status(409).send({ error: conflict.message, mtimeMs: conflict.mtimeMs });
        throw e;
      }
    },
  );

  app.post<FilesReq>("/api/projects/:id/files/upload", async (req) => {
    const root = rootOf(req);
    const saved: { name: string; size: number }[] = [];
    for await (const part of req.files({ limits: { fileSize: MAX_FILE_BYTES, files: 100 } })) {
      const r = await saveToDir(root, req.query.path ?? "", part.filename || "file", part.file);
      if (part.file.truncated) {
        await deleteEntry(root, [req.query.path, r.name].filter(Boolean).join("/")).catch(() => {});
        throw httpError(413, `${part.filename} 超过 1GB`);
      }
      saved.push(r);
    }
    return saved;
  });

  app.post<{ Params: { id: string }; Body: { path?: string; name: string } }>("/api/projects/:id/files/mkdir", async (req) => {
    await makeDir(rootOf(req), req.body.path ?? "", req.body.name);
    return { ok: true };
  });

  app.post<{ Params: { id: string }; Body: { path: string; name: string } }>("/api/projects/:id/files/rename", async (req) => {
    await renameEntry(rootOf(req), req.body.path, req.body.name);
    return { ok: true };
  });

  app.delete<FilesReq>("/api/projects/:id/files", async (req) => {
    await deleteEntry(rootOf(req), req.query.path ?? "");
    return { ok: true };
  });

  // ---- 图片 ----

  // 按会话上传（终端里粘贴 / 拖入、对话输入框的附件）：属于项目时存到项目的 .uploads/，未归属时存到共享目录
  app.post<PaneParams>("/api/sessions/:paneId/uploads", async (req) => {
    const root = (await service.uploadRootOf(req.params.paneId)) ?? SHARED_UPLOAD_ROOT;
    const file = await req.file();
    if (!file) throw httpError(400, "没有收到文件");
    const result = await saveUpload(root, file.filename, file.mimetype, file.file);
    if (file.file.truncated) {
      await unlink(result.path).catch(() => {});
      throw httpError(413, "文件超过 1GB");
    }
    return result;
  });

  /** 预览图片：只允许读取项目内的文件，用于聊天气泡中的缩略图。 */
  app.get<{ Querystring: { path: string; project: string } }>("/api/file", async (req, reply) => {
    const { path, project } = req.query;
    // projectContains 对不存在的文件也返回 false，避免通过状态码探测项目外的文件是否存在
    if (!path || !project || !service.projectContains(project, path) || !/\.(png|jpe?g|webp|gif)$/i.test(path)) {
      throw httpError(403, "不允许访问该文件");
    }
    const real = realpathSync(path);
    return reply.sendFile(basename(real), dirname(real), { maxAge: 86_400_000, immutable: true });
  });

  // ---- WebSocket ----

  app.get("/ws", { websocket: true }, (socket) => live.add(socket));

  app.get<{ Querystring: { pane?: string; cols?: string; rows?: string; sizing?: string; active?: string } }>(
    "/ws/term",
    { websocket: true },
    (socket, req) => {
      const { pane, cols, rows, sizing, active } = req.query;
      if (!pane) return socket.close();
      const mode = sizing === "desktop" || sizing === "auto" ? sizing : "fit";
      void terminals.open(socket, pane, Number(cols), Number(rows), mode, active !== "0");
    },
  );

  // 完整的 herdr 终端（和电脑上的 herdr 界面一样：spaces、agents、标签页、会话）
  app.get<{ Querystring: { cols?: string; rows?: string } }>("/ws/herdr", { websocket: true }, (socket, req) => {
    herdrClients.open(socket, Number(req.query.cols), Number(req.query.rows));
  });

  // ---- 前端静态文件（本机 / 局域网直接访问时使用；服务器部署时由 Caddy 反代整个站点） ----

  if (existsSync(webDist)) {
    // wildcard 模式按请求查找文件，重新构建前端后无需重启 agentd
    await app.register(fastifyStatic, {
      root: webDist,
      // 构建时已生成 .br / .gz（packages/web/scripts/compress.mjs）
      preCompressed: true,
      // 文件名带内容哈希的资源永不变化，浏览器长期缓存，不必每次打开都向本机确认；index.html 仍每次确认，更新立即生效
      setHeaders: (reply, path) => {
        if (path.includes("/assets/")) reply.header("cache-control", "public, max-age=31536000, immutable");
      },
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.status(404).send({ error: "接口不存在" });
      return reply.sendFile("index.html");
    });
  } else {
    // 未构建前端时仍需注册，以便 /api/file 使用 reply.sendFile
    await app.register(fastifyStatic, { root: process.cwd(), serve: false });
  }

  return app;
}
