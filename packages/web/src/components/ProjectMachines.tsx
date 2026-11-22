import type { ProjectMachine, ProjectView, RemoteMachineView, SessionKind } from "@projdeck/shared";
import { LinkIcon, MonitorIcon, PlusIcon, UnlinkIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { api } from "../api.ts";
import { markLaunching } from "@/lib/session";
import { attachScreen } from "@/lib/remoteScreen.ts";
import { cn } from "@/lib/utils";
import { openSession } from "../router.ts";
import { AgentIcon } from "./AgentIcon.tsx";

const fail = (err: unknown) => toast.error((err as Error).message);

/** 在线的客户机：打开时取一次，之后每 15 秒刷新（客户机随时上下线）。取不到（比如没配置远程协助）返回 error。 */
export function useRemoteMachines(): { machines: RemoteMachineView[] | null; error: string | null } {
  const [state, setState] = useState<{ machines: RemoteMachineView[] | null; error: string | null }>({ machines: null, error: null });
  useEffect(() => {
    let alive = true;
    const load = () =>
      api.remoteMachines().then(
        (r) => alive && setState({ machines: r.machines.map((m) => ({ ...m, online: true })), error: null }),
        (e: Error) => alive && setState((cur) => ({ machines: cur.machines, error: e.message })),
      );
    void load();
    const t = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  return state;
}

/** 能用远程协助的对话类型（和 RemoteAssistButton 的 canRemoteAssist 一致，只列常用的）。 */
const REMOTE_KINDS: SessionKind[] = ["claude", "codex", "harness", "agy"];

const KIND_NAME: Partial<Record<SessionKind, string>> = { claude: "Claude Code", codex: "Codex", harness: "DeepSeek", agy: "Antigravity" };

/** 在项目里新开一个对话并连上这台机器：画面挂在对话旁边，AI 能操作它。 */
export async function connectMachine(project: ProjectView, machine: ProjectMachine, kind: SessionKind): Promise<void> {
  const { paneId } = await api.startSession(project.id, kind);
  if (kind !== "shell") markLaunching(paneId);
  // 新开的 agent 要几秒才能收消息：重试到连上为止
  let lastErr: unknown;
  for (let i = 0; i < 15; i++) {
    try {
      const r = await api.remoteAssist(paneId, machine.name, { launch: false, viewer: true });
      attachScreen(paneId, { target: machine.name, machineName: r.machine.name, viewer: r.viewer });
      await api.rename(paneId, `远程协助 · ${machine.name}`).catch(() => undefined);
      openSession(paneId);
      return;
    } catch (err) {
      lastErr = err;
      if (/没有找到在线的客户机|没有上报/.test((err as Error).message)) break; // 机器不在线，重试没用
      await new Promise((r) => setTimeout(r, 3000));
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("连接失败");
}

/** 选一个 AI，在项目里新开对话并连上这台机器。 */
export function ConnectMachineDialog(props: { project: ProjectView; machine: ProjectMachine | null; onOpenChange: (open: boolean) => void }) {
  const [busy, setBusy] = useState<SessionKind | null>(null);
  const m = props.machine;
  const go = async (kind: SessionKind) => {
    if (!m) return;
    setBusy(kind);
    try {
      await connectMachine(props.project, m, kind);
      props.onOpenChange(false);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dialog open={!!m} onOpenChange={(o) => !busy && props.onOpenChange(o)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>连接 {m?.name}</DialogTitle>
          <DialogDescription>选一个 AI。会在「{props.project.note || props.project.name}」里新开一个对话，画面显示在对话旁边，这个 AI 能操作这台机器。</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-2" role="group" aria-label="选择 AI">
          {REMOTE_KINDS.map((k) => (
            <Button key={k} variant="outline" className="h-auto justify-start gap-2 py-2" disabled={!!busy} onClick={() => void go(k)}>
              {busy === k ? <Spinner /> : <AgentIcon kind={k} size="sm" />}
              {KIND_NAME[k]}
            </Button>
          ))}
        </div>
        {busy && <p className="text-xs text-muted-foreground">正在新开对话并连接，最多等 40 秒…</p>}
      </DialogContent>
    </Dialog>
  );
}

/** 从在线的客户机里选，绑定到项目（已绑定的可以取消勾选来解绑）。 */
export function BindMachinesDialog(props: { project: ProjectView; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { machines, error } = useRemoteMachines();
  const bound = props.project.machines ?? [];
  const [picked, setPicked] = useState<Record<string, ProjectMachine>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (props.open) setPicked(Object.fromEntries(bound.map((m) => [m.id, m])));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open]);

  // 在线的 + 已绑定但现在离线的，都列出来
  const rows: (ProjectMachine & { online: boolean })[] = [
    ...(machines ?? []).map((m) => ({ id: m.id, name: m.name, os: m.os, rustdeskId: m.rustdeskId, online: true })),
    ...bound.filter((b) => !(machines ?? []).some((m) => m.id === b.id)).map((b) => ({ ...b, online: false })),
  ];

  const toggle = (m: ProjectMachine) =>
    setPicked((cur) => {
      const next = { ...cur };
      if (next[m.id]) delete next[m.id];
      else next[m.id] = { id: m.id, name: m.name, ...(m.os ? { os: m.os } : {}), ...(m.rustdeskId ? { rustdeskId: m.rustdeskId } : {}) };
      return next;
    });

  const save = async () => {
    setBusy(true);
    try {
      await api.updateProject(props.project.id, { machines: Object.values(picked) });
      toast.success("已保存，并更新了项目的 PROJECT.md");
      props.onOpenChange(false);
    } catch (err) {
      fail(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>绑定客户机器</DialogTitle>
          <DialogDescription>绑定后，这个项目里的对话和聊天室都能直接连这台机器；机器信息（不含密码）会写进项目的 PROJECT.md。</DialogDescription>
        </DialogHeader>
        {machines === null && !error ? (
          <Spinner className="mx-auto my-4" />
        ) : (
          <>
            {error && <p className="text-xs text-destructive">{error}</p>}
            {rows.length === 0 ? (
              <p className="py-4 text-center text-sm text-muted-foreground">现在没有在线的客户机。客户装好「远程协助」并联网后会出现在这里。</p>
            ) : (
              <div className="flex max-h-72 flex-col gap-0.5 overflow-y-auto" role="listbox" aria-label="客户机器">
                {rows.map((m) => (
                  <label key={m.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-accent/60">
                    <Checkbox checked={!!picked[m.id]} onCheckedChange={() => toggle(m)} aria-label={m.name} />
                    <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{m.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{[m.os, m.rustdeskId && `编号 ${m.rustdeskId}`].filter(Boolean).join(" · ")}</span>
                    </span>
                    <span className={cn("size-2 shrink-0 rounded-full", m.online ? "bg-status-done" : "bg-muted-foreground/40")} title={m.online ? "在线" : "离线"} />
                  </label>
                ))}
              </div>
            )}
          </>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => props.onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={busy} onClick={() => void save()}>
            保存
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 项目页「远程」栏顶部：绑定的机器，在线状态，一点就连。 */
export function BoundMachines({ project }: { project: ProjectView }) {
  const { machines } = useRemoteMachines();
  const bound = project.machines ?? [];
  const [binding, setBinding] = useState(false);
  const [connecting, setConnecting] = useState<ProjectMachine | null>(null);
  const isOnline = (id: string) => (machines ?? []).some((m) => m.id === id);
  const unbind = (id: string) =>
    api
      .updateProject(project.id, { machines: bound.filter((m) => m.id !== id) })
      .then(() => toast.success("已解绑"), fail);

  return (
    <section aria-label="绑定的客户机器" className="flex flex-col gap-2 rounded-lg border p-3">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium">客户机器</span>
        <Button size="sm" variant="outline" onClick={() => setBinding(true)}>
          <PlusIcon /> 绑定机器
        </Button>
      </div>
      {bound.length === 0 ? (
        <p className="text-sm text-muted-foreground">还没有绑定机器。绑定后，项目里的对话和聊天室都能直接连它，机器信息会写进 PROJECT.md。</p>
      ) : (
        <div className="flex flex-col gap-1">
          {bound.map((m) => {
            const on = isOnline(m.id);
            return (
              <div key={m.id} className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5">
                <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 truncate text-sm">
                    {m.name}
                    <span className={cn("size-1.5 shrink-0 rounded-full", on ? "bg-status-done" : "bg-muted-foreground/40")} />
                    <span className="text-xs text-muted-foreground">{machines === null ? "" : on ? "在线" : "离线"}</span>
                  </div>
                  <div className="truncate text-xs text-muted-foreground">{[m.os, m.rustdeskId && `编号 ${m.rustdeskId}`].filter(Boolean).join(" · ")}</div>
                </div>
                <Button size="sm" disabled={!on} onClick={() => setConnecting(m)} aria-label={`连接 ${m.name}`}>
                  <LinkIcon /> 连接
                </Button>
                <Button size="icon-sm" variant="ghost" aria-label={`解绑 ${m.name}`} title="解绑" onClick={() => void unbind(m.id)}>
                  <UnlinkIcon />
                </Button>
              </div>
            );
          })}
        </div>
      )}
      <BindMachinesDialog project={project} open={binding} onOpenChange={setBinding} />
      <ConnectMachineDialog project={project} machine={connecting} onOpenChange={(o) => !o && setConnecting(null)} />
    </section>
  );
}
