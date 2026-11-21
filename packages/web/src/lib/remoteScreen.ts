import { useSyncExternalStore } from "react";

/**
 * 挂在对话页上的「远程屏幕」：每个会话记住它连的客户编号（刷新页面后还在）。
 * 登录密码不落盘：只放内存，刷新后重新向服务端要（不会再通知 AI）。
 */
export interface Viewer {
  url: string;
  password: string;
}
export interface ScreenAttach {
  target: string;
  machineName?: string;
  /** 刚连上时已经拿到的登录信息；没有就让组件自己去取。 */
  viewer?: Viewer;
}

const KEY = (paneId: string) => `projdeck:remote-screen:${paneId}`;
const memory = new Map<string, ScreenAttach>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function getScreen(paneId: string): ScreenAttach | null {
  const cached = memory.get(paneId);
  if (cached) return cached;
  const target = localStorage.getItem(KEY(paneId));
  if (!target) return null;
  const a = { target };
  memory.set(paneId, a); // 保持引用稳定，useSyncExternalStore 才不会反复刷新
  return a;
}

export function attachScreen(paneId: string, a: ScreenAttach): void {
  localStorage.setItem(KEY(paneId), a.target);
  memory.set(paneId, a);
  emit();
}

export function detachScreen(paneId: string): void {
  localStorage.removeItem(KEY(paneId));
  memory.delete(paneId);
  emit();
}

export function useScreen(paneId: string): ScreenAttach | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => getScreen(paneId),
  );
}

/** iframe 的地址：密码放在 # 后面（不会发给服务器），网页客户端读到后自己填并抹掉。 */
export function viewerSrc(v: Viewer): string {
  return `${v.url}#pw=${encodeURIComponent(v.password)}`;
}
