import type { AgentKind, Session } from "@projdeck/shared";
import { ArrowLeftIcon, FolderOpenIcon, MessagesSquareIcon, SquareTerminalIcon, TriangleAlertIcon } from "lucide-react";
import { lazy, Suspense, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Spinner } from "@/components/ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { doneLaunching, isLaunching, STATUS_LABEL } from "@/lib/session";
import { useTerminalTheme } from "@/lib/terminalTheme";
import { uploadFile } from "@/lib/upload";
import { api } from "../api.ts";
import { useTerminalSizing } from "@/lib/devicePrefs";
import { navigationOrder, useProjectSort, useUnassignedSort } from "@/lib/sessionOrder";
import { useSwipeNav } from "@/lib/swipe";
import { useLive, usePane, useWide } from "../live.ts";
import { openFiles, openProject, openSession } from "../router.ts";
import { isRemoteSession } from "@/lib/sessionCategory.ts";
import { Bubbles } from "./Bubbles.tsx";
import { useLiveState } from "@/lib/useLiveState.ts";
import { Composer } from "./Composer.tsx";
import { RemoteScreen } from "./RemoteScreen.tsx";
import { useScreen } from "@/lib/remoteScreen.ts";
import { cn } from "@/lib/utils";
import { stopProbe } from "@/lib/liveProbe.ts";
import { FileBrowser } from "./FileBrowser.tsx";
import type { TerminalHandle } from "./GhosttyTerminal.tsx";
import { KeyBar } from "./KeyBar.tsx";
import { AgentIcon } from "./AgentIcon.tsx";
import { InlineInput } from "./InlineInput.tsx";
import { SessionActions } from "./SessionActions.tsx";

// 终端引擎含 ~400KB 的 WASM，按需加载，总览页打开更快
const GhosttyTerminal = lazy(() => import("./GhosttyTerminal.tsx").then((m) => ({ default: m.GhosttyTerminal })));

type View = "terminal" | "bubbles" | "files";

const fail = (err: unknown) => toast.error((err as Error).message);

/** 偏好保存在本机：视图模式、字号。 */
function usePref<T extends string | number>(key: string, initial: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const raw = localStorage.getItem(`projdeck:${key}`);
    if (raw === null) return initial;
    return (typeof initial === "number" ? Number(raw) : raw) as T;
  });
  return [
    value,
    (v: T) => {
      localStorage.setItem(`projdeck:${key}`, String(v));
      setValue(v);
    },
  ];
}

const Loading = ({ label }: { label?: string }) => (
  <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
    <Spinner />
    {label}
  </div>
);

export function SessionPage({ paneId }: { paneId: string }) {
  const { overview } = useLive();
  const wide = useWide();
  const screen = useScreen(paneId);
  // 手机屏幕放不下电脑上的行列数，「自动」在手机上始终适配本设备
  const sizingPref = useTerminalSizing();
  const sizing = sizingPref === "auto" && !wide ? "fit" : sizingPref;
  const [preferredView, setPreferredView] = usePref<View>("view", "terminal");
  const theme = useTerminalTheme();
  // 0 表示未手动调整：电脑上跟随 Ghostty 的字号，手机上用 12px
  const [fontSizePref, setFontSize] = usePref<number>(wide ? "termFontSizeWide" : "termFontSize", 0);
  const defaultFontSize = wide ? (theme?.fontSizePx ?? 16) : 12;
  const fontSize = fontSizePref || defaultFontSize;
  const changeFontSize = (delta: 1 | -1 | 0) =>
    setFontSize(delta === 0 ? 0 : Math.min(28, Math.max(8, fontSize + delta)));
  // 电脑上沿用 Ghostty 的 window-padding；手机屏幕窄，只留一点边距
  const padding = wide && theme ? { x: theme.paddingX, y: theme.paddingY } : { x: 4, y: 4 };
  // 这一页的视图在打开时定下来。之后会话类型变了（在终端里输入 claude，临时终端变成 Claude 会话）也不自动切走
  const [chosenView, setChosenView] = useState<View | null>(null);
  const openedView = useRef<View | null>(null);
  const chooseView = (v: View) => {
    setChosenView(v);
    setPreferredView(v);
  };
  const [composerOpen, setComposerOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [filesPath, setFilesPath] = useState<string | null>(null);
  const [ctrl, setCtrl] = useState(false);
  const term = useRef<TerminalHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const found = useMemo(() => {
    if (!overview) return null;
    for (const p of overview.projects) {
      const s = p.sessions.find((x) => x.paneId === paneId);
      if (s) return { session: s, project: p };
    }
    const s = overview.unassigned.find((x) => x.paneId === paneId);
    return s ? { session: s, project: null } : null;
  }, [overview, paneId]);

  // 手机上在标题栏左右滑，切到列表里的上一个 / 下一个会话
  const projectSort = useProjectSort();
  const unassignedSort = useUnassignedSort();
  const neighbors = useMemo(() => {
    const list = overview ? navigationOrder(overview, projectSort, unassignedSort) : [];
    const i = list.findIndex((s) => s.paneId === paneId);
    return { prev: i > 0 ? list[i - 1]!.paneId : null, next: i >= 0 && i < list.length - 1 ? list[i + 1]!.paneId : null };
  }, [overview, projectSort, unassignedSort, paneId]);
  const swipe = useSwipeNav(
    neighbors.prev ? () => openSession(neighbors.prev) : null,
    neighbors.next ? () => openSession(neighbors.next) : null,
  );

  if (!overview) return <Loading />;
  if (!found) {
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyTitle>这个会话已经关闭</EmptyTitle>
          <EmptyDescription>它可能被归档，或在电脑上被关掉了。</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button onClick={() => openSession(null)}>返回总览</Button>
        </EmptyContent>
      </Empty>
    );
  }

  const { session, project } = found;
  const hasTerminal = session.capabilities?.terminal ?? (session.kind !== "harness" && session.kind !== "agyDesktop");
  // 临时终端、以及没有对话记录的 agent（如 Antigravity 命令行）没有对话视图
  const hasChat = session.capabilities?.chat ?? session.kind !== "shell";
  const readOnly = session.capabilities?.readOnly === true;
  // 不属于项目的会话没有文件视图
  let view: View = chosenView ?? openedView.current ?? preferredView;
  if (view === "bubbles" && !hasChat) view = "terminal";
  if (view === "files" && !project) view = "terminal";
  if (!hasTerminal && view === "terminal") view = "bubbles";
  if (session.kind !== "shell") doneLaunching(paneId);
  if (!isLaunching(paneId)) openedView.current ??= view;
  // 文件视图默认打开会话的工作目录（在项目内时）
  const cwdInProject = project && (session.cwd + "/").startsWith(project.path + "/") ? session.cwd.slice(project.path.length + 1) : "";

  const upload = async (file: File): Promise<string | null> => {
    const id = toast.loading(`正在上传 ${file.name}`);
    try {
      const { path } = await uploadFile(paneId, file);
      toast.success(`已上传 ${file.name}`, { id });
      return path;
    } catch (err) {
      toast.error((err as Error).message, { id });
      return null;
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-1.5 border-b px-2 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2">
        {/* 在项目里的会话：返回回到项目页（远程对话回「远程」栏，其余回「对话」栏）；不在项目里的回总览 */}
        {project ? (
          <Button
            variant="ghost"
            size={wide ? "sm" : "icon"}
            aria-label={`返回项目 ${project.note || project.name}`}
            title={`返回项目：${project.note || project.name}`}
            className={wide ? "max-w-44 gap-1 pr-2 pl-1.5" : undefined}
            onClick={() => openProject(project.id, isRemoteSession(session) ? "remote" : "chats")}
          >
            <ArrowLeftIcon />
            {wide && <span className="truncate">{project.note || project.name}</span>}
          </Button>
        ) : (
          !wide && (
            <Button variant="ghost" size="icon" aria-label="返回" onClick={() => openSession(null)}>
              <ArrowLeftIcon />
            </Button>
          )
        )}
        <AgentIcon kind={session.kind} status={session.status} className={wide && !project ? "ml-1" : undefined} />
        <div
          className="min-w-0 flex-1 touch-pan-y pl-1"
          style={swipe.dx ? { transform: `translateX(${swipe.dx}px)`, opacity: 1 - Math.min(0.6, Math.abs(swipe.dx) / 200) } : undefined}
          {...swipe.handlers}
        >
          {renaming ? (
            <InlineInput
              label="会话名称"
              initial={session.title}
              placeholder="留空恢复自动标题"
              onSave={(v) => api.rename(paneId, v || null)}
              onDone={() => setRenaming(false)}
              className="font-medium"
            />
          ) : (
            // 双击标题重命名
            <div className="truncate text-sm font-medium" onDoubleClick={() => setRenaming(true)}>
              {session.title}
            </div>
          )}
          <div className="truncate text-xs text-muted-foreground">
            {project?.name ?? "未归属"}
            {STATUS_LABEL[session.status] && session.status !== "idle" && ` · ${STATUS_LABEL[session.status]}`}
          </div>
        </div>
        {(session.kind !== "shell" || project) && (
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={view}
            onValueChange={(v) => v && chooseView(v as View)}
            aria-label="视图"
          >
            {hasTerminal && <ToggleGroupItem value="terminal" aria-label="终端">
              <SquareTerminalIcon />
              <span className="max-sm:sr-only">终端</span>
            </ToggleGroupItem>}
            {hasChat && (
              <ToggleGroupItem value="bubbles" aria-label="对话">
                <MessagesSquareIcon />
                <span className="max-sm:sr-only">对话</span>
              </ToggleGroupItem>
            )}
            {project && (
              <ToggleGroupItem value="files" aria-label="文件">
                <FolderOpenIcon />
                <span className="max-sm:sr-only">文件</span>
              </ToggleGroupItem>
            )}
          </ToggleGroup>
        )}
        <SessionActions
          session={session}
          wide={wide}
          fontSize={view === "terminal" ? fontSize : null}
          onFontSize={changeFontSize}
          onRename={() => setRenaming(true)}
        />
      </header>

      {session.kind === "harness" && overview.harness?.online === false && (
        <p role="status" className="border-b px-3 py-2 text-sm text-destructive">Harness 连接中断，历史保留，恢复后会重新同步。</p>
      )}
      {session.kind === "harness" && session.status === "blocked" && (
        <p role="status" className="border-b px-3 py-2 text-sm text-amber-500">Harness 正在等待确认，请在原版 Harness 界面处理。</p>
      )}
      {session.kind === "agyDesktop" && readOnly && (
        <div role="status" className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <span>
            {overview.agyDesktop?.error ?? "Antigravity 桌面版当前为只读模式；如需从网页发消息，请先在本机执行 agy acp --app-data-dir antigravity --login。"}
          </span>
          <Button size="xs" variant="outline" onClick={() => void api.recheckAgyDesktop().then(() => toast.success("已刷新 ACP 状态"), fail)}>
            重新检测
          </Button>
        </div>
      )}
      <div className={cn("flex min-h-0 flex-1", wide ? "flex-row" : "flex-col")}>
      {screen && (
        <RemoteScreen
          key={paneId}
          paneId={paneId}
          screen={screen}
          className={cn("flex min-h-0 min-w-0 flex-col", wide ? "flex-[3] border-r" : "h-[45%] shrink-0 border-b")}
        />
      )}
      <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", screen && wide && "flex-[2]")}>
      <div className="flex min-h-0 flex-1 flex-col">
        {view === "terminal" && session.restoreError ? (
          <Empty className="flex-1">
            <EmptyHeader>
              <EmptyTitle>这个会话没能恢复</EmptyTitle>
              <EmptyDescription>
                启动目录 <span className="font-mono">{session.cwd}</span> 已经不存在（被删除或被清理了），herdr 重启时只保留了位置，终端没有运行。
                把目录放回去后在电脑上的 herdr 里重启这个会话，或者直接关闭它。
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent>
              <Button variant="outline" onClick={() => void api.close(paneId).then(() => openSession(null), fail)}>
                关闭这个会话
              </Button>
            </EmptyContent>
          </Empty>
        ) : view === "terminal" ? (
          !theme ? (
            <Loading label="加载终端…" />
          ) : (
          <Suspense fallback={<Loading label="加载终端…" />}>
            <GhosttyTerminal
              key={paneId}
              ref={term}
              paneId={paneId}
              theme={theme}
              padding={padding}
              fontSize={fontSize}
              sizing={sizing}
              onFile={upload}
              onFontSize={changeFontSize}
              onPickFile={() => fileInput.current?.click()}
              onSwitchToChat={session.kind === "shell" ? undefined : () => chooseView("bubbles")}
              onCtrlChange={setCtrl}
            />
          </Suspense>
          )
        ) : view === "files" && project ? (
          <FileBrowser
            projectId={project.id}
            projectName={project.name}
            projectPath={project.path}
            path={filesPath ?? cwdInProject}
            onNavigate={setFilesPath}
            projects={overview.projects.filter((p) => !p.archived)}
            onOpenProject={(id) => openFiles(id)}
            compact={!wide}
          />
        ) : (
          <BubblesView
            paneId={paneId}
            projectId={project?.id ?? null}
            agent={session.kind === "shell" ? "claude" : session.kind}
            status={session.status}
            hasTerminal={hasTerminal}
            onTerminal={() => chooseView("terminal")}
          />
        )}
      </div>

      {view === "terminal" && !session.restoreError && (
        <KeyBar
          term={term}
          showKeys={!wide}
          ctrl={ctrl}
          composerOpen={composerOpen}
          onToggleComposer={() => setComposerOpen(!composerOpen)}
          onPickFile={() => fileInput.current?.click()}
        />
      )}
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void (async () => {
            for (const f of files) {
              const path = await upload(f);
              if (path) term.current?.paste(`${path} `);
            }
            term.current?.focus();
          })();
        }}
      />

      {!readOnly && (view === "bubbles" || (view === "terminal" && composerOpen)) && (
        <Composer
          paneId={paneId}
          kind={session.kind}
          centered={view === "bubbles"}
          onSent={() => setComposerOpen(false)}
          working={session.status === "working" && session.kind !== "shell"}
        />
      )}
      </div>
      </div>
    </div>
  );
}

/** 跑在终端里的 agent 才有实时状态；Harness / Antigravity 桌面版有自己的通道。 */
const TERMINAL_AGENTS: AgentKind[] = ["claude", "codex", "pi", "agy"];

function BubblesView(props: {
  paneId: string;
  projectId: string | null;
  agent: AgentKind;
  status: Session["status"];
  hasTerminal: boolean;
  onTerminal: () => void;
}) {
  const pane = usePane(props.paneId);
  // 工作中或等待处理时才轮询：正在做什么、需要选择什么
  const active = TERMINAL_AGENTS.includes(props.agent) && (props.status === "working" || props.status === "blocked");
  const live = useLiveState(props.paneId, active, TERMINAL_AGENTS.includes(props.agent));
  return (
    <>
      <Bubbles
        entries={pane?.transcript ?? []}
        projectId={props.projectId}
        conversationId={pane?.conversationId ?? null}
        agent={props.agent}
        status={props.status}
        paneId={props.paneId}
        activity={live.activity}
        prompt={live.prompt}
        onLiveRefresh={() => void live.refresh()}
      />
      {/* 解析不出选项时的兜底：还是得去终端处理 */}
      {live.needsTerminal && !live.prompt && live.screenText && (
        <TerminalPanel paneId={props.paneId} text={live.screenText} hasTerminal={props.hasTerminal} onTerminal={props.onTerminal} onClosed={() => void live.refresh()} />
      )}
      {props.hasTerminal && props.status === "blocked" && !live.prompt && (
        <button
          className="flex shrink-0 items-center gap-2 border-t border-destructive/40 bg-destructive/10 px-3 py-2 text-left text-sm text-destructive"
          onClick={props.onTerminal}
        >
          <TriangleAlertIcon className="size-4 shrink-0" />
          需要你处理（权限确认或选项菜单），切到终端操作
        </button>
      )}
    </>
  );
}

/** 终端里打开了一个信息面板（/cost、/status…）：直接显示文字，点「关闭」相当于按 Esc。 */
function TerminalPanel(props: { paneId: string; text: string; hasTerminal: boolean; onTerminal: () => void; onClosed: () => void }) {
  const [busy, setBusy] = useState(false);
  const close = async () => {
    setBusy(true);
    try {
      await api.keys(props.paneId, ["esc"]);
      stopProbe(props.paneId);
      props.onClosed();
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="group" aria-label="终端里的面板" className="flex shrink-0 flex-col gap-2 border-t bg-muted/30 px-3 py-2">
      <pre className="max-h-48 overflow-auto font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">{props.text}</pre>
      <div className="flex items-center justify-end gap-2">
        {props.hasTerminal && (
          <Button size="sm" variant="ghost" onClick={props.onTerminal}>
            去终端
          </Button>
        )}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void close()}>
          关闭面板
        </Button>
      </div>
    </div>
  );
}
