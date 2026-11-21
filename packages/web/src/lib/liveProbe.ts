import { useSyncExternalStore } from "react";

/**
 * 发过斜杠命令（/model、/resume…）之后的一小段时间里，会话状态不会变成「等待」，但终端里可能已经弹出了菜单。
 * 这段时间对话视图主动轮询终端画面（probe），把菜单显示成选择卡片。
 */
export const PROBE_MS = 15_000;

const until = new Map<string, number>();
const listeners = new Set<() => void>();
const timers = new Map<string, ReturnType<typeof setTimeout>>();
const emit = () => listeners.forEach((l) => l());

export function startProbe(paneId: string): void {
  until.set(paneId, Date.now() + PROBE_MS);
  clearTimeout(timers.get(paneId));
  timers.set(paneId, setTimeout(() => { until.delete(paneId); emit(); }, PROBE_MS));
  emit();
}

export function stopProbe(paneId: string): void {
  until.delete(paneId);
  clearTimeout(timers.get(paneId));
  emit();
}

const isProbing = (paneId: string) => (until.get(paneId) ?? 0) > Date.now();

export function useProbing(paneId: string): boolean {
  return useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    () => isProbing(paneId),
  );
}

/** 发出去的消息是不是斜杠命令（以 / 开头，后面不是路径）。 */
export function isSlashCommand(text: string): boolean {
  return /^\/[A-Za-z][\w:.-]*(\s|$)/.test(text.trim());
}
