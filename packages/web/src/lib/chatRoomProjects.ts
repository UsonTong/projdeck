import { useSyncExternalStore } from "react";
import { api } from "../api.ts";

/** 聊天室 → 项目 id、聊天室 → 用途（服务端保存）。没记录项目的房间是「临时」的。 */
interface Snap {
  projects: Record<string, string>;
  purposes: Record<string, string>;
}
let snap: Snap = { projects: {}, purposes: {} };
let loaded = false;
const listeners = new Set<() => void>();

export async function refreshRoomProjects(): Promise<void> {
  try {
    const next = await api.chatRoomProjects();
    if (JSON.stringify(next) !== JSON.stringify(snap)) {
      snap = { projects: next.projects ?? {}, purposes: next.purposes ?? {} };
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
  return useSyncExternalStore(subscribe, () => snap.projects);
}

export function useRoomPurposes(): Record<string, string> {
  return useSyncExternalStore(subscribe, () => snap.purposes);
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
