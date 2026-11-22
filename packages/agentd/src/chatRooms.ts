import { join } from "node:path";
import { configDir, readJson, writeJson } from "./config.ts";

/**
 * 聊天室属于哪个项目。聊天室本身在 agentchattr 里，这里只记「房间名 → 项目 id」；
 * 没记录的房间是「临时」的（不属于任何项目）。放在服务端，网页和手机看到的一样。
 */
export class ChatRoomProjects {
  private readonly file: string;
  private map: Record<string, string>;

  constructor(file = join(configDir, "chat-room-projects.json")) {
    this.file = file;
    this.map = readJson<Record<string, string>>(file, {});
  }

  all(): Record<string, string> {
    return { ...this.map };
  }

  /** projectId 为 null 表示移出项目（变回临时）。 */
  set(room: string, projectId: string | null): void {
    if (projectId) this.map[room] = projectId;
    else delete this.map[room];
    writeJson(this.file, this.map);
  }

  /** 房间改名时，归属跟着走。 */
  rename(from: string, to: string): void {
    const p = this.map[from];
    if (!p) return;
    delete this.map[from];
    this.map[to] = p;
    writeJson(this.file, this.map);
  }

  /** 删除房间、或者项目被删时清掉对应的记录。 */
  forget(room: string): void {
    if (!(room in this.map)) return;
    delete this.map[room];
    writeJson(this.file, this.map);
  }
}
