import { ExternalLinkIcon, MonitorIcon, RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { api } from "../api.ts";
import { detachScreen, viewerSrc, type ScreenAttach, type Viewer } from "@/lib/remoteScreen.ts";

/** 对话页上挂着的客户机屏幕：网页版 RustDesk 客户端放在 iframe 里，自动登录。 */
export function RemoteScreen(props: { paneId: string; screen: ScreenAttach; className?: string }) {
  const { paneId, screen } = props;
  const [viewer, setViewer] = useState<Viewer | null>(screen.viewer ?? null);
  const [name, setName] = useState(screen.machineName ?? screen.target);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  // 刚连上时带着登录信息；刷新页面或点「重连」就重新取（announce:false，不会再告诉 AI）
  useEffect(() => {
    if (viewer) return;
    let alive = true;
    setError(null);
    api.remoteAssist(paneId, screen.target, { launch: false, viewer: true, announce: false }).then(
      (r) => {
        if (!alive) return;
        if (!r.viewer) return setError("服务端没有返回远程画面的登录信息");
        setName(r.machine.name);
        setViewer(r.viewer);
      },
      (err: Error) => alive && setError(err.message),
    );
    return () => {
      alive = false;
    };
  }, [paneId, screen.target, viewer, nonce]);

  const reload = () => {
    setViewer(null); // 重新取一遍登录信息，也让 iframe 重新加载
    setNonce((n) => n + 1);
  };

  return (
    <section aria-label="远程屏幕" className={props.className}>
      <div className="flex shrink-0 items-center gap-1 border-b bg-muted/30 px-2 py-1 text-xs">
        <MonitorIcon className="size-3.5 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
        <Button size="icon-xs" variant="ghost" aria-label="重新连接" title="重新连接" onClick={reload}>
          <RefreshCwIcon />
        </Button>
        {viewer && (
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="在新窗口打开"
            title="在新窗口打开"
            onClick={() => window.open(viewerSrc(viewer), "_blank", "noopener")}
          >
            <ExternalLinkIcon />
          </Button>
        )}
        <Button size="icon-xs" variant="ghost" aria-label="关闭远程屏幕" title="关闭远程屏幕" onClick={() => detachScreen(paneId)}>
          <XIcon />
        </Button>
      </div>
      {error ? (
        <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground">
          <p>{error}</p>
          <Button size="sm" variant="outline" onClick={reload}>
            重试
          </Button>
        </div>
      ) : viewer ? (
        <iframe
          key={viewerSrc(viewer)}
          title="远程屏幕"
          src={viewerSrc(viewer)}
          allow="clipboard-read; clipboard-write; fullscreen; autoplay"
          className="min-h-0 w-full flex-1 border-0 bg-black"
        />
      ) : (
        <div className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner />
          正在连接…
        </div>
      )}
    </section>
  );
}

