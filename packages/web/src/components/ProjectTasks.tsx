import type { ProjectView, SessionKind } from "@projdeck/shared";
import { CheckIcon, PlayIcon, PlusIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { api } from "../api.ts";
import { cn } from "@/lib/utils";
import { openSession } from "../router.ts";
import { AgentIcon } from "./AgentIcon.tsx";

const fail = (err: unknown) => toast.error((err as Error).message);

/** 能接任务的 agent。 */
export const TASK_AGENTS: { kind: SessionKind; label: string }[] = [
  { kind: "claude", label: "Claude Code" },
  { kind: "codex", label: "Codex" },
  { kind: "harness", label: "DeepSeek" },
];

/** 交给 agent：新开一个对话去做这一条，做完它会在 PROJECT.md 里把任务移到「已完成」。 */
export async function handOff(project: ProjectView, title: string, kind: SessionKind, note?: string): Promise<void> {
  const { paneId } = await api.startTask(project.id, title, kind, note);
  toast.success("已新开对话去做这个任务");
  openSession(paneId);
}

/** 新建任务：写进 PROJECT.md 的待办；可以顺便交给一个 agent。 */
export function NewTaskDialog(props: { project: ProjectView; open: boolean; onOpenChange: (o: boolean) => void; onChanged?: () => void }) {
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [agent, setAgent] = useState<SessionKind | "none">("none");
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (title.trim().length < 2 || busy) return;
    setBusy(true);
    try {
      if (agent === "none") {
        await api.addTask(props.project.id, title.trim(), note.trim() || undefined);
        toast.success("已记到 PROJECT.md 的待办里");
      } else {
        await handOff(props.project, title.trim(), agent, note.trim() || undefined);
      }
      setTitle("");
      setNote("");
      setAgent("none");
      props.onOpenChange(false);
      props.onChanged?.(); // 马上重新读 PROJECT.md，任务栏不用等下一次刷新
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={(o) => !busy && props.onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>新建任务</DialogTitle>
          <DialogDescription>会写进项目文件夹里 PROJECT.md 的「待办」。交给 agent 的话，它做完会自己把这一条移到「已完成」并写清楚做了什么。</DialogDescription>
        </DialogHeader>
        <Input autoFocus aria-label="任务标题" placeholder="要做什么（一句话）" value={title} onChange={(e) => setTitle(e.target.value)} />
        <Textarea aria-label="任务说明" rows={3} placeholder="补充说明（可选）：背景、要求、验收标准" value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="交给谁">
          <span className="text-xs text-muted-foreground">交给谁做</span>
          <div className="grid grid-cols-2 gap-1.5">
            <Choice selected={agent === "none"} onSelect={() => setAgent("none")}>
              只记到待办
            </Choice>
            {TASK_AGENTS.map((a) => (
              <Choice key={a.kind} selected={agent === a.kind} onSelect={() => setAgent(a.kind)}>
                <AgentIcon kind={a.kind} size="xs" />
                {a.label}
              </Choice>
            ))}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={busy || title.trim().length < 2} onClick={() => void submit()}>
            {busy && <Spinner />}
            {agent === "none" ? "记下来" : "建任务并开始"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Choice(props: { selected: boolean; onSelect: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={props.selected}
      onClick={props.onSelect}
      className={cn("flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm transition-colors", props.selected ? "border-primary/50 bg-primary/10" : "hover:bg-accent")}
    >
      {props.children}
    </button>
  );
}

/** 待办每一行右边的操作：交给 agent、标记完成。 */
export function TodoActions({ project, title, onChanged, doing }: { project: ProjectView; title: string; onChanged?: () => void; /** 进行中的任务：已经有人在做，只给「标记完成」。 */ doing?: boolean }) {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onChanged?.();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {!doing && (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon-sm" variant="ghost" disabled={busy} aria-label={`交给 agent：${title}`} title="交给 agent 去做">
            {busy ? <Spinner /> : <PlayIcon />}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {TASK_AGENTS.map((a) => (
            <DropdownMenuItem key={a.kind} onSelect={() => void run(() => handOff(project, title, a.kind))}>
              <AgentIcon kind={a.kind} size="xs" />
              {a.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      )}
      <Button
        size="icon-sm"
        variant="ghost"
        disabled={busy}
        aria-label={`标记完成：${title}`}
        title="标记完成（移到已完成）"
        onClick={() => void run(() => api.completeTask(project.id, title).then(() => toast.success("已移到已完成")))}
      >
        <CheckIcon />
      </Button>
    </div>
  );
}

/** 任务栏顶部：标题 + 新建任务。 */
export function TasksHeader({ project, onChanged }: { project: ProjectView; onChanged?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex items-center justify-between">
      <span className="text-sm text-muted-foreground">任务写在 PROJECT.md 里，agent 做完会自己更新</span>
      <Button size="sm" onClick={() => setOpen(true)}>
        <PlusIcon /> 新建任务
      </Button>
      <NewTaskDialog project={project} open={open} onOpenChange={setOpen} onChanged={onChanged} />
    </div>
  );
}
