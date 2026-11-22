import type { ProjectView, SessionKind } from "@projdeck/shared";
import { ArrowLeftIcon, FileTextIcon, FolderOpenIcon, PlusIcon, Settings2Icon, TriangleAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { api } from "../api.ts";
import { countOpenTasks, extractSection, stripMarkers } from "@/lib/projectDoc.ts";
import { AGENT_KINDS, markLaunching } from "@/lib/session";
import { categoryOf, type Category } from "@/lib/sessionCategory.ts";
import { sortProjectSessions } from "@/lib/sessionOrder";
import { cn } from "@/lib/utils";
import { useLive, useWide } from "../live.ts";
import { openFiles, openProject, openSession } from "../router.ts";
import { RoomList, RoomNameDialog, useGroupedRooms } from "./ChatRoomList.tsx";
import { Markdown } from "./Markdown.tsx";
import { BoundMachines } from "./ProjectMachines.tsx";
import { AgentPickerDialog, SessionRow } from "./Overview.tsx";
import { ProjectSettingsDialog } from "./ProjectSettings.tsx";

const fail = (err: unknown) => toast.error((err as Error).message);

export const PROJECT_TABS = [
  { value: "overview", label: "概览" },
  { value: "chats", label: "对话" },
  { value: "remote", label: "远程" },
  { value: "rooms", label: "聊天室" },
  { value: "tasks", label: "任务" },
] as const;
type Tab = (typeof PROJECT_TABS)[number]["value"];

/** 项目文件夹里的 PROJECT.md：打开时读一次，之后每 8 秒和回到窗口时刷新（agent 会在里面写任务记录）。 */
function useProjectDoc(projectId: string): { content: string | null; exists: boolean; reload: () => void } {
  const [state, setState] = useState<{ content: string | null; exists: boolean }>({ content: null, exists: false });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api.projectDoc(projectId).then(
        (r) => alive && setState((cur) => (cur.content === r.content && cur.exists === r.exists ? cur : { content: r.content, exists: r.exists })),
        () => {},
      );
    void load();
    const t = setInterval(load, 8000);
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener("focus", onFocus);
    };
  }, [projectId, tick]);
  return { ...state, reload: () => setTick((n) => n + 1) };
}

/** 项目页：点项目进来，概览、对话、远程、聊天室、任务都在这里看和新开。 */
export function ProjectPage({ projectId, tab }: { projectId: string; tab: string }) {
  const { overview } = useLive();
  const wide = useWide();
  const project = overview?.projects.find((p) => p.id === projectId);
  const doc = useProjectDoc(projectId);
  const rooms = useGroupedRooms().byProject[projectId] ?? [];
  const [settings, setSettings] = useState(false);

  if (!overview) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner className="size-6 text-muted-foreground" />
      </div>
    );
  }
  if (!project) {
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyTitle>找不到这个项目</EmptyTitle>
          <EmptyDescription>它可能已经被取消登记。</EmptyDescription>
        </EmptyHeader>
        <Button onClick={() => openSession(null)}>返回</Button>
      </Empty>
    );
  }

  const sessions = project.sessions.filter((s) => !s.hidden && !(s.kind === "harness" && s.title.startsWith("空会话")));
  const by = (c: Category) => sessions.filter((s) => categoryOf(s) === c);
  const open = doc.content ? countOpenTasks(doc.content) : 0;
  const current = (PROJECT_TABS.find((t) => t.value === tab)?.value ?? "overview") as Tab;
  const count: Record<Tab, number | null> = { overview: null, chats: by("chat").length, remote: by("remote").length, rooms: rooms.length, tasks: open };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-start gap-2 border-b px-3 pt-[calc(0.6rem+env(safe-area-inset-top))] pb-2">
        {!wide && (
          <Button variant="ghost" size="icon" aria-label="返回" onClick={() => openSession(null)}>
            <ArrowLeftIcon />
          </Button>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-base font-semibold">{project.note || project.name}</h1>
          <div className="truncate font-mono text-xs text-muted-foreground">{project.path.replace(/^\/home\/[^/]+/, "~")}</div>
        </div>
        <Button variant="ghost" size="icon-sm" aria-label="项目文件" title="项目文件" onClick={() => openFiles(project.id)}>
          <FolderOpenIcon />
        </Button>
        <Button variant="ghost" size="icon-sm" aria-label="项目设置" title="项目设置" onClick={() => setSettings(true)}>
          <Settings2Icon />
        </Button>
      </header>

      <nav role="tablist" aria-label="项目栏目" className="flex gap-1 overflow-x-auto border-b px-2 py-1.5 [scrollbar-width:none]">
        {PROJECT_TABS.map((t) => (
          <button
            key={t.value}
            role="tab"
            aria-selected={current === t.value}
            onClick={() => openProject(project.id, t.value)}
            className={cn(
              "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-sm transition-colors",
              current === t.value ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60",
            )}
          >
            {t.label}
            {(count[t.value] ?? 0) > 0 && <span className="rounded-full bg-foreground/10 px-1.5 text-[10px] leading-4 tabular-nums">{count[t.value]}</span>}
          </button>
        ))}
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
        <div className="mx-auto flex max-w-3xl flex-col gap-3">
          {current === "overview" && <Overview project={project} doc={doc} onSettings={() => setSettings(true)} />}
          {current === "chats" && <Chats project={project} sessions={by("chat")} />}
          {current === "remote" && <Remote project={project} sessions={by("remote")} />}
          {current === "rooms" && <Rooms project={project} rooms={rooms} />}
          {current === "tasks" && <Tasks content={doc.content} exists={doc.exists} />}
        </div>
      </div>
      <ProjectSettingsDialog project={project} open={settings} onOpenChange={setSettings} />
    </div>
  );
}

function Overview({ project, doc, onSettings }: { project: ProjectView; doc: ReturnType<typeof useProjectDoc>; onSettings: () => void }) {
  // 旧项目：让 Claude 读项目、把简介、服务器、已完成和待办补进 PROJECT.md；新开的对话会出现在「对话」栏里
  const [filling, setFilling] = useState(false);
  const fill = async () => {
    setFilling(true);
    try {
      const { paneId } = await api.backfillProjectDocs(project.id);
      toast.success("已新开一个 Claude 对话在补 PROJECT.md，补完这里会自动出现简介");
      openSession(paneId);
    } catch (err) {
      fail(err);
    } finally {
      setFilling(false);
    }
  };
  return (
    <>
      {!project.description ? (
        <div role="alert" className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-sm">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-500" />
          <div className="flex-1">
            <div className="font-medium">这个项目还没有描述</div>
            <div className="text-muted-foreground">可以让 Claude 读项目自动补全（简介、服务器怎么连、已完成和待办），也可以自己写几句。补完后项目文件夹里会有 PROJECT.md，agent 开工前会先读它。</div>
          </div>
          <div className="flex shrink-0 flex-col gap-1.5">
            <Button size="sm" disabled={filling} onClick={() => void fill()}>
              {filling ? <Spinner /> : null}让 Claude 补全
            </Button>
            <Button size="sm" variant="outline" onClick={onSettings}>
              自己写
            </Button>
          </div>
        </div>
      ) : (
        <p className="rounded-lg border bg-secondary/30 p-3 text-sm leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{project.description}</p>
      )}
      {doc.content === null ? (
        <Spinner className="mx-auto my-6 text-muted-foreground" />
      ) : doc.exists ? (
        <div className="rounded-lg border p-3">
          <div className="mb-2 flex items-center gap-1.5 text-xs text-muted-foreground">
            <FileTextIcon className="size-3.5" /> PROJECT.md（agent 做完事会在「任务记录」里写；每 8 秒刷新）
          </div>
          <Markdown text={stripMarkers(doc.content)} className="text-sm" />
        </div>
      ) : project.description ? (
        <p className="text-sm text-muted-foreground">项目文件夹里还没有 PROJECT.md。在设置里点一次「保存」就会生成。</p>
      ) : null}
    </>
  );
}

function useStartSession(project: ProjectView) {
  const { overview } = useLive();
  const [picking, setPicking] = useState(false);
  const agents = AGENT_KINDS.filter((k) => (k !== "harness" || overview?.harness?.configured) && (k !== "agyDesktop" || overview?.agyDesktop?.acpReady));
  const start = async (kind: SessionKind) => {
    try {
      const { paneId } = await api.startSession(project.id, kind);
      if (kind !== "shell") markLaunching(paneId);
      openSession(paneId);
    } catch (err) {
      fail(err);
    }
  };
  const dialog = (
    <AgentPickerDialog
      open={picking}
      onOpenChange={setPicking}
      agents={agents}
      onPick={(k) => {
        setPicking(false);
        void start(k);
      }}
    />
  );
  return { openPicker: () => setPicking(true), dialog };
}

function Chats({ project, sessions }: { project: ProjectView; sessions: ProjectView["sessions"] }) {
  const { openPicker, dialog } = useStartSession(project);
  const sorted = sortProjectSessions(sessions, "status");
  return (
    <>
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">这个项目里的 agent 对话</span>
        <Button size="sm" onClick={openPicker}>
          <PlusIcon /> 新开对话
        </Button>
      </div>
      {sorted.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">还没有对话，点右上角「新开对话」。</p>
      ) : (
        <div className="flex flex-col gap-0.5">
          {sorted.map((s) => (
            <SessionRow key={s.paneId} session={s} project={project} active={false} />
          ))}
        </div>
      )}
      {dialog}
    </>
  );
}

function Remote({ project, sessions }: { project: ProjectView; sessions: ProjectView["sessions"] }) {
  const sorted = sortProjectSessions(sessions, "status");
  return (
    <>
      <BoundMachines project={project} />
      <div className="text-sm text-muted-foreground">远程对话（在这个项目里连过机器的对话）</div>
      {sorted.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">还没有远程对话。点上面机器旁边的「连接」就会新开一个。</p>
      ) : (
        <div className="flex flex-col gap-0.5">
          {sorted.map((s) => (
            <SessionRow key={s.paneId} session={s} project={project} active={false} />
          ))}
        </div>
      )}
    </>
  );
}

function Rooms({ project, rooms }: { project: ProjectView; rooms: string[] }) {
  const [creating, setCreating] = useState(false);
  return (
    <>
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">属于这个项目的聊天室</span>
        <Button size="sm" onClick={() => setCreating(true)}>
          <PlusIcon /> 新建聊天室
        </Button>
      </div>
      {rooms.length === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">还没有聊天室。新建一个，或在侧栏聊天室行的「⋯」里把已有的移进来。</p>
      ) : (
        <RoomList rooms={rooms} inProject />
      )}
      <RoomNameDialog mode="create" projectId={project.id} open={creating} onOpenChange={setCreating} />
    </>
  );
}

function Tasks({ content, exists }: { content: string | null; exists: boolean }) {
  if (content === null) return <Spinner className="mx-auto my-6 text-muted-foreground" />;
  const section = exists ? extractSection(content, "## 任务记录") : null;
  if (!section) return <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">PROJECT.md 里还没有「任务记录」。在项目设置里保存一次描述就会生成。</p>;
  return (
    <div className="rounded-lg border p-3">
      <Markdown text={stripMarkers(section)} className="text-sm" />
    </div>
  );
}
