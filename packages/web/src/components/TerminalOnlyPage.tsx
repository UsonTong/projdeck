import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Spinner } from "@/components/ui/spinner";
import { useTerminalTheme } from "@/lib/terminalTheme";
import { uploadFile } from "@/lib/upload";
import { useLive, useWide } from "../live.ts";
import { Composer } from "./Composer.tsx";
import type { TerminalHandle } from "./GhosttyTerminal.tsx";
import { GhosttyTerminal } from "./GhosttyTerminal.tsx";
import { KeyBar } from "./KeyBar.tsx";

/** 和网页的会话页共用同一个字号设置（手机上默认 12px，双指缩放后记住）。 */
const FONT_KEY = "projdeck:termFontSize";

/**
 * 只包含 Ghostty 终端和手机按键条的页面，供安卓原生端用 WebView 加载：
 * 和网页终端是同一个 ghostty-web WASM 引擎，不经过 Flutter 的 xterm 渲染。
 * 按键条上可以上传图片 / 视频 / 文件（上传后把电脑上的路径粘贴进终端），
 * 也可以打开输入框：中文输入法、长文本、语音输入都比直接在终端里打字顺手。
 */
export function TerminalOnlyPage({ paneId, herdr = false }: { paneId: string; herdr?: boolean }) {
  const theme = useTerminalTheme();
  const wide = useWide();
  const { overview } = useLive();
  const term = useRef<TerminalHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [fontSize, setFontSizeState] = useState(() => Number(localStorage.getItem(FONT_KEY)) || 0);
  const [ctrl, setCtrl] = useState(false);
  const [composerOpen, setComposerOpen] = useState(false);
  const session = useMemo(() => {
    if (!overview || herdr) return null;
    for (const p of overview.projects) {
      const s = p.sessions.find((x) => x.paneId === paneId);
      if (s) return s;
    }
    return overview.unassigned.find((x) => x.paneId === paneId) ?? null;
  }, [overview, paneId]);

  if (!theme) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <Spinner />
      </div>
    );
  }
  // 手机屏幕窄：默认 12px（与网页的手机终端一致），电脑上的字号放到手机上只剩 40 来列，TUI 会挤得错乱
  const size = fontSize || (wide ? (theme.fontSizePx ?? 14) : 12);
  const setFontSize = (v: number) => {
    setFontSizeState(v);
    if (v) localStorage.setItem(FONT_KEY, String(v));
    else localStorage.removeItem(FONT_KEY);
  };

  const upload = async (file: File): Promise<string | null> => {
    const id = toast.loading(`正在上传 ${file.name || "文件"}`);
    try {
      const { path } = await uploadFile(paneId, file);
      toast.success(`已上传 ${file.name || "文件"}，路径已粘贴到终端`, { id });
      return path;
    } catch (err) {
      toast.error((err as Error).message, { id });
      return null;
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col" style={{ background: theme.background }}>
      {/* GhosttyTerminal 内部靠 flex-1 撑高，外层必须是 flex 容器，否则高度塌成 0、终端空白且按 80x24 连接 */}
      <div className="flex min-h-0 flex-1 flex-col">
        <GhosttyTerminal
          key={paneId}
          ref={term}
          paneId={paneId}
          herdr={herdr}
          theme={theme}
          padding={{ x: 4, y: 4 }}
          fontSize={size}
          sizing="fit"
          onFile={herdr ? undefined : upload}
          onPickFile={herdr ? undefined : () => fileInput.current?.click()}
          onCtrlChange={setCtrl}
          onFontSize={(d) => setFontSize(d === 0 ? 0 : Math.min(28, Math.max(8, size + d)))}
        />
      </div>
      <KeyBar
        term={term}
        showKeys={!wide}
        ctrl={ctrl}
        composerOpen={composerOpen}
        onToggleComposer={herdr ? undefined : () => setComposerOpen(!composerOpen)}
        onPickFile={herdr ? undefined : () => fileInput.current?.click()}
      />
      {composerOpen && session && !session.capabilities?.readOnly && (
        <Composer paneId={paneId} kind={session.kind} onSent={() => setComposerOpen(false)} />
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
    </div>
  );
}
