import type { ScreenPrompt } from "@projdeck/shared";
import { CheckIcon, CircleHelpIcon, SquareIcon, SquareCheckBigIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { api } from "../api.ts";

/**
 * 终端里弹出的选择提示（权限确认、选择题、审批），直接在对话视图里回答，不用切到终端。
 * 单选：点一项就回答。多选：勾选后点「确认」。需要自己输入文字的选项只能去终端。
 * 回答时带着提示的指纹，服务端发现提示已经变了（比如已经进了下一题）会拒绝，避免选到错的题上。
 */
export function PromptCard(props: { paneId: string; prompt: ScreenPrompt; onAnswered: () => void }) {
  const { paneId, prompt } = props;
  const options = prompt.options.filter((o) => o.kind !== "submit");
  const [picks, setPicks] = useState<Set<number>>(() => new Set(options.filter((o) => o.checked).map((o) => o.index)));
  const [busy, setBusy] = useState(false);

  // 换了一题：重新按画面上的勾选状态初始化
  useEffect(() => {
    setPicks(new Set(prompt.options.filter((o) => o.kind !== "submit" && o.checked).map((o) => o.index)));
    setBusy(false);
  }, [prompt.fingerprint, prompt.options]);

  const answer = async (list: number[]) => {
    setBusy(true);
    try {
      await api.choose(paneId, list, prompt.fingerprint);
      props.onAnswered();
    } catch (err) {
      toast.error((err as Error).message);
      props.onAnswered(); // 提示可能已经变了，刷新一下看最新的
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    try {
      await api.keys(paneId, ["esc"]);
      props.onAnswered();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (i: number) =>
    setPicks((cur) => {
      const next = new Set(cur);
      if (!next.delete(i)) next.add(i);
      return next;
    });

  return (
    <div role="group" aria-label="需要你选择" className="flex flex-col gap-3 rounded-xl border border-amber-500/40 bg-amber-500/5 p-3.5">
      <div className="flex items-center gap-2 text-sm font-medium text-amber-500">
        <CircleHelpIcon className="size-4 shrink-0" />
        需要你选择
        {prompt.multi && <span className="text-xs font-normal text-muted-foreground">（可多选）</span>}
      </div>

      {prompt.tabs.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {prompt.tabs.map((t) => (
            <span key={t.label} className={cn("inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs", t.done ? "border-emerald-500/40 text-emerald-500" : "text-muted-foreground")}>
              {t.done && <CheckIcon className="size-3" />}
              {t.label}
            </span>
          ))}
        </div>
      )}

      {prompt.detail.length > 0 && (
        <pre className="max-h-40 overflow-auto rounded-lg bg-muted/50 px-3 py-2 font-mono text-[12px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
          {prompt.detail.join("\n")}
        </pre>
      )}

      {prompt.title && <p className="text-[15px] leading-relaxed font-medium [overflow-wrap:anywhere]">{prompt.title}</p>}

      <div className="flex flex-col gap-1.5">
        {options.map((o) => {
          const disabled = busy || o.kind === "other";
          const selected = picks.has(o.index);
          const Mark = selected ? SquareCheckBigIcon : SquareIcon;
          return (
            <button
              key={o.index}
              type="button"
              disabled={disabled}
              title={o.kind === "other" ? "这一项需要自己输入文字，请切到终端处理" : undefined}
              onClick={() => (prompt.multi ? toggle(o.index) : void answer([o.index]))}
              className={cn(
                "flex items-start gap-2.5 rounded-lg border bg-card px-3 py-2 text-left text-sm transition-colors",
                !disabled && "hover:bg-accent",
                disabled && "opacity-50",
                prompt.multi && selected && "border-primary/60 bg-primary/5",
              )}
            >
              {prompt.multi ? (
                <Mark className={cn("mt-0.5 size-4 shrink-0", selected ? "text-primary" : "text-muted-foreground")} />
              ) : (
                <span className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] tabular-nums text-muted-foreground">{o.number}</span>
              )}
              <span className="min-w-0 flex-1">
                <span className="block [overflow-wrap:anywhere]">{o.label}</span>
                {o.description && o.description !== o.label && <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{o.description}</span>}
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void cancel()}>
          <XIcon />
          取消
        </Button>
        {prompt.multi && (
          <Button size="sm" disabled={busy || picks.size === 0} onClick={() => void answer([...picks].sort((a, b) => a - b))}>
            <CheckIcon />
            确认{picks.size > 0 ? `（${picks.size}）` : ""}
          </Button>
        )}
      </div>
    </div>
  );
}
