import type { Activity, AgentKind, ScreenPrompt, Session, TranscriptEntry } from "@projdeck/shared";
import {
  ArrowDownIcon,
  BotIcon,
  ChevronRightIcon,
  ImageOffIcon,
  FileIcon,
  FilePenIcon,
  FileTextIcon,
  GlobeIcon,
  ListTodoIcon,
  MessagesSquareIcon,
  SearchIcon,
  SquareTerminalIcon,
  WrenchIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { formatMessageTime, useTimeZone } from "@/lib/time";
import { cn } from "@/lib/utils";
import { api } from "../api.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { CopyButton } from "./CopyButton.tsx";
import { Markdown } from "./Markdown.tsx";
import { PromptCard } from "./PromptCard.tsx";
import { useStickToBottom } from "./useStickToBottom.ts";

/** 只渲染最近这么多条，长会话也不卡。 */
const MAX_ENTRIES = 300;

type UserEntry = Extract<TranscriptEntry, { kind: "user" }>;
type ToolEntry = Extract<TranscriptEntry, { kind: "tool" }>;
type Part = { kind: "text"; id: string; text: string } | { kind: "tools"; id: string; tools: ToolEntry[] };
type Block = { kind: "user"; entry: UserEntry; files: string[] } | { kind: "turn"; id: string; time?: string; parts: Part[] };

/** 消息里引用的上传文件（项目/.uploads/ 下的绝对路径），从正文中抽出来单独显示。 */
const UPLOAD_PATH = /(?:^|\s)(\/\S+\/\.uploads\/\S+)/g;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;

/** 把扁平的会话记录整理成：用户消息 + 一轮轮的助手回复（连续的文本与工具调用合为一轮）。 */
function toBlocks(entries: TranscriptEntry[]): Block[] {
  const blocks: Block[] = [];
  for (const e of entries.slice(-MAX_ENTRIES)) {
    if (e.kind === "user") {
      const files = [...e.text.matchAll(UPLOAD_PATH)].map((m) => m[1]!);
      const text = e.text.replace(UPLOAD_PATH, "").trim();
      const images = [...e.images, ...files.filter((f) => IMAGE_EXT.test(f) && !e.images.includes(f))];
      blocks.push({ kind: "user", entry: { ...e, text, images }, files: files.filter((f) => !IMAGE_EXT.test(f)) });
      continue;
    }
    let turn = blocks[blocks.length - 1];
    if (turn?.kind !== "turn") {
      turn = { kind: "turn", id: e.id, time: e.time, parts: [] };
      blocks.push(turn);
    }
    const last = turn.parts[turn.parts.length - 1];
    if (e.kind === "assistant") turn.parts.push({ kind: "text", id: e.id, text: e.text });
    else if (last?.kind === "tools") last.tools.push(e);
    else turn.parts.push({ kind: "tools", id: e.id, tools: [e] });
  }
  return blocks;
}


const AGENT_NAME: Record<AgentKind, string> = {
  claude: "Claude",
  codex: "Codex",
  pi: "Pi",
  agy: "Agy",
  agyDesktop: "Agy 桌面",
  harness: "DeepSeek",
};

export function Bubbles(props: {
  entries: TranscriptEntry[];
  projectId: string | null;
  conversationId: string | null;
  agent: AgentKind;
  status: Session["status"];
  /** 终端 agent 才有：正在做什么、需要选择的提示（来自 /live）。 */
  paneId?: string;
  activity?: Activity | null;
  prompt?: ScreenPrompt | null;
  onLiveRefresh?: () => void;
}) {
  const blocks = useMemo(() => toBlocks(props.entries), [props.entries]);
  // 第一次拿到对话之后新出现的消息淡入上浮；刚打开时已有的那一大批不动
  const seen = useRef<Set<string> | null>(null);
  const isNew = (id: string) => seen.current !== null && !seen.current.has(id);
  useEffect(() => {
    if (blocks.length === 0) return;
    seen.current = new Set(blocks.map((b) => (b.kind === "user" ? b.entry.id : b.id)));
  }, [blocks]);
  const working = props.status === "working";
  const { ref, atBottom, scrollToBottom } = useStickToBottom<HTMLDivElement>([blocks, working, props.prompt?.fingerprint]);

  if (!props.conversationId) {
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessagesSquareIcon />
          </EmptyMedia>
          <EmptyTitle>还没有对话记录</EmptyTitle>
          <EmptyDescription>发一条消息后会显示在这里，也可以切到「终端」直接操作。</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div ref={ref} className="flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-7 px-4 py-6 md:px-6 md:py-8">
          {props.entries.length > MAX_ENTRIES && (
            <p className="text-center text-xs text-muted-foreground">只显示最近 {MAX_ENTRIES} 条</p>
          )}
          {blocks.map((b) =>
            b.kind === "user" ? (
              <div key={b.entry.id} className={isNew(b.entry.id) ? "flex flex-col motion-fade" : "flex flex-col"}>
                <UserMessage entry={b.entry} files={b.files} projectId={props.projectId} />
              </div>
            ) : (
              <div key={b.id} className={isNew(b.id) ? "flex flex-col motion-fade" : "flex flex-col"}>
                <AssistantTurn agent={props.agent} time={b.time} parts={b.parts} />
              </div>
            ),
          )}
          {working && <Thinking agent={props.agent} activity={props.activity ?? null} />}
          {props.prompt && props.paneId && <PromptCard paneId={props.paneId} prompt={props.prompt} onAnswered={() => props.onLiveRefresh?.()} />}
        </div>
      </div>
      {!atBottom && (
        <Button
          variant="secondary"
          size="icon"
          className="absolute bottom-4 left-1/2 -translate-x-1/2 rounded-full border shadow-lg"
          aria-label="回到底部"
          onClick={scrollToBottom}
        >
          <ArrowDownIcon />
        </Button>
      )}
    </div>
  );
}

/** 鼠标移上去才显示的小按钮（电脑）；触屏没有悬停，一直显示。 */
const HOVER_ACTION = "opacity-0 transition-opacity group-hover/msg:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100";

function AgentAvatar({ agent }: { agent: AgentKind }) {
  return <AgentIcon kind={agent} size="sm" className="mt-px" />;
}

function UserMessage({ entry, files, projectId }: { entry: UserEntry; files: string[]; projectId: string | null }) {
  const timeZone = useTimeZone();
  return (
    <div className="flex flex-col items-end gap-2">
      {entry.images.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
          {entry.images.map((p) =>
            projectId ? (
              <a key={p} href={api.fileUrl(projectId, p)} target="_blank" rel="noreferrer" className="overflow-hidden rounded-xl border">
                <img src={api.fileUrl(projectId, p)} alt="" loading="lazy" className="max-h-48 max-w-56 object-cover" />
              </a>
            ) : (
              <FileChip key={p} path={p} />
            ),
          )}
        </div>
      )}
      {files.length > 0 && (
        <div className="flex max-w-[85%] flex-wrap justify-end gap-2">
          {files.map((p) => (
            <FileChip key={p} path={p} />
          ))}
        </div>
      )}
      {entry.text && (
        <div className="group/msg flex max-w-full flex-col items-end gap-0.5">
          <div className="max-w-[85%] self-end rounded-2xl rounded-br-md bg-secondary px-4 py-2.5 text-[15px] leading-relaxed whitespace-pre-wrap select-text [overflow-wrap:anywhere]">
            {entry.text}
          </div>
          <div className="flex items-center gap-1">
            {entry.time && <span className="px-1 text-[11px] text-muted-foreground tabular-nums">{formatMessageTime(entry.time, timeZone)}</span>}
            <CopyButton text={entry.text} label="复制这条消息" className={HOVER_ACTION} />
          </div>
        </div>
      )}
      {!entry.text && entry.time && <span className="px-1 text-[11px] text-muted-foreground tabular-nums">{formatMessageTime(entry.time, timeZone)}</span>}
    </div>
  );
}

/** 上传的文件以「时间-随机-原名」保存，显示时去掉前缀。 */
function FileChip({ path }: { path: string }) {
  const name = path.split("/").pop()!.replace(/^\d{8}-\d{6}-[0-9a-f]{4}-/, "");
  return (
    <div className="flex max-w-64 items-center gap-2.5 rounded-xl border bg-card px-3 py-2" title={path}>
      <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
        <FileIcon className="size-4" />
      </div>
      <span className="truncate text-sm">{name}</span>
    </div>
  );
}

function AssistantTurn({ agent, time, parts }: { agent: AgentKind; time?: string; parts: Part[] }) {
  const timeZone = useTimeZone();
  // 这一轮里所有文字（不含工具调用），整条复制用
  const fullText = parts
    .flatMap((p) => (p.kind === "text" ? [p.text] : []))
    .join("\n\n")
    .trim();
  return (
    <div className="group/msg flex gap-3">
      <AgentAvatar agent={agent} />
      <div className="flex min-w-0 flex-1 flex-col gap-3 pt-0.5">
        <div className="flex items-baseline gap-2 leading-6">
          <span className="text-sm font-medium">{AGENT_NAME[agent]}</span>
          {time && <span className="text-[11px] text-muted-foreground tabular-nums">{formatMessageTime(time, timeZone)}</span>}
        </div>
        {parts.map((p) => (p.kind === "text" ? <Markdown key={p.id} text={p.text} /> : <ToolGroup key={p.id} tools={p.tools} />))}
        {fullText && <CopyButton text={fullText} label="复制这条回复" className={cn("-mt-1 -ml-1.5 self-start", HOVER_ACTION)} />}
      </div>
    </div>
  );
}

function Thinking({ agent, activity }: { agent: AgentKind; activity: Activity | null }) {
  return (
    <div className="flex items-center gap-3">
      <AgentAvatar agent={agent} />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-muted-foreground">
        <span className="flex items-center gap-1.5">
          {activity ? activity.label.replace(/…$/, "") : "工作中"}
          <span className="flex gap-1">
            {[0, 150, 300].map((d) => (
              <span key={d} className="size-1 animate-bounce rounded-full bg-muted-foreground" style={{ animationDelay: `${d}ms` }} />
            ))}
          </span>
        </span>
        {activity?.detail && <span className="text-xs tabular-nums opacity-80">{activity.detail}</span>}
      </div>
    </div>
  );
}

/** 按工具名选图标（Claude Code 与 Codex 的常见工具）。 */
function toolIcon(name: string): LucideIcon {
  const n = name.toLowerCase();
  if (/bash|shell|exec|command|run/.test(n)) return SquareTerminalIcon;
  if (/^read|view|cat/.test(n)) return FileTextIcon;
  if (/edit|write|patch|notebook/.test(n)) return FilePenIcon;
  if (/grep|glob|search|find|ls/.test(n)) return SearchIcon;
  if (/web|fetch|browse|url/.test(n)) return GlobeIcon;
  if (/todo|plan/.test(n)) return ListTodoIcon;
  if (/task|agent/.test(n)) return BotIcon;
  return WrenchIcon;
}

function ToolRow({ tool }: { tool: ToolEntry }) {
  const Icon = toolIcon(tool.name);
  const r = tool.result;
  const hasText = !!r && r.text.trim() !== "";
  // 失败的输出默认展开，成功的折叠起来（看需要再点开）
  const [open, setOpen] = useState(!!r?.isError);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <button
        type="button"
        disabled={!hasText}
        onClick={() => setOpen((o) => !o)}
        className={cn("flex min-w-0 items-center gap-2 text-left", hasText && "cursor-pointer hover:text-foreground")}
        aria-expanded={hasText ? open : undefined}
      >
        <Icon className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium text-foreground/80">{tool.name}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px]">{tool.summary}</span>
        {r?.isError && <span className="shrink-0 rounded bg-destructive/15 px-1.5 text-[11px] text-destructive">失败</span>}
        {hasText && <ChevronRightIcon className={cn("size-3 shrink-0 transition-transform", open && "rotate-90")} />}
      </button>
      {hasText && open && (
        <div className="group/out relative">
          <pre
            className={cn(
              "max-h-64 overflow-auto rounded-md bg-background/60 px-2.5 py-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap select-text [overflow-wrap:anywhere]",
              r!.isError ? "text-destructive" : "text-foreground/80",
            )}
          >
            {r!.text}
          </pre>
          <CopyButton text={r!.text} label="复制输出" className="absolute top-1 right-1 bg-card/80 opacity-0 transition-opacity group-hover/out:opacity-100 [@media(hover:none)]:opacity-100" />
        </div>
      )}
      {r?.images?.map((src) => <InlineImage key={src} src={src} />)}
    </div>
  );
}

/** AI 产出的图片（工具结果里的截图等）：内联显示，点击放大。 */
function InlineImage({ src }: { src: string }) {
  const [open, setOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <ImageOffIcon className="size-3.5" />
        图片已不在缓存里
      </div>
    );
  }
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="self-start overflow-hidden rounded-lg border bg-muted/40" aria-label="放大查看图片">
        <img src={src} alt="" loading="lazy" onError={() => setFailed(true)} className="max-h-72 max-w-full cursor-zoom-in object-contain" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-[min(96vw,1400px)] gap-2 p-2 sm:max-w-[min(96vw,1400px)]">
          <DialogTitle className="sr-only">图片</DialogTitle>
          <DialogDescription className="sr-only">放大查看 AI 产出的图片</DialogDescription>
          <a href={src} target="_blank" rel="noreferrer" title="在新标签页打开原图">
            <img src={src} alt="" className="max-h-[85vh] w-full rounded-md object-contain" />
          </a>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** 工具调用全部内联显示（与 Claude Code 终端里一致），输出和图片跟在各自的调用下面。 */
function ToolGroup({ tools }: { tools: ToolEntry[] }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
      {tools.map((t) => (
        <ToolRow key={t.id} tool={t} />
      ))}
    </div>
  );
}
