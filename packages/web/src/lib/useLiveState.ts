import type { LiveState } from "@projdeck/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.ts";

const EMPTY: LiveState = { activity: null, prompt: null };
const POLL_MS = 1500;

/**
 * 对话视图的实时状态：正在做什么、是否有需要选择的提示。
 * 只在 active（会话正在工作或等待处理）时轮询，请求串行进行，不会堆积；离开时清空。
 */
export function useLiveState(paneId: string, active: boolean): LiveState & { refresh: () => Promise<void> } {
  const [state, setState] = useState<LiveState>(EMPTY);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await api.live(paneId);
      if (alive.current) setState((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
    } catch {
      // 读不到就保持上一次的状态，下一轮再试
    }
  }, [paneId]);

  useEffect(() => {
    alive.current = true;
    if (!active) {
      setState(EMPTY);
      return () => {
        alive.current = false;
      };
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      await refresh();
      if (alive.current) timer = setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      alive.current = false;
      clearTimeout(timer);
    };
  }, [paneId, active, refresh]);

  return { ...state, refresh };
}
