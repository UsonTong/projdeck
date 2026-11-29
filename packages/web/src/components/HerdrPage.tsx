import { ArrowLeftIcon, TerminalSquareIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { openSession } from "../router.ts";
import { useWide } from "../live.ts";
import { TerminalOnlyPage } from "./TerminalOnlyPage.tsx";

/**
 * 完整的 herdr 终端：里面跑的就是电脑上那个 herdr 界面（左边 spaces、agents 列表、顶部标签页、中间的会话），
 * 连到同一个 herdr 会话，这里切 space、切标签页、开新会话，电脑上也同步变化。
 */
export function HerdrPage() {
  const wide = useWide();
  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b px-2 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2">
        {!wide && (
          <Button variant="ghost" size="icon" aria-label="返回" onClick={() => openSession(null)}>
            <ArrowLeftIcon />
          </Button>
        )}
        <span className="ml-1 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted ring-1 ring-border">
          <TerminalSquareIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">herdr 终端</div>
          <div className="truncate text-xs text-muted-foreground">和电脑上的 herdr 界面一样，连到同一个会话</div>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col">
        <TerminalOnlyPage paneId="herdr" herdr />
      </div>
    </div>
  );
}
