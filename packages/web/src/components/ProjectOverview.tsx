import type { ProjectView } from "@projdeck/shared";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleIcon,
  CircleDotIcon,
  FileTextIcon,
  FlaskConicalIcon,
  GitBranchIcon,
  LaptopIcon,
  ListChecksIcon,
  MessagesSquareIcon,
  MonitorIcon,
  RocketIcon,
  ServerIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { useRoomPurposes } from "@/lib/chatRoomProjects.ts";
import { parseServerItems, parseTasks, plain, stripMarkers, taskProgress, type ServerIcon as ServerIconKey, type TaskItem } from "@/lib/projectDoc.ts";
import { cn } from "@/lib/utils";
import { Markdown } from "./Markdown.tsx";
import { TodoActions } from "./ProjectTasks.tsx";

const SERVER_ICONS: Record<ServerIconKey, typeof ServerIcon> = {
  repo: GitBranchIcon,
  dev: LaptopIcon,
  deploy: RocketIcon,
  server: ServerIcon,
  test: FlaskConicalIcon,
  other: CircleDotIcon,
};

/** 一块带图标标题的卡片。 */
function Card(props: { icon: ReactNode; title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("flex flex-col gap-2.5 rounded-xl border bg-card/50 p-3.5", props.className)}>
      <header className="flex items-center gap-2 text-sm font-medium">
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground [&_svg]:size-3.5">{props.icon}</span>
        <span className="flex-1">{props.title}</span>
        {props.action}
      </header>
      {props.children}
    </section>
  );
}

/** 进度条：已完成占多少。 */
export function ProgressBar({ percent, className }: { percent: number; className?: string }) {
  return (
    <div role="progressbar" aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100} className={cn("h-2 w-full overflow-hidden rounded-full bg-muted", className)}>
      <div className="h-full rounded-full bg-status-done transition-[width] duration-500 ease-out" style={{ width: `${percent}%` }} />
    </div>
  );
}

function Stat({ icon, n, label, tone }: { icon: ReactNode; n: number; label: string; tone?: "working" | "blocked" }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full border bg-background/60 px-2.5 py-1 text-xs [&_svg]:size-3.5", tone === "working" && "border-status-working/40 text-status-working", tone === "blocked" && "border-status-blocked/40 text-status-blocked")}>
      {icon}
      <span className="font-medium tabular-nums">{n}</span>
      <span className="text-muted-foreground">{label}</span>
    </span>
  );
}

function TodoRow({ t, actions }: { t: TaskItem; actions?: ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      <CircleIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]" title={plain(t.text)}>
        {plain(t.text)}
      </span>
      {actions}
    </li>
  );
}

/** 进行中的一条：转圈图标，后面是谁在做、从哪天开始。 */
function DoingRow({ t, actions }: { t: TaskItem; actions?: ReactNode }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      <Spinner className="mt-0.5 size-4 shrink-0 text-status-working" />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 [overflow-wrap:anywhere]" title={plain(t.text)}>
          {plain(t.text)}
        </span>
        {(t.who || t.since) && <span className="text-xs text-muted-foreground">{[t.who, t.since && `${t.since} 开始`].filter(Boolean).join(" · ")}</span>}
      </span>
      {actions}
    </li>
  );
}

function DoneRow({ t }: { t: TaskItem }) {
  return (
    <li className="flex items-start gap-2 text-sm">
      <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-status-done" />
      <span className="min-w-0 flex-1">
        {t.date && <span className="mr-1.5 inline-block rounded bg-muted px-1.5 text-[11px] leading-5 text-muted-foreground tabular-nums">{t.date}</span>}
        <span className="line-clamp-2 [overflow-wrap:anywhere]" title={plain(t.text)}>
          {plain(t.text)}
        </span>
      </span>
    </li>
  );
}

/** 项目页概览：不是整篇 Markdown，而是几张卡片 —— 概况、任务进度、最近完成、服务器与连接、聊天室，完整的 PROJECT.md 折叠在最下面。 */
export function OverviewDashboard(props: {
  project: ProjectView;
  doc: { content: string | null; exists: boolean };
  counts: { chats: number; remotes: number; working: number; blocked: number };
  /** 现在正在工作的对话（标题），和「进行中」任务一起显示在「正在进行」里。 */
  workingSessions?: string[];
  rooms: string[];
  onSettings: () => void;
  onTab: (tab: string) => void;
  banner?: ReactNode;
}) {
  const { project, doc, counts } = props;
  const purposes = useRoomPurposes();
  const [expanded, setExpanded] = useState(false);
  const [showDoc, setShowDoc] = useState(false);
  const tasks = doc.content ? parseTasks(doc.content) : { todo: [], doing: [], done: [] };
  const progress = taskProgress(tasks);
  const servers = doc.content ? parseServerItems(doc.content) : [];
  const machines = project.machines ?? [];
  const recent = [...tasks.done].reverse().slice(0, 4);

  return (
    <>
      {props.banner}
      {project.description && (
        <Card icon={<FileTextIcon />} title="项目概况">
          <p className={cn("text-sm leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap", !expanded && "line-clamp-3")}>{project.description}</p>
          {project.description.length > 90 && (
            <button className="self-start text-xs text-muted-foreground hover:text-foreground" onClick={() => setExpanded((v) => !v)}>
              {expanded ? "收起" : "展开全文"}
            </button>
          )}
          <div className="flex flex-wrap gap-1.5">
            <Stat icon={<MessagesSquareIcon />} n={counts.chats} label="对话" />
            <Stat icon={<MonitorIcon />} n={machines.length} label="机器" />
            <Stat icon={<MessagesSquareIcon />} n={props.rooms.length} label="聊天室" />
            {counts.working > 0 && <Stat icon={<Spinner className="size-3.5" />} n={counts.working} label="工作中" tone="working" />}
            {counts.blocked > 0 && <Stat icon={<TriangleAlertIcon />} n={counts.blocked} label="需处理" tone="blocked" />}
          </div>
        </Card>
      )}

      {doc.content === null ? (
        <Spinner className="mx-auto my-6 text-muted-foreground" />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {(tasks.doing.length > 0 || (props.workingSessions?.length ?? 0) > 0) && (
            <Card
              icon={<Spinner />}
              title={`正在进行 ${tasks.doing.length + (props.workingSessions?.length ?? 0)}`}
              className="border-status-working/30 md:col-span-2"
              action={
                <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => props.onTab("tasks")}>
                  任务 →
                </button>
              }
            >
              <ul className="flex flex-col gap-2">
                {tasks.doing.map((t, i) => (
                  <DoingRow key={`t${i}`} t={t} />
                ))}
                {(props.workingSessions ?? []).map((title, i) => (
                  <li key={`s${i}`} className="flex items-start gap-2 text-sm text-muted-foreground">
                    <MessagesSquareIcon className="mt-0.5 size-4 shrink-0" />
                    <span className="min-w-0 flex-1 truncate">对话在工作：{title}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          <Card
            icon={<ListChecksIcon />}
            title="任务进度"
            action={
              <button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => props.onTab("tasks")}>
                全部 →
              </button>
            }
          >
            {progress ? (
              <>
                <div className="flex items-baseline gap-2">
                  <span className="text-2xl font-semibold tabular-nums">{progress.percent}%</span>
                  <span className="text-xs text-muted-foreground">
                    已完成 {progress.done} / 共 {progress.total}
                    {tasks.doing.length > 0 && `（进行中 ${tasks.doing.length}）`}
                  </span>
                </div>
                <ProgressBar percent={progress.percent} />
                {tasks.todo.length > 0 ? (
                  <ul className="flex flex-col gap-1.5">
                    {tasks.todo.slice(0, 3).map((t, i) => (
                      <TodoRow key={i} t={t} />
                    ))}
                    {tasks.todo.length > 3 && <li className="pl-6 text-xs text-muted-foreground">还有 {tasks.todo.length - 3} 项待办</li>}
                  </ul>
                ) : (
                  <p className="text-sm text-status-done">待办都做完了</p>
                )}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">还没有任务记录。agent 做完事会在 PROJECT.md 里写，这里就出现进度。</p>
            )}
          </Card>

          <Card icon={<CheckCircle2Icon />} title="最近完成">
            {recent.length === 0 ? <p className="text-sm text-muted-foreground">还没有完成的记录。</p> : <ul className="flex flex-col gap-2">{recent.map((t, i) => <DoneRow key={i} t={t} />)}</ul>}
          </Card>

          <Card icon={<ServerIcon />} title="服务器与连接" action={<button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => props.onTab("remote")}>机器 →</button>}>
            {machines.length === 0 && servers.length === 0 ? (
              <p className="text-sm text-muted-foreground">还没有登记。绑定客户机器，或在 PROJECT.md 里手写。</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {machines.map((m) => (
                  <li key={m.id} className="flex items-center gap-2 text-sm">
                    <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{m.name}</span>
                    <span className="text-xs text-muted-foreground">{[m.os, m.rustdeskId].filter(Boolean).join(" · ")}</span>
                  </li>
                ))}
                {servers.map((s, i) => {
                  const Icon = SERVER_ICONS[s.icon];
                  return (
                    <li key={i} className="flex items-start gap-2 text-sm">
                      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <span className="min-w-0 flex-1">
                        <span className="font-medium">{s.label}</span>
                        <span className="line-clamp-2 text-xs text-muted-foreground [overflow-wrap:anywhere]" title={s.text}>
                          {s.text}
                        </span>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card icon={<MessagesSquareIcon />} title="聊天室" action={<button className="text-xs text-muted-foreground hover:text-foreground" onClick={() => props.onTab("rooms")}>管理 →</button>}>
            {props.rooms.length === 0 ? (
              <p className="text-sm text-muted-foreground">这个项目还没有聊天室。</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {props.rooms.map((r) => (
                  <li key={r} className="flex items-start gap-2 text-sm">
                    <MessagesSquareIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="font-medium">{r === "general" ? "大厅" : `# ${r}`}</span>
                      <span className="line-clamp-2 block text-xs text-muted-foreground">{purposes[r] ?? "（还没写用途）"}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}

      {doc.exists && doc.content && (
        <div className="rounded-xl border">
          <button className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-sm text-muted-foreground hover:text-foreground" onClick={() => setShowDoc((v) => !v)} aria-expanded={showDoc}>
            <FileTextIcon className="size-4" />
            <span className="flex-1">查看完整 PROJECT.md</span>
            <ChevronDownIcon className={cn("size-4 transition-transform", showDoc && "rotate-180")} />
          </button>
          {showDoc && (
            <div className="border-t p-3.5">
              <Markdown text={stripMarkers(doc.content)} className="markdown text-sm" />
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** 「任务」栏：进度条加待办、已完成两组（带图标和日期），不是一整篇文字。 */
export function TasksPanel(props: { project: ProjectView; content: string | null; exists: boolean; header?: ReactNode; onChanged?: () => void }) {
  if (props.content === null) return <Spinner className="mx-auto my-6 text-muted-foreground" />;
  const tasks = parseTasks(props.content);
  const progress = taskProgress(tasks);
  return (
    <>
      {props.header}
      {!props.exists || !progress ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">还没有任务记录。新建任务，或让 agent 做完事后在 PROJECT.md 的「任务记录」里写。</p>
      ) : (
        <Card icon={<ListChecksIcon />} title="进度">
          <div className="flex items-baseline gap-2">
            <span className="text-3xl font-semibold tabular-nums">{progress.percent}%</span>
            <span className="text-sm text-muted-foreground">
              已完成 {progress.done} / 共 {progress.total}
              {tasks.doing.length > 0 && `（进行中 ${tasks.doing.length}）`}
            </span>
          </div>
          <ProgressBar percent={progress.percent} />
        </Card>
      )}
      {tasks.doing.length > 0 && (
        <Card icon={<Spinner />} title={`进行中 ${tasks.doing.length}`} className="border-status-working/30">
          <ul className="flex flex-col gap-2">{tasks.doing.map((t, i) => <DoingRow key={i} t={t} actions={<TodoActions project={props.project} title={t.text} onChanged={props.onChanged} doing />} />)}</ul>
        </Card>
      )}
      {tasks.todo.length > 0 && (
        <Card icon={<CircleIcon />} title={`待办 ${tasks.todo.length}`}>
          <ul className="flex flex-col gap-2">{tasks.todo.map((t, i) => <TodoRow key={i} t={t} actions={<TodoActions project={props.project} title={t.text} onChanged={props.onChanged} />} />)}</ul>
        </Card>
      )}
      {tasks.done.length > 0 && (
        <Card icon={<CheckCircle2Icon />} title={`已完成 ${tasks.done.length}`}>
          <ul className="flex flex-col gap-2">{[...tasks.done].reverse().map((t, i) => <DoneRow key={i} t={t} />)}</ul>
        </Card>
      )}
    </>
  );
}

export { Button };
