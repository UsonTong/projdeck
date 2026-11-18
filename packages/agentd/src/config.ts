import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const home = homedir();

export const configDir = process.env.PROJDECK_CONFIG_DIR ?? join(home, ".config", "projdeck");

export interface Config {
  host: string;
  port: number;
  /** 新建项目的根目录。 */
  projectsRoot: string;
  herdrSocket: string;
  /** herdr 可执行文件。systemd 服务的 PATH 通常不含 ~/.local/bin，因此默认解析为绝对路径。 */
  herdrBin: string;
  /** 托管 herdr 服务端的 systemd 用户服务，网页上「启动 herdr」时启动它。 */
  herdrUnit: string;
  /** 公网访问 key 所在文件；带有效 key cookie 的请求视为已登录。 */
  accessKeyFile: string;
  /** scrypt 哈希，格式 salt:hash（hex）。未设置时拒绝所有登录。 */
  passwordHash: string | null;
  uploadRetentionDays: number;
  /** CC Switch 的 WebKit 调试端口（只监听本机），网页上的 CC Switch 界面经它操作电脑上的 CC Switch。 */
  ccswitchInspector: string;
  /** 远程 adb：电脑上的 adb 连这个本机端口，经手机 App 转给手机的 adbd。 */
  adbRelayPort: number;
  /** AI 聊天室（agentchattr）的本机地址，手机经 /ws/chat 中转连过去。 */
  chatroomUrl: string;
  /** 在聊天室里新建 agent 用的启动脚本（agentchattr 的 start_agent.sh）。 */
  chatroomAgentsScript: string;
}

const defaults: Config = {
  host: "127.0.0.1",
  port: 7420,
  projectsRoot: join(home, "Projects"),
  herdrSocket: join(home, ".config", "herdr", "herdr.sock"),
  herdrBin: [process.env.HERDR_BIN_PATH, join(home, ".local", "bin", "herdr")].find((p) => p && existsSync(p)) ?? "herdr",
  herdrUnit: "herdr-server.service",
  accessKeyFile: join(home, ".config", "projdeck", "edge-key"),
  passwordHash: null,
  uploadRetentionDays: 30,
  ccswitchInspector: "127.0.0.1:47930",
  adbRelayPort: 15555,
  chatroomUrl: "http://127.0.0.1:8300",
  chatroomAgentsScript: join(home, "projects", "agentchattr", "start_agent.sh"),
};

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw new Error(`无法解析 ${file}: ${(err as Error).message}`);
  }
}

/** 先写临时文件再改名，避免进程中断时留下半个文件。 */
export function writeJson(file: string, data: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
  renameSync(tmp, file);
}

const configFile = join(configDir, "config.json");

export function loadConfig(): Config {
  const config = { ...defaults, ...readJson<Partial<Config>>(configFile, {}) };
  // 环境变量优先，便于开发时指向 herdr 测试会话
  if (process.env.PROJDECK_HERDR_SOCKET) config.herdrSocket = process.env.PROJDECK_HERDR_SOCKET;
  if (process.env.PROJDECK_ADB_RELAY_PORT) config.adbRelayPort = Number(process.env.PROJDECK_ADB_RELAY_PORT);
  if (process.env.PROJDECK_CCSWITCH_INSPECTOR) config.ccswitchInspector = process.env.PROJDECK_CCSWITCH_INSPECTOR;
  if (process.env.PROJDECK_CHATROOM_URL) config.chatroomUrl = process.env.PROJDECK_CHATROOM_URL;
  if (process.env.PROJDECK_CHATROOM_SCRIPT) config.chatroomAgentsScript = process.env.PROJDECK_CHATROOM_SCRIPT;
  if (process.env.PROJDECK_HERDR_UNIT) config.herdrUnit = process.env.PROJDECK_HERDR_UNIT;
  if (process.env.PROJDECK_PORT) config.port = Number(process.env.PROJDECK_PORT);
  if (process.env.PROJDECK_HOST) config.host = process.env.PROJDECK_HOST;
  return config;
}

export function saveConfig(patch: Partial<Config>): void {
  const current = readJson<Partial<Config>>(configFile, {});
  writeJson(configFile, { ...current, ...patch });
}
