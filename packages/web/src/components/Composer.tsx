import type { SessionKind } from "@projdeck/shared";
import { FileIcon, PaperclipIcon, SquareIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { ArrowUp, Check, LoaderCircle } from "lucide";
import { MorphIcon } from "morphicons/react";
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import { toast } from "sonner";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { Kbd } from "@/components/ui/kbd";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatSize, uploadFile } from "@/lib/upload";
import { cn } from "@/lib/utils";
import { api } from "../api.ts";
import { useLive } from "../live.ts";
import { RemoteAssistButton, canRemoteAssist } from "./RemoteAssistButton.tsx";
import { SlashMenu, supportsSlash, useSlashCommands } from "./SlashMenu.tsx";
import { filterCommands, slashQuery } from "@/lib/slash.ts";
import { isSlashCommand, startProbe } from "@/lib/liveProbe.ts";

interface Attachment {
  id: number;
  name: string;
  size: number;
  /** 图片的本地预览地址；非图片为 null。 */
  preview: string | null;
  /** 上传完成后的本地绝对路径；上传中为 null。 */
  path: string | null;
  error?: string;
}

let nextId = 0;

/** 草稿按会话保存：本机一份（刷新页面不丢），另外通过 live 同步到电脑和手机上的其他页面。 */
const draftKey = (paneId: string) => `projdeck:draft:${paneId}`;

export function Composer(props: {
  paneId: string;
  kind: SessionKind;
  /** 宽屏对话视图下与消息列同宽居中。 */
  centered?: boolean;
  onSent?: () => void;
  /** 会话正在工作：显示「停止」按钮。 */
  working?: boolean;
}) {
  const { paneId, kind } = props;
  const [stopping, setStopping] = useState(false);
  const stop = async () => {
    if (stopping) return;
    setStopping(true);
    try {
      await api.cancel(paneId);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      // 给 agent 一点时间响应；状态变回空闲后按钮自己会消失
      setTimeout(() => setStopping(false), 1200);
    }
  };
  const live = useLive();
  const [text, setTextState] = useState(() => live.getDraft(paneId) || localStorage.getItem(draftKey(paneId)) || "");
  const [focused, setFocused] = useState(false);
  const setText = (v: string) => {
    setTextState(v);
    live.setDraft(paneId, v);
  };
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [sending, setSending] = useState(false);
  // 发送成功后发送按钮短暂显示对勾
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!sent) return;
    const t = setTimeout(() => setSent(false), 1200);
    return () => clearTimeout(t);
  }, [sent]);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);

  // 斜杠命令列表：只在敲「/xxx」（还没敲空格）时弹出
  const slashList = useSlashCommands(paneId, supportsSlash(kind));
  const query = supportsSlash(kind) ? slashQuery(text) : null;
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashClosed, setSlashClosed] = useState(false);
  const slashItems = query !== null && !slashClosed ? filterCommands(slashList, query) : [];
  const menuOpen = slashItems.length > 0;
  useEffect(() => {
    setSlashIndex(0);
    setSlashClosed(false);
  }, [query]);
  const pickSlash = (name: string) => {
    setText(`/${name} `);
    textarea.current?.focus();
  };

  useEffect(() => {
    if (text) localStorage.setItem(draftKey(paneId), text);
    else localStorage.removeItem(draftKey(paneId));
  }, [paneId, text]);

  // 别的设备改了草稿：没在输入时跟着变；正在输入就以本地为准
  useEffect(() => {
    if (focused) return;
    const remote = live.getDraft(paneId);
    if (remote && remote !== text) setTextState(remote);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.version, paneId, focused]);

  const addFiles = (files: File[]) => {
    if (!files.length) return;
    if (kind === "harness") {
      toast.error("Harness 附件上传尚未接入，请先发送文本消息");
      return;
    }
    for (const file of files) {
      const id = nextId++;
      const preview = file.type.startsWith("image/") ? URL.createObjectURL(file) : null;
      setAttachments((xs) => [...xs, { id, name: file.name || "file", size: file.size, preview, path: null }]);
      void uploadFile(paneId, file).then(
        ({ path }) => setAttachments((xs) => xs.map((a) => (a.id === id ? { ...a, path } : a))),
        (err: Error) => setAttachments((xs) => xs.map((a) => (a.id === id ? { ...a, error: err.message } : a))),
      );
    }
  };

  const onPaste = (e: ClipboardEvent) => {
    const files = [...e.clipboardData.files];
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    addFiles([...e.dataTransfer.files]);
  };

  const remove = (id: number) =>
    setAttachments((xs) => {
      const a = xs.find((x) => x.id === id);
      if (a?.preview) URL.revokeObjectURL(a.preview);
      return xs.filter((x) => x.id !== id);
    });

  const uploading = attachments.some((a) => !a.path && !a.error);
  const ready = attachments.filter((a) => a.path);
  const canSend = !sending && !uploading && (text.trim() !== "" || ready.length > 0);

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    try {
      const slash = supportsSlash(kind) && isSlashCommand(text);
      await api.prompt(paneId, text, ready.map((a) => a.path!));
      // 斜杠命令可能弹出菜单（/model、/resume…），接下来一小段时间主动读终端画面把它显示出来
      if (slash) startProbe(paneId);
      live.clearDraft(paneId);
      setTextState("");
      attachments.forEach((a) => a.preview && URL.revokeObjectURL(a.preview));
      setAttachments([]);
      setSent(true);
      props.onSent?.();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="relative border-t bg-background px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] md:px-4 md:pb-4">
      {menuOpen && (
        <div className={cn("absolute inset-x-2 bottom-full md:inset-x-4", props.centered && "mx-auto max-w-3xl")}>
          <SlashMenu items={slashItems} index={slashIndex} onPick={(c) => pickSlash(c.name)} onHover={setSlashIndex} />
        </div>
      )}
      <InputGroup
        className={cn("bg-card transition-colors", props.centered && "mx-auto max-w-3xl", dragging && "border-primary bg-accent")}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        {attachments.length > 0 && (
          <InputGroupAddon align="block-start" className="flex-wrap gap-2 pb-0">
            {attachments.map((a) => (
              <AttachmentChip key={a.id} attachment={a} onRemove={() => remove(a.id)} />
            ))}
          </InputGroupAddon>
        )}
        <InputGroupTextarea
          ref={textarea}
          value={text}
          placeholder={kind === "shell" ? "输入命令" : kind === "harness" ? "输入消息" : dragging ? "松开以上传" : "输入消息，可粘贴或拖入图片和文件"}
          onChange={(e) => setText(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (menuOpen && !e.nativeEvent.isComposing) {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                setSlashIndex((i) => (i + (e.key === "ArrowDown" ? 1 : slashItems.length - 1)) % slashItems.length);
                return;
              }
              if ((e.key === "Tab" || (e.key === "Enter" && !e.metaKey && !e.ctrlKey)) && slashItems[slashIndex]) {
                e.preventDefault();
                pickSlash(slashItems[slashIndex]!.name);
                return;
              }
              if (e.key === "Escape") {
                e.preventDefault();
                setSlashClosed(true);
                return;
              }
            }
            // 电脑上 Ctrl/⌘+Enter 发送；手机上回车只换行，用发送按钮提交
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void send();
            }
          }}
          autoCapitalize={kind === "shell" ? "off" : "sentences"}
          autoCorrect={kind === "shell" ? "off" : "on"}
          spellCheck={kind !== "shell"}
          // 16px 以上，iOS 聚焦时不会自动放大页面
          className="max-h-[33vh] min-h-11 text-base md:text-sm"
        />
        <InputGroupAddon align="block-end">
          {kind !== "shell" && kind !== "harness" && (
            <Tooltip>
              <TooltipTrigger asChild>
                <InputGroupButton size="icon-sm" variant="ghost" aria-label="添加附件" onClick={() => fileInput.current?.click()}>
                  <PaperclipIcon />
                </InputGroupButton>
              </TooltipTrigger>
              <TooltipContent>添加图片或文件（最大 1GB）</TooltipContent>
            </Tooltip>
          )}
          {canRemoteAssist(kind) && <RemoteAssistButton paneId={paneId} />}
          <span className="ml-auto hidden text-xs text-muted-foreground md:inline">
            <Kbd>Ctrl</Kbd> + <Kbd>Enter</Kbd> 发送
          </span>
          {/* 手机上没有上面的快捷键提示，ml-auto 让按钮始终靠右 */}
          <div className="ml-auto flex items-center gap-2 md:ml-0">
            {props.working && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <InputGroupButton size="sm" variant="outline" aria-label="停止" disabled={stopping} onClick={() => void stop()}>
                    {stopping ? <Spinner /> : <SquareIcon className="fill-current" />}
                    停止
                  </InputGroupButton>
                </TooltipTrigger>
                <TooltipContent>停止这一轮（相当于按 Esc）</TooltipContent>
              </Tooltip>
            )}
            <InputGroupButton size="icon-sm" variant="default" className="rounded-full" aria-label="发送" disabled={!canSend} onClick={() => void send()}>
              <MorphIcon
                icon={sending || uploading ? LoaderCircle : sent ? Check : ArrowUp}
                className={cn(sending || uploading ? "animate-spin" : undefined)}
              />
            </InputGroupButton>
          </div>
        </InputGroupAddon>
      </InputGroup>
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          addFiles([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
    </div>
  );
}

function AttachmentChip({ attachment: a, onRemove }: { attachment: Attachment; onRemove: () => void }) {
  const uploading = !a.path && !a.error;
  return (
    <div className="group/chip relative shrink-0" title={a.error ?? a.name}>
      {a.preview ? (
        <img src={a.preview} alt="" className={cn("size-14 rounded-lg border object-cover", uploading && "opacity-40", a.error && "border-destructive opacity-50")} />
      ) : (
        <div className={cn("flex h-14 w-48 items-center gap-2.5 rounded-lg border bg-background px-2.5", a.error && "border-destructive")}>
          <div className="flex size-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            {a.error ? <TriangleAlertIcon className="size-4 text-destructive" /> : uploading ? <Spinner /> : <FileIcon className="size-4" />}
          </div>
          <div className="min-w-0 text-xs">
            <div className="truncate font-medium">{a.name}</div>
            <div className="truncate text-muted-foreground">{a.error ?? formatSize(a.size)}</div>
          </div>
        </div>
      )}
      {a.preview && uploading && <Spinner className="absolute inset-0 m-auto size-4" />}
      <button
        onClick={onRemove}
        aria-label="移除附件"
        className="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border bg-background text-muted-foreground hover:text-foreground"
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}
