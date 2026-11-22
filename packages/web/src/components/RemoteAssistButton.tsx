import { MonitorIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { InputGroupButton } from "@/components/ui/input-group";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { api } from "../api.ts";
import { useLive } from "../live.ts";
import { attachScreen } from "@/lib/remoteScreen.ts";

const LAST_KEY = "projdeck:remote-assist:last";

/** 能用「远程协助」的对话类型：与 agentd 的 REMOTE_ASSIST_KINDS 保持一致（这些智能体都接入了 remote-ops 的终端工具）。 */
export const canRemoteAssist = (kind: string) => ["claude", "codex", "harness", "agy", "agyDesktop"].includes(kind);

/**
 * 「远程协助」弹窗：输入客户的编号 → 电脑上自动打开远程桌面，
 * 并告诉这个对话里的 AI 已连上哪台客户机，之后它可以用 remote-ops 的终端工具操作。
 * 入口有两处：对话输入框里的按钮、会话右上角「更多」菜单（终端视图里没有输入框时用这个）。
 */
export function RemoteAssistDialog(props: { paneId: string; open: boolean; onOpenChange: (open: boolean) => void }) {
  const { paneId, open, onOpenChange } = props;
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);

  // 这个对话所在项目绑定的机器：点一下就连，不用记编号
  const { overview } = useLive();
  const projectMachines = overview?.projects.find((p) => p.sessions.some((s) => s.paneId === paneId))?.machines ?? [];

  const submit = async (override?: string) => {
    const value = (override ?? target).trim();
    if (!value || busy) return;
    setBusy(true);
    try {
      // 画面直接挂在这个对话页上（网页版远程客户端），不再另开 RustDesk 窗口
      const r = await api.remoteAssist(paneId, value, { launch: false, viewer: true });
      localStorage.setItem(LAST_KEY, value);
      onOpenChange(false);
      attachScreen(paneId, { target: value, machineName: r.machine.name, viewer: r.viewer });
      toast.success(`已连接「${r.machine.name}」，屏幕显示在对话旁边`);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // 每次打开时预填上次用的编号（打开由外部控制，所以不能放在 onOpenChange 里）
  useEffect(() => {
    if (open) setTarget(localStorage.getItem(LAST_KEY) ?? "");
  }, [open]);

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>远程协助</DialogTitle>
          <DialogDescription>输入客户安装完成后显示的编号。客户的屏幕会显示在这个对话旁边，并让这个对话里的 AI 能在客户电脑上执行命令。</DialogDescription>
        </DialogHeader>
        {projectMachines.length > 0 && (
          <div className="flex flex-col gap-1.5" role="group" aria-label="这个项目的机器">
            <span className="text-xs text-muted-foreground">这个项目绑定的机器（点一下就连）</span>
            <div className="flex flex-wrap gap-1.5">
              {projectMachines.map((m) => (
                <Button key={m.id} type="button" size="sm" variant="outline" disabled={busy} onClick={() => void submit(m.name)}>
                  {m.name}
                </Button>
              ))}
            </div>
          </div>
        )}
        <Input
          autoFocus
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          placeholder="客户编号，如 66214413"
          aria-label="客户编号"
          inputMode="text"
          autoComplete="off"
          className="text-base md:text-sm"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void submit();
            }
          }}
        />
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button disabled={busy || !target.trim()} onClick={() => void submit()}>
            {busy && <Spinner />}
            连接
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 对话输入框里的按钮。 */
export function RemoteAssistButton(props: { paneId: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <InputGroupButton size="icon-sm" variant="ghost" aria-label="远程协助" onClick={() => setOpen(true)}>
            <MonitorIcon />
          </InputGroupButton>
        </TooltipTrigger>
        <TooltipContent>远程协助：输入客户编号，自动远程并让 AI 可操作</TooltipContent>
      </Tooltip>
      <RemoteAssistDialog paneId={props.paneId} open={open} onOpenChange={setOpen} />
    </>
  );
}
