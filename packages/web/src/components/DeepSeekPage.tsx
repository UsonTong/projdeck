import type { Session } from "@projdeck/shared";
import { ArrowLeftIcon, ExternalLinkIcon, PencilIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { api } from "../api.ts";
import { InlineInput } from "./InlineInput.tsx";
import { formatDateTime, useTimeZone } from "@/lib/time";
import { useLive } from "../live.ts";
import { openSession } from "../router.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { HarnessSettings } from "./HarnessSettings.tsx";

/** 所有 DeepSeek 对话的总览，不按项目分组，按最近活动排序。 */
export function DeepSeekPage() {
  const { overview } = useLive();
  const timeZone = useTimeZone();
  const sessions = useMemo(() => {
    if (!overview) return [];
    return [...overview.projects.flatMap((p) => p.sessions), ...overview.unassigned]
      .filter((s) => s.kind === "harness")
      .sort((a, b) => (b.activeAt ?? 0) - (a.activeAt ?? 0));
  }, [overview]);
  const projectOf = (s: Session) =>
    overview?.projects.find((p) => p.sessions.some((x) => x.paneId === s.paneId))?.name ?? "未归属";
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b px-2 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2">
        <Button variant="ghost" size="icon" aria-label="返回" onClick={() => openSession(null)}><ArrowLeftIcon /></Button>
        <AgentIcon kind="harness" size="sm" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">DeepSeek 对话</div>
          <div className="truncate text-xs text-muted-foreground">{sessions.length} 个会话</div>
        </div>
        {overview?.harness?.configured && (
          <Button variant="outline" size="sm" asChild>
            <a href="/harness/" target="_blank" rel="noreferrer" title="在新标签页打开完整的 DeepSeek Harness（含原版侧栏）">
              <ExternalLinkIcon data-icon="inline-start" />
              完整 DSH
            </a>
          </Button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        {!overview?.harness?.configured ? (
          <div className="mx-auto w-full max-w-lg p-4"><HarnessSettings /></div>
        ) : sessions.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">还没有 DeepSeek 对话。在项目旁点 agent 按钮，选择 DeepSeek 新建。</p>
        ) : (
          <div className="mx-auto flex max-w-2xl flex-col gap-1">
            {sessions.map((s) => (
              <DeepSeekRow key={s.paneId} session={s} project={projectOf(s)} time={s.activeAt ? formatDateTime(new Date(s.activeAt).toISOString(), timeZone) : ""} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** 一个 DeepSeek 对话：点开；行尾的笔可以改名（原版 DeepSeek 里也同步显示）。 */
function DeepSeekRow({ session: s, project, time }: { session: Session; project: string; time: string }) {
  const [renaming, setRenaming] = useState(false);
  return (
    <div className="group/row relative flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-accent/60">
      <AgentIcon kind="harness" size="sm" />
      <span className="min-w-0 flex-1">
        {renaming ? (
          <InlineInput
            label="对话名称"
            initial={s.title}
            placeholder="对话名称"
            onSave={(v) => api.rename(s.paneId, v || null)}
            onDone={() => setRenaming(false)}
            className="relative z-10 -my-0.5"
          />
        ) : (
          // after: 伪元素铺满整行，整行可点；改名按钮用 z-10 浮在上面
          <button className="block w-full truncate text-left text-sm font-medium after:absolute after:inset-0" onClick={() => openSession(s.paneId)}>
            {s.title}
          </button>
        )}
        <span className="block truncate text-xs text-muted-foreground">
          {project} · {s.cwd}
          {time ? ` · ${time}` : ""}
        </span>
      </span>
      {!renaming && (
        <Button variant="ghost" size="icon-sm" className="relative z-10 shrink-0 text-muted-foreground" aria-label="改名" title="改名" onClick={() => setRenaming(true)}>
          <PencilIcon />
        </Button>
      )}
    </div>
  );
}
