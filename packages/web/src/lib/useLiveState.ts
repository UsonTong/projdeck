import type { LiveState } from "@projdeck/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api.ts";
import { startProbe, useProbing } from "./liveProbe.ts";

const EMPTY: LiveState = { activity: null, prompt: null };
const POLL_MS = 1500;

/**
 * 对话视图的实时状态：正在做什么、是否有需要选择的提示。
 * 只在 active（会话正在工作或等待处理）时轮询，请求串行进行，不会堆积；离开时清空。
 */
export function useLiveState(paneId: string, activeStatus: boolean, canProbe = false): LiveState & { refresh: () => Promise<void> } {
  // 刚发过斜杠命令：即使会话状态不是工作中/等待，也读一段时间的终端画面（菜单可能已经弹出来了）
  const probing = useProbing(paneId) && canProbe;
  const active = activeStatus || probing;
  const [state, setState] = useState<LiveState>(EMPTY);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await api.live(paneId, probing);
      // 菜单 / 面板还开着就继续读画面，直到它被关掉（不然 15 秒后卡片会消失，终端里却还开着）
      if (probing && (next.prompt || next.needsTerminal)) startProbe(paneId);
      if (alive.current) setState((cur) => (JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
    } catch {
      // 读不到就保持上一次的状态，下一轮再试
    }
  }, [paneId, probing]);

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
