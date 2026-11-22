import type { AgentKind, ArchivedSession, CcSwitchStatus, Overview, ProjectView, Session, SessionKind } from "@projdeck/shared";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  ArrowRightLeftIcon,
  SmartphoneIcon,
  FolderInputIcon,
  FolderOpenIcon,
  GripVerticalIcon,
  InboxIcon,
  PlusIcon,
  Settings2Icon,
  SettingsIcon,
  Trash2Icon,
  XCircleIcon,
  PencilIcon,
  MessagesSquareIcon,
} from "lucide-react";
import { Eye, EyeOff, Plus, X } from "lucide";
import { MorphIcon } from "morphicons/react";
import {
  closestCenter,
  DndContext,
  pointerWithin,
  PointerSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuTrigger } from "@/components/ui/context-menu";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { copyText } from "@/lib/clipboard";
import { setDevicePref } from "@/lib/devicePrefs";
import { isTouchDevice, useSwipeReveal } from "@/lib/swipe";
import {
  PROJECT_SORTS,
  sortProjects,
  sortProjectSessions,
  sortUnassigned,
  UNASSIGNED_SORTS,
  useProjectSort,
  useUnassignedSort,
  type ProjectSort,
} from "@/lib/sessionOrder";
import { AGENT_KINDS, KIND_LABEL, markLaunching, STATUS_LABEL, statusRank } from "@/lib/session";
import { formatDateTime, useTimeZone } from "@/lib/time";
import { cn } from "@/lib/utils";
import { api } from "../api.ts";
import { useLive } from "../live.ts";
import { CATEGORY_LABEL, categoryOf, matchesFilter, type Category, type Filter } from "../lib/sessionCategory.ts";
import { useFlip } from "../lib/flip.ts";
import { openCcSwitch, openChatRoom, openDeepSeek, openDevices, openFiles, openHarness, openProject, openSession } from "../router.ts";
import { AddProjectDialog } from "./AddProject.tsx";
import { InlineInput } from "./InlineInput.tsx";
import { AgentIcon } from "./AgentIcon.tsx";
import { RoomList, RoomNameDialog, RoomsView, useGroupedRooms } from "./ChatRoomList.tsx";
import { confirmDialog } from "./Confirm.tsx";
import { ProjectSettingsDialog } from "./ProjectSettings.tsx";
import { SettingsDialog } from "./SettingsDialog.tsx";

const fail = (err: unknown) => toast.error((err as Error).message);

/** 鼠标悬停才出现的操作；触屏设备没有悬停，始终显示。 */
const HOVER_REVEAL = "opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:opacity-100";
/** 会话行的操作按钮：鼠标悬停时出现；触屏上不显示，改为左滑露出（见 useSwipeReveal）、长按出菜单。 */
const ROW_ACTIONS = "opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 [@media(hover:none)]:hidden";
/** 左滑露出的按钮宽度。 */
const SWIPE_BUTTON = 72;

const shortPath = (p: string) => p.replace(/^\/home\/[^/]+/, "~");

const FILTER_KEY = "projdeck:sidebar-filter";
const FILTERS: { value: Filter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "chat", label: "对话" },
  { value: "remote", label: "远程" },
  { value: "room", label: "聊天室" },
];
const loadFilter = (): Filter => {
  const v = localStorage.getItem(FILTER_KEY);
  return FILTERS.some((f) => f.value === v) ? (v as Filter) : "all";
};

export function OverviewPage({ activePane, activeFiles, enter }: { activePane: string | null; activeFiles: string | null; enter?: string }) {
  const { overview } = useLive();
  // 筛选只决定显示哪几类，分组仍然按项目；归档是右上角的小图标，点开看归档
  const [filter, setFilterState] = useState<Filter>(loadFilter);
  const setFilter = (f: Filter) => {
    localStorage.setItem(FILTER_KEY, f);
    setFilterState(f);
  };
  const [archive, setArchive] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [adding, setAdding] = useState(false);
  const [settings, setSettings] = useState(false);
  // 装了 CC Switch 才显示它的入口
  const [ccswitch, setCcswitch] = useState<CcSwitchStatus | null>(null);
  useEffect(() => void api.ccswitch().then(setCcswitch, () => undefined), []);

  if (!overview) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner className="size-6 text-muted-foreground" />
      </div>
    );
  }

  // 空会话只放在「DeepSeek 对话」总览里，不塞进项目/未归属列表。
  const baseVisible = (s: Session) => (s.kind !== "harness" || !s.title.startsWith("空会话")) && (showHidden || !s.hidden);
  const visible = (s: Session) => baseVisible(s) && matchesFilter(s, filter);
  const hiddenCount = [...overview.projects.flatMap((p) => p.sessions), ...overview.unassigned].filter((s) => s.hidden).length;
  const unassigned = overview.unassigned.filter(visible);
  // 各类的数量（不受当前筛选影响），显示在筛选按钮上
  const allSessions = [...overview.projects.flatMap((p) => p.sessions), ...overview.unassigned].filter(baseVisible);
  const countOf = (c: Category) => allSessions.filter((s) => categoryOf(s) === c).length;
  const archivedCount = overview.archived.length + overview.projects.filter((p) => p.archived).length;

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col", enter)}>
      {/* 左边切换列表，右边操作。放不下一行时（侧栏、手机）操作按钮换到上面单独一行（wrap-reverse），切换标签不被挤掉字 */}
      <header className="flex flex-wrap-reverse items-center gap-x-1 gap-y-1.5 px-3 pt-[calc(0.75rem+env(safe-area-inset-top))] pb-2">
        <Tabs value={filter} onValueChange={(v) => {
            setFilter(v as Filter);
            setArchive(false);
            // 切到「聊天室」时右边直接显示聊天室页面
            if (v === "room" && location.hash !== "#/chat") openChatRoom();
          }} className="min-w-[13rem] flex-1">
          <TabsList className="w-full">
            {FILTERS.map((f) => (
              <TabsTrigger key={f.value} value={f.value}>
                {f.label}
                {(f.value === "chat" || f.value === "remote") && countOf(f.value) > 0 && <Count n={countOf(f.value)} />}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="ml-auto flex shrink-0 items-center">
          {hiddenCount > 0 && (
            <IconAction label={showHidden ? "不显示隐藏的会话" : `显示隐藏的会话（${hiddenCount}）`} onClick={() => setShowHidden(!showHidden)}>
              <MorphIcon icon={showHidden ? Eye : EyeOff} />
            </IconAction>
          )}
          <IconAction label={archive ? "返回会话列表" : `归档（${archivedCount}）`} onClick={() => setArchive(!archive)} className={cn("relative", archive && "bg-accent")}>
            <ArchiveIcon />
            {archivedCount > 0 && !archive && <span className="absolute -top-0.5 -right-0.5 min-w-3.5 rounded-full bg-foreground/15 px-1 text-center text-[9px] leading-3.5 tabular-nums">{archivedCount}</span>}
          </IconAction>
          {ccswitch?.installed && (
            <IconAction label="CC Switch：用量、切换供应商" onClick={() => openCcSwitch()}>
              <ArrowRightLeftIcon />
            </IconAction>
          )}
          <IconAction label="DeepSeek 对话" onClick={openDeepSeek}>
            <AgentIcon kind="harness" size="xs" />
          </IconAction>
          <IconAction label="AI 聊天室：让 Claude、Codex 等一起讨论" onClick={openChatRoom}>
            <MessagesSquareIcon />
          </IconAction>
          <IconAction label="设备：连进来的手机" onClick={() => openDevices()}>
            <SmartphoneIcon />
          </IconAction>
          <IconAction label="设置" onClick={() => setSettings(true)}>
            <SettingsIcon />
          </IconAction>
          <IconAction label="添加项目" primary onClick={() => setAdding(true)}>
            <MorphIcon icon={adding ? X : Plus} />
          </IconAction>
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
        {/* 切换标签时内容轻轻上浮（key 变了才重新播放） */}
        <div key={archive ? "archive" : filter} className="motion-rise">
          {archive ? (
            <ArchivedTab overview={overview} />
          ) : filter === "room" ? (
            <RoomsView projectNames={Object.fromEntries(overview.projects.map((p) => [p.id, p.note || p.name]))} />
          ) : (
            <>
              <ProjectsTab
                overview={overview}
                visible={visible}
                activePane={activePane}
                activeFiles={activeFiles}
                onAdd={() => setAdding(true)}
                hideEmpty={filter !== "all"}
                categories={filter === "all"}
                showRooms={filter === "all"}
                tempCount={unassigned.length}
              />
              {/* 没绑项目的、随手用一下的会话放在最下面的「临时」里 */}
              {(filter === "all" || unassigned.length > 0) && (
                <section className="mt-4 rounded-xl border border-dashed border-border/70 p-1.5" aria-label="临时">
                  <div className="flex items-center gap-1.5 px-2 py-1 text-sm font-semibold">
                    临时<span className="text-xs font-normal text-muted-foreground">没绑项目的，用完可以直接归档</span>
                  </div>
                  {filter === "all" && <TempRooms />}
                  <UnassignedTab sessions={unassigned} activePane={activePane} />
                </section>
              )}
            </>
          )}
        </div>
      </div>

      <AddProjectDialog open={adding} onOpenChange={setAdding} />
      <SettingsDialog open={settings} onOpenChange={setSettings} />
    </div>
  );
}

/** 「全部」里临时组顶部：没绑项目的聊天室（像对话一样一行一个）+ 新建聊天室。 */
function TempRooms() {
  const { temp } = useGroupedRooms();
  const [creating, setCreating] = useState(false);
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center justify-between px-2">
        <span className="text-[11px] font-medium text-muted-foreground">聊天室</span>
        <IconAction label="新建聊天室" onClick={() => setCreating(true)}>
          <PlusIcon />
        </IconAction>
      </div>
      <RoomList rooms={temp} inProject={false} />
      <RoomNameDialog mode="create" open={creating} onOpenChange={setCreating} />
    </div>
  );
}

function Count({ n }: { n: number }) {
  return (
    <span className="ml-1 min-w-4 rounded-full bg-foreground/10 px-1.5 text-center text-[10px] leading-4 text-foreground/70 tabular-nums">{n}</span>
  );
}

/** 列表右上角的排序方式：直接点选，不用下拉菜单。 */
function SortSwitch<T extends string>(props: {
  value: T;
  options: { value: T; label: string; hint: string }[];
  onChange: (v: T) => void;
  /** 同一行右侧的内容（排序在左、这个在右） */
  children?: React.ReactNode;
}) {
  return (
    <div className={cn("flex items-center px-2 pb-1.5", props.children ? "justify-between gap-2" : "justify-end")}>
      <div className="flex shrink-0 rounded-md bg-muted p-0.5">
        {props.options.map((o) => (
          <Tooltip key={o.value}>
            <TooltipTrigger asChild>
              <button
                onClick={() => props.onChange(o.value)}
                className={cn(
                  "rounded px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:text-foreground",
                  props.value === o.value && "bg-background text-foreground shadow-xs",
                )}
              >
                {o.label}
              </button>
            </TooltipTrigger>
            <TooltipContent>{o.hint}</TooltipContent>
          </Tooltip>
        ))}
      </div>
      {props.children}
    </div>
  );
}

/** 带提示的图标按钮。 */
function IconAction(props: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  className?: string;
  destructive?: boolean;
  /** 主要操作：实心按钮。 */
  primary?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant={props.primary ? "default" : "ghost"}
          size="icon-sm"
          aria-label={props.label}
          className={cn(props.destructive && "hover:text-destructive", props.className)}
          onClick={(e) => {
            e.stopPropagation();
            props.onClick();
          }}
        >
          {props.children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{props.label}</TooltipContent>
    </Tooltip>
  );
}

function SectionEmpty({ icon, title, description, children }: { icon: ReactNode; title: string; description: string; children?: ReactNode }) {
  return (
    <Empty className="mt-6">
      <EmptyHeader>
        <EmptyMedia variant="icon">{icon}</EmptyMedia>
        <EmptyTitle>{title}</EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      {children && <EmptyContent>{children}</EmptyContent>}
    </Empty>
  );
}

// ---------------------------------------------------------------------------
// 项目
// ---------------------------------------------------------------------------

function ProjectsTab(props: {
  overview: Overview;
  visible: (s: Session) => boolean;
  activePane: string | null;
  activeFiles: string | null;
  onAdd: () => void;
  /** 筛选下没有会话的项目不显示。 */
  hideEmpty?: boolean;
  /** 「全部」时项目里按对话/远程分小节。 */
  categories?: boolean;
  /** 「全部」时项目里也显示属于它的聊天室。 */
  showRooms?: boolean;
  /** 「临时」里匹配当前筛选的会话数：项目里没有、但临时里有时，不再显示「没有会话」。 */
  tempCount?: number;
}) {
  const sort = useProjectSort();
  const [touch] = useState(isTouchDevice);
  // 拖动后先按新顺序显示，等服务端的新顺序推送过来再以它为准
  const [optimistic, setOptimistic] = useState<string[] | null>(null);
  const draggedRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  useFlip(listRef, sort !== "custom"); // 拖动排序时交给 dnd-kit，别的排序方式切换/变动时让项目滑到新位置
  const projects = sortProjects(props.overview.projects, sort);
  const orderKey = projects.map((p) => p.id).join(",");
  useEffect(() => setOptimistic(null), [orderKey]);
  const ordered = optimistic ? optimistic.map((id) => projects.find((p) => p.id === id)).filter((p): p is ProjectView => !!p) : projects;
  const shown = props.hideEmpty ? ordered.filter((p) => p.sessions.some(props.visible)) : ordered;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { distance: 4 } }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setTimeout(() => (draggedRef.current = false), 0);
    if (!over || active.id === over.id) return;
    const ids = shown.map((p) => p.id);
    const next = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    setOptimistic(next);
    void api.reorderProjects(next).catch((err) => {
      setOptimistic(null);
      fail(err);
    });
  };

  if (props.hideEmpty && shown.length === 0) {
    if ((props.tempCount ?? 0) > 0) return null;
    return <SectionEmpty icon={<InboxIcon />} title="这一类下没有会话" description="切到「全部」可以看到所有项目。" />;
  }
  if (projects.length === 0) {
    return (
      <SectionEmpty icon={<FolderOpenIcon />} title="还没有项目" description="新建一个项目，或导入 herdr 里正在使用的文件夹。">
        <Button size="sm" onClick={props.onAdd}>
          <PlusIcon data-icon="inline-start" />
          添加项目
        </Button>
      </SectionEmpty>
    );
  }
  const group = (p: ProjectView, drag?: DragHandle) => (
    <ProjectGroup
      key={p.id}
      project={p}
      sessions={p.sessions.filter(props.visible)}
      sort={sort}
      activePane={props.activePane}
      filesOpen={props.activeFiles === p.id}
      drag={drag}
      categories={props.categories}
      showRooms={props.showRooms}
    />
  );
  return (
    <div className="flex flex-col">
      <SortSwitch value={sort} options={PROJECT_SORTS} onChange={(v) => setDevicePref("projectSort", v)} />
      {sort === "custom" ? (
        // 项目高矮差别很大（会话多的很长），按指针落在哪个项目上判断，而不是比较中心点
        <DndContext sensors={sensors} collisionDetection={pointerFirst} onDragStart={() => (draggedRef.current = true)} onDragEnd={onDragEnd}>
          <SortableContext items={shown.map((p) => p.id)} strategy={verticalListSortingStrategy}>
            <div className="flex flex-col gap-4">
              {shown.map((p) => (
                <SortableProject key={p.id} id={p.id} touch={touch} draggedRef={draggedRef}>
                  {(drag) => group(p, drag)}
                </SortableProject>
              ))}
            </div>
          </SortableContext>
        </DndContext>
      ) : (
        <div ref={listRef} className="flex flex-col gap-4">
          {shown.map((p) => group(p))}
        </div>
      )}
    </div>
  );
}

const pointerFirst: CollisionDetection = (args) => {
  const hits = pointerWithin(args);
  return hits.length > 0 ? hits : closestCenter(args);
};

/** 拖动项目的把手：鼠标按住标题拖，触屏按住标题右侧的把手拖。 */
type DragHandle = { listeners: Record<string, unknown> | undefined; touch: boolean };

function SortableProject(props: {
  id: string;
  touch: boolean;
  draggedRef: React.RefObject<boolean>;
  children: (drag: DragHandle) => ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.id });
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && "relative z-10 rounded-lg bg-background shadow-lg ring-1 ring-border")}
      // 拖动结束时浏览器还会补发一次 click，不能把它当成点击
      onClickCapture={(e) => props.draggedRef.current && (e.stopPropagation(), e.preventDefault())}
      {...attributes}
      tabIndex={-1}
    >
      {props.children({ listeners, touch: props.touch })}
    </div>
  );
}

function ProjectGroup(props: {
  project: ProjectView;
  sessions: Session[];
  sort: ProjectSort;
  activePane: string | null;
  filesOpen: boolean;
  drag?: DragHandle;
  categories?: boolean;
  showRooms?: boolean;
}) {
  const { project, sessions, activePane, drag } = props;
  const projectRooms = useGroupedRooms().byProject[project.id] ?? [];
  const { overview } = useLive();
  const availableAgents = AGENT_KINDS.filter(
    (k) => (k !== "harness" || overview?.harness?.configured) && (k !== "agyDesktop" || overview?.agyDesktop?.acpReady),
  );
  const rowsRef = useRef<HTMLDivElement>(null);
  useFlip(rowsRef);
  const [settings, setSettings] = useState(false);
  const [editingNote, setEditingNote] = useState(false);
  const [pickingAgent, setPickingAgent] = useState(false);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const start = async (kind: SessionKind) => {
    try {
      const { paneId } = await api.startSession(project.id, kind);
      if (kind !== "shell") markLaunching(paneId);
      openSession(paneId);
    } catch (err) {
      fail(err);
    }
  };

  const sorted = sortProjectSessions(sessions, props.sort);
  // 行内只留默认 agent 和 DeepSeek，其余在右键菜单里，避免一排七八个图标。
  const starters = availableAgents.filter((k) => k === project.defaultAgent || k === "harness");
  const menuStarters: AgentKind[] = availableAgents.includes(project.defaultAgent)
    ? [project.defaultAgent, ...availableAgents.filter((k) => k !== project.defaultAgent)]
    : availableAgents;

  return (
    <section data-flip={project.id} className="rounded-xl border border-border/60 bg-secondary/30 p-1.5">
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <div
            className={cn("flex items-center gap-1 rounded-md px-2 py-1", drag && !drag.touch && "cursor-grab active:cursor-grabbing")}
            {...(drag && !drag.touch ? drag.listeners : {})}
          >
            {/* 备注醒目地显示在最上面，文件夹名和路径退到下面一行；双击编辑备注 */}
            <div
              className={cn("min-w-0 flex-1", !editingNote && "cursor-pointer")}
              role={editingNote ? undefined : "link"}
              aria-label={editingNote ? undefined : `打开项目 ${project.note || project.name}`}
              // 单击进项目页；双击改备注（单击等一下，看是不是双击）
              onClick={() => {
                if (editingNote) return;
                clearTimeout(openTimer.current);
                openTimer.current = setTimeout(() => openProject(project.id), 250);
              }}
              onDoubleClick={() => {
                clearTimeout(openTimer.current);
                setEditingNote(true);
              }}
            >
              {editingNote ? (
                <InlineInput
                  label="项目备注"
                  initial={project.note ?? ""}
                  placeholder={`给「${project.name}」写个备注，留空清除`}
                  onSave={(note) => api.updateProject(project.id, { note })}
                  onDone={() => setEditingNote(false)}
                  className="text-sm font-semibold"
                />
              ) : project.note ? (
                <div className="truncate text-sm font-semibold">{project.note}</div>
              ) : (
                <div className="truncate text-sm font-semibold">{project.name}</div>
              )}
              <div className="truncate text-xs text-muted-foreground" title={project.path}>
                {project.note && <span className="font-medium text-foreground/70">{project.name} · </span>}
                {shortPath(project.path)}
              </div>
            </div>
            {/* 新开会话：直接点图标，不用下拉菜单 */}
            <div className="flex shrink-0 items-center">
              <IconAction label="新开会话" onClick={() => setPickingAgent(true)}>
                <PlusIcon />
              </IconAction>
              <IconAction label="文件" onClick={() => openFiles(project.id)} className={props.filesOpen ? "bg-accent" : undefined}>
                <FolderOpenIcon />
              </IconAction>
              <IconAction label="项目设置" onClick={() => setSettings(true)}>
                <Settings2Icon />
              </IconAction>
              {drag?.touch && (
                <span {...drag.listeners} className="-mr-1 flex touch-none items-center self-stretch px-1.5 text-muted-foreground" aria-label="拖动排序">
                  <GripVerticalIcon className="size-4" />
                </span>
              )}
            </div>
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent className="w-52" onCloseAutoFocus={(e) => editingNote && e.preventDefault()}>
          <ContextMenuItem onSelect={() => setEditingNote(true)}>{project.note ? "修改备注" : "添加备注"}</ContextMenuItem>
          <ContextMenuSeparator />
          {menuStarters.map((k) => (
            <ContextMenuItem key={k} onSelect={() => void start(k)}>
              新开 {KIND_LABEL[k]}
            </ContextMenuItem>
          ))}
          <ContextMenuItem onSelect={() => void start("shell")}>新开临时终端</ContextMenuItem>
          <ContextMenuSeparator />
          <ContextMenuItem onSelect={() => openFiles(project.id)}>文件</ContextMenuItem>
          <ContextMenuItem onSelect={() => void copyPath(project.path)}>复制路径</ContextMenuItem>
          <ContextMenuItem onSelect={() => setSettings(true)}>项目设置…</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>

      {sorted.length === 0 ? (
        <button
          onClick={() => setPickingAgent(true)}
          className="flex w-full items-center gap-2 rounded-lg border border-dashed border-border/70 px-2.5 py-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
        >
          <PlusIcon className="size-3.5 shrink-0" />
          <span>还没有会话，点这里新开一个</span>
        </button>
      ) : (
        <div ref={rowsRef} className="flex flex-col gap-0.5">
          {(["chat", "remote"] as Category[]).map((c) => {
            const rows = sorted.filter((s) => categoryOf(s) === c);
            if (rows.length === 0) return null;
            // 只有一类时不加小节标题；两类都有才分开标出来
            const label = props.categories && sorted.some((s) => categoryOf(s) !== c);
            return (
              <div key={c} className="flex flex-col gap-0.5">
                {label && <div className="px-2 pt-1 text-[11px] font-medium text-muted-foreground">{CATEGORY_LABEL[c]}</div>}
                {rows.map((s) => (
                  <SessionRow key={s.paneId} session={s} project={project} active={s.paneId === activePane} />
                ))}
              </div>
            );
          })}
        </div>
      )}
      {props.showRooms && projectRooms.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <div className="px-2 pt-1 text-[11px] font-medium text-muted-foreground">聊天室</div>
          <RoomList rooms={projectRooms} inProject />
        </div>
      )}
      <AgentPickerDialog open={pickingAgent} onOpenChange={setPickingAgent} agents={availableAgents}
        onPick={(k) => { setPickingAgent(false); void start(k); }} />
      <ProjectSettingsDialog project={project} open={settings} onOpenChange={setSettings} />
    </section>
  );
}

/** 项目行只留一个 agent 按钮，点开选类型；终端另有独立按钮。 */
export function AgentPickerDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  agents: AgentKind[];
  onPick: (kind: SessionKind) => void;
}) {
  // 临时终端也在这个选择框里，不单独放一个按钮
  const kinds: SessionKind[] = [...props.agents, "shell"];
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>新开会话</DialogTitle>
          <DialogDescription>选择要启动的 agent，或开一个临时终端。</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2">
          {kinds.map((k) => (
            <Button key={k} variant="outline" className="justify-start gap-2" onClick={() => props.onPick(k)}>
              <AgentIcon kind={k} size="sm" />
              {KIND_LABEL[k]}
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function SessionRow({
  session: s,
  project,
  active,
  handle,
}: {
  session: Session;
  project: ProjectView | null;
  active: boolean;
  /** 触屏上拖动排序的把手（herdr 顺序下）。 */
  handle?: ReactNode;
}) {
  const projectId = project?.id ?? null;
  // 左滑露出三个按钮：改名、隐藏、归档（临时终端是关闭）
  const swipe = useSwipeReveal(SWIPE_BUTTON * 3);
  const archive = async () => {
    if (s.status === "working") {
      const ok = await confirmDialog({
        title: "归档正在工作的会话？",
        description: "归档会立即关闭这个 pane，正在进行的任务会被中断。对话可以之后恢复。",
        action: "归档",
        destructive: true,
      });
      if (!ok) return;
    }
    await api.archive(s.paneId).catch(fail);
  };

  // 导入要写项目描述：打开「添加项目」对话框，路径已经填好
  const [importing, setImporting] = useState(false);
  const importFolder = async () => setImporting(true);

  const close = async () => {
    const ok = await confirmDialog({
      title: "关闭这个终端？",
      description: "pane 会被关闭，里面正在运行的命令也会结束。",
      action: "关闭",
      destructive: true,
    });
    if (ok) await api.close(s.paneId).catch(fail);
  };

  const [moving, setMoving] = useState(false);
  const [renaming, setRenaming] = useState(false);

  // 会话目录在项目里时，可以直接在文件管理器里打开
  const inProject = project && (s.cwd === project.path || s.cwd.startsWith(project.path + "/"));

  const status = STATUS_LABEL[s.status];
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div data-flip={s.paneId} className="motion-rise relative overflow-hidden rounded-lg">
          {/* 左滑露出的操作，在行的下面 */}
          {swipe.offset < 0 && (
            <div className="absolute inset-y-0 right-0 flex text-xs font-medium" style={{ width: SWIPE_BUTTON * 3 }}>
              <button
                className="flex flex-1 flex-col items-center justify-center gap-1 bg-primary/85 text-primary-foreground"
                onClick={() => (swipe.close(), setRenaming(true))}
              >
                <PencilIcon className="size-[18px]" />
                改名
              </button>
              <button
                className="flex flex-1 flex-col items-center justify-center gap-1 bg-secondary text-secondary-foreground"
                onClick={() => (swipe.close(), void api.setHidden(s.paneId, !s.hidden).catch(fail))}
              >
                <MorphIcon icon={s.hidden ? Eye : EyeOff} size={18} />
                {s.hidden ? "取消隐藏" : "隐藏"}
              </button>
              <button
                className="flex flex-1 flex-col items-center justify-center gap-1 bg-destructive/85 text-white"
                onClick={() => (swipe.close(), void (s.kind === "shell" ? close() : archive()))}
              >
                {s.kind === "shell" ? <XCircleIcon className="size-[18px]" /> : <ArchiveIcon className="size-[18px]" />}
                {s.kind === "shell" ? "关闭" : "归档"}
              </button>
            </div>
          )}
          <div
            {...swipe.handlers}
            style={{ transform: swipe.offset ? `translateX(${swipe.offset}px)` : undefined }}
            className={cn(
              "group/row relative flex touch-pan-y items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent/60",
              !swipe.dragging && "transition-[background-color,transform]",
              active && "bg-accent hover:bg-accent",
              s.hidden && "opacity-50",
            )}
          >
            <AgentIcon kind={s.kind} status={s.status} />
            <div className="min-w-0 flex-1">
              {/* after: 伪元素铺满整行，整行可点；操作按钮用 z-10 浮在上面 */}
              {renaming ? (
                <InlineInput
                  label="会话名称"
                  initial={s.title}
                  placeholder="留空恢复自动标题"
                  onSave={(v) => api.rename(s.paneId, v || null)}
                  onDone={() => setRenaming(false)}
                  className="relative z-10 -my-0.5"
                />
              ) : (
                <button className="block w-full truncate text-left text-sm after:absolute after:inset-0" onClick={() => openSession(s.paneId)}>
                  {s.title}
                </button>
              )}
              <div className="truncate text-xs text-muted-foreground">
                {s.restoreError ? (
                  <span className="text-destructive">目录已不存在</span>
                ) : status && s.status !== "idle" ? (
                  <span
                    className={cn(
                      s.status === "working" && "text-status-working",
                      s.status === "blocked" && "text-status-blocked",
                      s.status === "done" && "text-status-done",
                    )}
                  >
                    {status}
                  </span>
                ) : (
                  KIND_LABEL[s.kind]
                )}
                {!projectId && <span> · {shortPath(s.cwd)}</span>}
              </div>
            </div>
            <div className={cn("relative z-10 flex shrink-0 items-center", ROW_ACTIONS)}>
              <IconAction label="改名（电脑上 herdr 里也同步显示）" onClick={() => setRenaming(true)}>
                <PencilIcon />
              </IconAction>
              {!projectId && s.kind !== "shell" && (
                <IconAction label={`把会话启动时的目录 ${shortPath(s.cwd)} 导入为项目`} onClick={() => void importFolder()}>
                  <FolderInputIcon />
                </IconAction>
              )}
              <IconAction label={s.hidden ? "取消隐藏" : "隐藏"} onClick={() => void api.setHidden(s.paneId, !s.hidden).catch(fail)}>
                <MorphIcon icon={s.hidden ? Eye : EyeOff} />
              </IconAction>
              {s.kind !== "shell" && (
                <IconAction label="归档（关闭 pane，保留对话）" onClick={() => void archive()}>
                  <ArchiveIcon />
                </IconAction>
              )}
            </div>
            {handle}
          </div>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52" onCloseAutoFocus={(e) => renaming && e.preventDefault()}>
        <ContextMenuItem onSelect={() => openSession(s.paneId)}>打开</ContextMenuItem>
        <ContextMenuItem onSelect={() => window.open(`${location.pathname}#/s/${encodeURIComponent(s.paneId)}`, "_blank")}>
          在新标签页打开
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => setRenaming(true)}>重命名</ContextMenuItem>
        {s.renamed && <ContextMenuItem onSelect={() => void api.rename(s.paneId, null).catch(fail)}>恢复自动标题</ContextMenuItem>}
        <ContextMenuItem onSelect={() => void copyPath(s.cwd)}>复制目录路径</ContextMenuItem>
        {inProject && <ContextMenuItem onSelect={() => openFiles(project.id, s.cwd.slice(project.path.length + 1))}>在文件中查看</ContextMenuItem>}
        <ContextMenuItem onSelect={() => setMoving(true)}>{projectId ? "移到其他项目…" : "移到项目…"}</ContextMenuItem>
        {!projectId && <ContextMenuItem onSelect={() => void importFolder()}>导入 {shortPath(s.cwd)} 为项目</ContextMenuItem>}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={() => void api.setHidden(s.paneId, !s.hidden).catch(fail)}>{s.hidden ? "取消隐藏" : "隐藏"}</ContextMenuItem>
        {s.kind !== "shell" && <ContextMenuItem onSelect={() => void archive()}>归档（关闭 pane，保留对话）</ContextMenuItem>}
        {s.kind === "shell" && (
          <ContextMenuItem variant="destructive" onSelect={() => void close()}>
            关闭终端
          </ContextMenuItem>
        )}
      </ContextMenuContent>
      <AddProjectDialog open={importing} onOpenChange={setImporting} importPath={s.cwd} />
      <MoveToProjectDialog session={s} currentProjectId={projectId} open={moving} onOpenChange={setMoving} />
    </ContextMenu>
  );
}

/**
 * 把会话移到某个项目。在上级目录启动、再进入项目目录工作的会话，按目录无法自动归属，在这里手动指定。
 * 用列表直接点选，不用下拉菜单。
 */
function MoveToProjectDialog(props: { session: Session; currentProjectId: string | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { overview } = useLive();
  const projects = (overview?.projects ?? []).filter((p) => !p.archived && p.id !== props.currentProjectId);
  const move = async (p: ProjectView) => {
    try {
      await api.moveToProject(props.session.paneId, p.id);
      toast.success(`已移到 ${p.name}`);
      props.onOpenChange(false);
    } catch (err) {
      fail(err);
    }
  };
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>移到项目</DialogTitle>
          <DialogDescription>「{props.session.title}」会一直归在选中的项目下，文件、上传都用这个项目的目录。</DialogDescription>
        </DialogHeader>
        {projects.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">还没有其他项目。先点右上角的 ＋ 导入项目文件夹。</p>
        ) : (
          <div className="-mx-1 flex max-h-80 flex-col gap-0.5 overflow-y-auto px-1">
            {projects.map((p) => (
              <button
                key={p.id}
                onClick={() => void move(p)}
                className="flex items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent"
              >
                <FolderOpenIcon className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm">{p.name}</div>
                  <div className="truncate font-mono text-xs text-muted-foreground">{shortPath(p.path)}</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

const copyPath = async (path: string) => {
  if (await copyText(path)) toast.success("已复制路径");
  else toast.error("复制失败");
};

// ---------------------------------------------------------------------------
// 未归属
// ---------------------------------------------------------------------------

/**
 * herdr 顺序下的一行，拖动的是会话所在的 herdr 工作区。
 * 鼠标：整行按住拖动。触屏：只能按住右侧的把手拖（长按整行是菜单，左滑是操作按钮）。
 */
function SortableRow(props: { session: Session; active: boolean; draggedRef: React.RefObject<boolean>; touch: boolean }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: props.session.paneId });
  const handle = props.touch ? (
    <span {...listeners} className="relative z-10 -mr-1 flex shrink-0 touch-none items-center self-stretch px-2 text-muted-foreground" aria-label="拖动排序">
      <GripVerticalIcon className="size-4" />
    </span>
  ) : undefined;
  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(isDragging && "relative z-10 rounded-lg bg-background shadow-lg ring-1 ring-border")}
      // 拖动结束时浏览器还会补发一次 click，不能把它当成「打开会话」
      onClickCapture={(e) => props.draggedRef.current && (e.stopPropagation(), e.preventDefault())}
      {...attributes}
      {...(props.touch ? {} : listeners)}
    >
      <SessionRow session={props.session} project={null} active={props.active} handle={handle} />
    </div>
  );
}

function UnassignedTab({ sessions, activePane }: { sessions: Session[]; activePane: string | null }) {
  const sort = useUnassignedSort();
  const { overview } = useLive();
  const [touch] = useState(isTouchDevice);
  // 拖动后先按新顺序显示，等 herdr 的新顺序推送过来再以它为准
  const [optimistic, setOptimistic] = useState<string[] | null>(null);
  const [pickingAgent, setPickingAgent] = useState(false);
  const draggedRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  useFlip(listRef, sort !== "herdr");
  const sorted = sortUnassigned(sessions, sort);
  const orderKey = sorted.map((s) => s.paneId).join(",");
  useEffect(() => setOptimistic(null), [orderKey]);
  const shown = optimistic ? optimistic.map((id) => sorted.find((s) => s.paneId === id)).filter((s): s is Session => !!s) : sorted;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    // 触屏上只从把手开始拖，按下即可拖动
    useSensor(TouchSensor, { activationConstraint: { distance: 4 } }),
  );

  const isHerdr = (s: Session) => !s.backend || s.backend === "herdr";
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setTimeout(() => (draggedRef.current = false), 0);
    if (!over || active.id === over.id) return;
    const ids = shown.filter(isHerdr).map((s) => s.paneId);
    if (!ids.includes(String(active.id)) || !ids.includes(String(over.id))) return;
    const next = arrayMove(ids, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    setOptimistic([...next, ...shown.filter((s) => !isHerdr(s)).map((s) => s.paneId)]);
    const index = next.indexOf(String(active.id));
    void api.moveBefore(String(active.id), next[index + 1] ?? null).catch((err) => {
      setOptimistic(null);
      fail(err);
    });
  };

  const start = async (kind: SessionKind) => {
    try {
      const { paneId } = await api.startUnassignedSession(kind);
      if (kind !== "shell") markLaunching(paneId);
      openSession(paneId);
    } catch (err) {
      fail(err);
    }
  };
  // 新开会话：一个 + 按钮，弹出 agent / 终端选择框
  const available = AGENT_KINDS.filter(
    (k) => (k !== "harness" || overview?.harness?.configured) && (k !== "agyDesktop" || overview?.agyDesktop?.acpReady),
  );
  const starters = (
    <div className="flex shrink-0 items-center">
      <IconAction label="新开会话" onClick={() => setPickingAgent(true)}>
        <PlusIcon />
      </IconAction>
    </div>
  );
  const picker = <AgentPickerDialog open={pickingAgent} onOpenChange={setPickingAgent} agents={available}
    onPick={(k) => { setPickingAgent(false); void start(k); }} />;

  if (sessions.length === 0) {
    return (
      <div className="flex flex-col gap-0.5">
        <div className="flex justify-end px-2 pb-1">{starters}</div>
        {picker}
        <SectionEmpty icon={<InboxIcon />} title="没有临时会话" description="不绑项目、随手用一下的会话会出现在这里，点上面的 + 在主目录里新开一个。" />
      </div>
    );
  }
  return (
    <div ref={listRef} className="flex flex-col gap-0.5">
      <SortSwitch value={sort} options={UNASSIGNED_SORTS} onChange={(v) => setDevicePref("unassignedSort", v)}>
        {starters}
      </SortSwitch>
      {sort === "herdr" ? (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={() => (draggedRef.current = true)} onDragEnd={onDragEnd}>
          <SortableContext items={shown.filter(isHerdr).map((s) => s.paneId)} strategy={verticalListSortingStrategy}>
            {shown.filter(isHerdr).map((s) => (
              <SortableRow key={s.paneId} session={s} active={s.paneId === activePane} draggedRef={draggedRef} touch={touch} />
            ))}
          </SortableContext>
        </DndContext>
      ) : (
        shown.map((s) => <SessionRow key={s.paneId} session={s} project={null} active={s.paneId === activePane} />)
      )}
      {sort === "herdr" && shown.filter((s) => !isHerdr(s)).map((s) => (
        <SessionRow key={s.paneId} session={s} project={null} active={s.paneId === activePane} />
      ))}
      {picker}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 归档
// ---------------------------------------------------------------------------

function ArchivedTab({ overview }: { overview: Overview }) {
  const archivedProjects = overview.projects.filter((p) => p.archived);
  if (overview.archived.length === 0 && archivedProjects.length === 0) {
    return <SectionEmpty icon={<ArchiveIcon />} title="没有归档" description="归档的会话会关闭 pane 但保留对话，随时可以恢复。" />;
  }
  return (
    <div className="flex flex-col gap-4">
      {overview.archived.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">会话</p>
          {overview.archived.map((a) => (
            <ArchivedRow key={a.id} item={a} projectName={overview.projects.find((p) => p.id === a.projectId)?.name} />
          ))}
        </div>
      )}
      {archivedProjects.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <p className="px-2 pb-1 text-xs font-medium text-muted-foreground">项目</p>
          {archivedProjects.map((p) => (
            <ContextMenu key={p.id}>
              <ContextMenuTrigger asChild>
                <div className="group/row flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-accent/60">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground ring-1 ring-border">
                    <FolderOpenIcon className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm">{p.name}</div>
                    <div className="truncate font-mono text-xs text-muted-foreground">{shortPath(p.path)}</div>
                  </div>
                  <Button variant="outline" size="sm" onClick={() => void api.updateProject(p.id, { archived: false }).catch(fail)}>
                    <ArchiveRestoreIcon data-icon="inline-start" />
                    恢复
                  </Button>
                </div>
              </ContextMenuTrigger>
              <ContextMenuContent className="w-52">
                <ContextMenuItem onSelect={() => void api.updateProject(p.id, { archived: false }).catch(fail)}>恢复项目</ContextMenuItem>
                <ContextMenuItem onSelect={() => void copyPath(p.path)}>复制路径</ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
          ))}
        </div>
      )}
    </div>
  );
}

function ArchivedRow({ item, projectName }: { item: ArchivedSession; projectName?: string }) {
  const timeZone = useTimeZone();
  const restore = async () => {
    try {
      const { paneId } = await api.restore(item.id);
      markLaunching(paneId);
      openSession(paneId);
    } catch (err) {
      fail(err);
    }
  };
  const remove = async () => {
    const ok = await confirmDialog({
      title: "删除这条归档记录？",
      description: "对话文件本身不会删除，之后仍可在 claude / codex 里手动 resume。",
      action: "删除",
      destructive: true,
    });
    if (ok) await api.deleteArchive(item.id).catch(fail);
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="group/row flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-accent/60">
          <AgentIcon kind={item.kind} />
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm">{item.title}</div>
            <div className="truncate text-xs text-muted-foreground">
              {projectName ?? (item.projectId ? item.projectId : "未归属")} · {formatDateTime(item.archivedAt, timeZone)}
            </div>
          </div>
          <IconAction label="删除归档记录" destructive className={HOVER_REVEAL} onClick={() => void remove()}>
            <Trash2Icon />
          </IconAction>
          <Button variant="outline" size="sm" onClick={() => void restore()}>
            <ArchiveRestoreIcon data-icon="inline-start" />
            恢复
          </Button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem onSelect={() => void restore()}>恢复（resume 对话）</ContextMenuItem>
        <ContextMenuItem onSelect={() => void copyPath(item.cwd)}>复制目录路径</ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={() => void remove()}>
          删除归档记录
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}
