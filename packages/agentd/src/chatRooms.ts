import { join } from "node:path";
import { configDir, readJson, writeJson } from "./config.ts";

interface Data {
  /** 房间名 → 项目 id；没记录的房间是「临时」的。 */
  projects: Record<string, string>;
  /** 房间名 → 一句话用途，会写进项目的 PROJECT.md。 */
  purposes: Record<string, string>;
}

/**
 * 聊天室属于哪个项目、各自是干什么的。聊天室本身在 agentchattr 里，这里只记「房间名 → 项目 / 用途」，
 * 放在服务端，网页和手机看到的一样。旧版文件是 { 房间: 项目 } 的平铺格式，读的时候兼容。
 */
export class ChatRoomProjects {
  private readonly file: string;
  private data: Data;

  constructor(file = join(configDir, "chat-room-projects.json")) {
    this.file = file;
    const raw = readJson<Record<string, unknown>>(file, {});
    this.data =
      raw && typeof raw.projects === "object" && raw.projects !== null
        ? { projects: { ...(raw.projects as Record<string, string>) }, purposes: { ...((raw.purposes as Record<string, string>) ?? {}) } }
        : { projects: Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "string")) as Record<string, string>, purposes: {} };
  }

  private save(): void {
    writeJson(this.file, this.data);
  }

  all(): Data {
    return { projects: { ...this.data.projects }, purposes: { ...this.data.purposes } };
  }

  projectOf(room: string): string | null {
    return this.data.projects[room] ?? null;
  }

  /** 属于某个项目的房间（带用途）。 */
  roomsOf(projectId: string): { name: string; purpose: string }[] {
    return Object.entries(this.data.projects)
      .filter(([, p]) => p === projectId)
      .map(([name]) => ({ name, purpose: this.data.purposes[name] ?? "" }));
  }

  /** projectId 为 null 表示移出项目（变回临时）。 */
  set(room: string, projectId: string | null): void {
    if (projectId) this.data.projects[room] = projectId;
    else delete this.data.projects[room];
    this.save();
  }

  setPurpose(room: string, purpose: string): void {
    const p = purpose.trim().slice(0, 200);
    if (p) this.data.purposes[room] = p;
    else delete this.data.purposes[room];
    this.save();
  }

  /** 房间改名时，归属和用途跟着走。 */
  rename(from: string, to: string): void {
    let changed = false;
    for (const key of ["projects", "purposes"] as const) {
      const v = this.data[key][from];
      if (v === undefined) continue;
      delete this.data[key][from];
      this.data[key][to] = v;
      changed = true;
    }
    if (changed) this.save();
  }

  /** 删除房间时清掉对应的记录。 */
  forget(room: string): void {
    if (!(room in this.data.projects) && !(room in this.data.purposes)) return;
    delete this.data.projects[room];
    delete this.data.purposes[room];
    this.save();
  }
}

/**
 * 从聊天室「新建 AI」时，新 agent 要落在这个聊天室所属的项目里：
 * - PROJDECK_PROJECT：项目 id，DeepSeek / Agy 这类经 projdeck 转发的 agent 用它在项目里新开会话（wrapper_projdeck.py）；
 * - AGENTCHATTR_CWD：项目目录，Claude / Codex 在 herdr 里的面板用它当启动目录，会话按目录归到这个项目（wrapper.py）。
 * 聊天室不属于任何项目（或是「拉已有会话」）时不设，行为和以前一样。
 */
export function chatAgentEnv(base: NodeJS.ProcessEnv, project: { id: string; path: string } | null): NodeJS.ProcessEnv {
  const env = { ...base };
  delete env.PROJDECK_PROJECT;
  delete env.AGENTCHATTR_CWD;
  if (project) {
    env.PROJDECK_PROJECT = project.id;
    env.AGENTCHATTR_CWD = project.path;
  }
  return env;
}

/**
 * 聊天室 agent 的启动命令。agentd 是 systemd 用户服务，直接 spawn 出来的子进程和 agentd 在同一个 cgroup 里，
 * agentd 一重启（更新、部署）就把聊天室里的所有 agent 一起杀掉。用 systemd-run --scope 把它们放进自己的 scope，
 * agentd 重启不受影响。没有 systemd-run（或不在 systemd 下）就退回直接启动。
 */
export function chatAgentCommand(script: string, args: string[], systemdRun: string | null): { command: string; args: string[] } {
  if (!systemdRun) return { command: script, args };
  return { command: systemdRun, args: ["--user", "--scope", "--quiet", "--description=projdeck 聊天室 agent", script, ...args] };
}
