import type { SlashCommand } from "@projdeck/shared";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";
import { api } from "../api.ts";

/** 哪些对话支持斜杠命令列表（后端只给 Claude 和 Codex 提供）。 */
export const supportsSlash = (kind: string) => kind === "claude" || kind === "codex";

const cache = new Map<string, { at: number; list: SlashCommand[] }>();
const TTL_MS = 60_000;

/** 命令列表按会话缓存 1 分钟（项目里的命令和技能可能随时变，所以不永久缓存）。 */
export function useSlashCommands(paneId: string, enabled: boolean): SlashCommand[] {
  const [list, setList] = useState<SlashCommand[]>(() => cache.get(paneId)?.list ?? []);
  useEffect(() => {
    if (!enabled) return;
    const hit = cache.get(paneId);
    if (hit && Date.now() - hit.at < TTL_MS) return setList(hit.list);
    let alive = true;
    api.commands(paneId).then(
      (r) => {
        cache.set(paneId, { at: Date.now(), list: r.commands });
        if (alive) setList(r.commands);
      },
      () => {}, // 取不到就不弹列表，不影响输入
    );
    return () => {
      alive = false;
    };
  }, [paneId, enabled]);
  return list;
}

/** 敲 `/` 时在输入框上方弹出的命令列表。点一下（或 ↑↓ + Tab / Enter）填进输入框。 */
export function SlashMenu(props: { items: SlashCommand[]; index: number; onPick: (c: SlashCommand) => void; onHover: (i: number) => void }) {
  const { items, index } = props;
  // 选中项滚动到可见范围
  useEffect(() => {
    document.getElementById(`slash-item-${index}`)?.scrollIntoView({ block: "nearest" });
  }, [index]);
  return (
    <div role="listbox" aria-label="斜杠命令" className="z-20 mb-1 max-h-60 overflow-y-auto rounded-xl border bg-popover p-1 shadow-lg">
      {items.map((c, i) => (
        <button
          key={c.name}
          id={`slash-item-${i}`}
          role="option"
          aria-selected={i === index}
          type="button"
          // 不抢输入框的焦点
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.onPick(c)}
          onMouseEnter={() => props.onHover(i)}
          className={cn("flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm", i === index && "bg-accent")}
        >
          <span className="shrink-0 font-mono">/{c.name}</span>
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{c.description}</span>
          <span className="shrink-0 text-[10px] text-muted-foreground/70">{c.source}</span>
        </button>
      ))}
    </div>
  );
}
