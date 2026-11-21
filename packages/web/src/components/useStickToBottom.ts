import { useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * 内容更新时自动滚到底部；用户上滑查看历史时暂停跟随，滑回底部后恢复。
 * 返回 atBottom 供界面显示「回到底部」按钮。
 *
 * ref 是回调 ref：滚动容器什么时候出现（比如先显示「还没有对话记录」，对话到了才渲染列表）
 * 就在那时才挂上滚动监听。以前监听挂在组件首次渲染时，容器还不存在就永远挂不上，
 * 于是「用户已经上滑」这件事一直没被记下来，每次更新都把人拉回最下面。
 */
export function useStickToBottom<T extends HTMLElement>(dep: unknown) {
  const el = useRef<T | null>(null);
  const stick = useRef(true);
  const detach = useRef<(() => void) | undefined>(undefined);
  const [atBottom, setAtBottom] = useState(true);

  const ref = useCallback((node: T | null) => {
    detach.current?.();
    detach.current = undefined;
    el.current = node;
    if (!node) return;
    stick.current = true; // 新出现的容器从底部开始
    const onScroll = () => {
      stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 40;
      setAtBottom(stick.current);
    };
    node.addEventListener("scroll", onScroll, { passive: true });
    detach.current = () => node.removeEventListener("scroll", onScroll);
  }, []);

  useLayoutEffect(() => {
    const node = el.current;
    if (node && stick.current) node.scrollTop = node.scrollHeight;
  }, [dep]);

  const scrollToBottom = useCallback(() => {
    const node = el.current;
    if (!node) return;
    stick.current = true;
    node.scrollTo({ top: node.scrollHeight, behavior: "smooth" });
  }, []);

  return { ref, atBottom, scrollToBottom };
}
