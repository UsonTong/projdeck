import { useEffect, useState, useSyncExternalStore } from "react";

/**
 * 侧栏里的聊天室列表：房间名单、在线 agent 数。
 * 只开一条到 /ws/chat 的连接，用到的组件都不在了就关掉。聊天室页面自己另有一条（它要全部消息）。
 */
export const GENERAL = "general";
export const roomLabel = (r: string): string => (r === GENERAL ? "大厅" : `# ${r}`);

interface Snapshot {
  channels: string[];
  online: number;
  connected: boolean;
}

let snap: Snapshot = { channels: [GENERAL], online: 0, connected: false };
const listeners = new Set<() => void>();
let ws: WebSocket | null = null;
let retry: ReturnType<typeof setTimeout> | undefined;
let backoff = 1000;

const set = (next: Partial<Snapshot>) => {
  snap = { ...snap, ...next };
  listeners.forEach((l) => l());
};

/** 解析一条聊天室事件，更新房间名单 / 在线数（导出给单元测试用）。 */
export function applyEvent(cur: Snapshot, e: Record<string, unknown>): Snapshot {
  if (e.type === "settings") {
    const channels = (e.data as { channels?: unknown } | null)?.channels;
    if (Array.isArray(channels)) {
      const list = channels.filter((c): c is string => typeof c === "string" && !!c);
      if (!list.includes(GENERAL)) list.unshift(GENERAL);
      return { ...cur, channels: list };
    }
  }
  if (e.type === "status" && e.data && typeof e.data === "object") {
    const online = Object.values(e.data as Record<string, unknown>).filter((v) => v && typeof v === "object" && (v as { available?: boolean }).available === true).length;
    return { ...cur, online };
  }
  return cur;
}

function connect() {
  if (ws || listeners.size === 0) return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const sock = new WebSocket(`${proto}://${location.host}/ws/chat`);
  ws = sock;
  sock.onmessage = (ev) => {
    backoff = 1000;
    try {
      const next = applyEvent(snap, JSON.parse(String(ev.data)) as Record<string, unknown>);
      set({ ...next, connected: true });
    } catch {
      // 认不出的事件跳过
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    set({ connected: false });
    if (listeners.size === 0) return;
    retry = setTimeout(connect, backoff);
    backoff = Math.min(backoff * 2, 30_000);
  };
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  connect();
  return () => {
    listeners.delete(cb);
    if (listeners.size === 0) {
      clearTimeout(retry);
      const s = ws;
      ws = null;
      s?.close();
    }
  };
}

export function useChatChannels(): Snapshot {
  return useSyncExternalStore(subscribe, () => snap);
}

// ---- 当前打开的房间（侧栏高亮、点侧栏切房间）----

const ROOM_PREF = "chatRoom";
const ROOM_EVENT = "projdeck:chat-room";

export const currentRoom = (): string => localStorage.getItem(ROOM_PREF) || GENERAL;

/** 切到某个房间：写入偏好并通知聊天室页面（它已经打开时直接切过去）。 */
export function selectRoom(r: string): void {
  localStorage.setItem(ROOM_PREF, r);
  window.dispatchEvent(new CustomEvent(ROOM_EVENT, { detail: r }));
}

/** 聊天室页面里自己切了房间，告诉侧栏更新高亮。 */
export function announceRoom(r: string): void {
  window.dispatchEvent(new CustomEvent(ROOM_EVENT, { detail: r }));
}

export function useCurrentRoom(): string {
  const [room, setRoom] = useState(currentRoom);
  useEffect(() => {
    const on = (e: Event) => setRoom(String((e as CustomEvent).detail ?? currentRoom()));
    window.addEventListener(ROOM_EVENT, on);
    return () => window.removeEventListener(ROOM_EVENT, on);
  }, []);
  return room;
}

export function onRoomSelected(cb: (room: string) => void): () => void {
  const on = (e: Event) => cb(String((e as CustomEvent).detail ?? ""));
  window.addEventListener(ROOM_EVENT, on);
  return () => window.removeEventListener(ROOM_EVENT, on);
}

// ---- 房间的增删改名：经同一条连接发给聊天室服务 ----

/** 房间名：中文、字母、数字、- 和 _，不能有空格，最多 20 个字（和聊天室服务一致）。 */
export const ROOM_NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,19}$/u;
export const normalizeRoomName = (raw: string): string => raw.trim().toLowerCase();

function sendRoomOp(msg: Record<string, unknown>): boolean {
  if (ws?.readyState !== WebSocket.OPEN) return false;
  ws.send(JSON.stringify(msg));
  return true;
}
export const createChannel = (name: string): boolean => sendRoomOp({ type: "channel_create", name });
export const renameChannel = (from: string, to: string): boolean => sendRoomOp({ type: "channel_rename", old_name: from, new_name: to });
export const deleteChannel = (name: string): boolean => sendRoomOp({ type: "channel_delete", name });
