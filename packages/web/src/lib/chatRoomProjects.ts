import { useSyncExternalStore } from "react";
import { api } from "../api.ts";

/** 聊天室 → 项目 id 的对应（服务端保存）。没记录的房间是「临时」的。 */
let map: Record<string, string> = {};
let loaded = false;
const listeners = new Set<() => void>();

export async function refreshRoomProjects(): Promise<void> {
  try {
    const { projects } = await api.chatRoomProjects();
    if (JSON.stringify(projects) !== JSON.stringify(map)) {
      map = projects;
      listeners.forEach((l) => l());
    }
    loaded = true;
  } catch {
    // 取不到就保持上一次的
  }
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  if (!loaded) void refreshRoomProjects();
  return () => listeners.delete(cb);
}

export function useRoomProjects(): Record<string, string> {
  return useSyncExternalStore(subscribe, () => map);
}

/** 把房间分成：每个项目的、没归项目的（临时）。项目已经不存在的房间算临时。 */
export function groupRooms(rooms: string[], projectOf: Record<string, string>, knownProjects: Set<string>): { byProject: Record<string, string[]>; temp: string[] } {
  const byProject: Record<string, string[]> = {};
  const temp: string[] = [];
  for (const r of rooms) {
    const p = projectOf[r];
    if (p && knownProjects.has(p)) (byProject[p] ??= []).push(r);
    else temp.push(r);
  }
  return { byProject, temp };
}
