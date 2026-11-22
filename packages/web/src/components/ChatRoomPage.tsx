import type { SessionKind } from "@projdeck/shared";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PauseCircleIcon,
  PencilIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { api } from "../api.ts";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { useLive, useWide } from "../live.ts";
import { openSession } from "../router.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { confirmDialog } from "./Confirm.tsx";
import { Markdown } from "./Markdown.tsx";
import { useStickToBottom } from "./useStickToBottom.ts";
import { announceRoom, onRoomSelected } from "@/lib/chatChannels.ts";
import { attachableSessions, defaultAgentName } from "@/lib/chatAttach.ts";

/** 聊天室里的一条消息（agentchattr 的消息格式）。 */
interface Msg {
  id: number;
  sender: string;
  text: string;
  time: string;
  type: string;
  /** 所在的聊天室（agentchattr 的频道）；房间改名时跟着改。 */
  channel: string;
}

/** 聊天室里的一个 agent：颜色、名字、在不在线、在不在干活。 */
interface Agent {
  name: string;
  label: string;
  color: string;
  online: boolean;
  busy: boolean;
}

/** 默认的聊天室，删不掉也改不了名。 */
const GENERAL = "general";
type ChatAgentBase = "claude" | "codex" | "agy" | "deepseek";
/** 能新建的 agent（和 agentd / start_agent.sh 的白名单一致）。 */
const CHAT_AGENT_KINDS: [ChatAgentBase, string][] = [
  ["claude", "Claude"],
  ["codex", "Codex"],
  ["deepseek", "DeepSeek"],
  ["agy", "Agy"],
];
const ROOM_PREF = "chatRoom";
const ROOM_NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,19}$/u;
const roomLabel = (r: string) => (r === GENERAL ? "大厅" : `# ${r}`);

/** 聊天室里的名字对应哪种 agent 图标（认不出的用首字母圆点）。 */
function kindOf(name: string): SessionKind | null {
  const n = name.toLowerCase().replace(/-\d+$/, "");
  if (n === "claude" || n === "codex" || n === "pi") return n;
  if (n === "agy" || n === "antigravity") return "agy";
  if (n === "deepseek" || n === "harness") return "harness";
  return null;
}

function toMsg(j: unknown): Msg | null {
  if (!j || typeof j !== "object") return null;
  const m = j as Record<string, unknown>;
  if (!Number.isSafeInteger(m.id)) return null;
  const channel = typeof m.channel === "string" && m.channel ? m.channel : GENERAL;
  const time = typeof m.time === "string" ? m.time : "";
  return { id: m.id as number, sender: String(m.sender ?? ""), text: String(m.text ?? ""), time: time.slice(0, 5), type: String(m.type ?? "chat"), channel };
}

/**
 * AI 聊天室：电脑上的 agentchattr（经 agentd 的 /ws/chat 中转，和手机 App 用同一条通道）。
 * 在这里 @ 某个 agent，它会在自己的会话里读到消息并回复；agent 之间也能互相 @。
 * 可以开多个聊天室（agentchattr 的频道），每个聊天室的消息和「连续对话轮数」各自独立；
 * agent 是共用的，同一个 agent 在哪个聊天室被 @ 就回到哪个聊天室。
 */
export function ChatRoomPage() {
  const wide = useWide();
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  /** 所有出现过的 agent 的名字和颜色（不在线的也要能显示历史消息）。 */
  const [known, setKnown] = useState<Record<string, { label: string; color: string }>>({});
  const [typing, setTyping] = useState<Set<string>>(new Set());
  const [paused, setPaused] = useState(false);
  const [connected, setConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [rooms, setRooms] = useState<string[]>([GENERAL]);
  const [room, setRoom] = useState(() => localStorage.getItem(ROOM_PREF) || GENERAL);
  const [unread, setUnread] = useState<Record<string, number>>({});
  /** 新建 / 改名的输入框：确认（服务端 settings 回来后切过去）之前一直显示。 */
  const [editing, setEditing] = useState<{ mode: "create" | "rename"; value: string } | null>(null);
  const [menu, setMenu] = useState(false);
  /** 「新建 agent」对话框：选类型、起名字，agentd 去 herdr 里启动一个。 */
  const [adding, setAdding] = useState<{ base: ChatAgentBase; name: string } | null>(null);
  const [addingBusy, setAddingBusy] = useState(false);
  // 「新建」启动一个新的 agent；「已有会话」把已经建好的对话拉进聊天室
  const [addMode, setAddMode] = useState<"new" | "existing">("new");
  const [pickedPane, setPickedPane] = useState<string | null>(null);
  const [sessionQuery, setSessionQuery] = useState("");
  const { overview } = useLive();
  const attachable = attachableSessions(overview, sessionQuery);
  const pendingRoom = useRef<string | null>(null);
  const roomRef = useRef(room);
  roomRef.current = room;
  const wsRef = useRef<WebSocket | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  // 侧栏点了某个聊天室：页面已经打开时直接切过去
  useEffect(
    () =>
      onRoomSelected((r) => {
        if (r && r !== roomRef.current) switchTo(r);
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const { ref: scroller, atBottom, scrollToBottom } = useStickToBottom<HTMLDivElement>([msgs, typing, room]);

  useEffect(() => {
    let disposed = false;
    let backoff = 1000;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const ids = new Set<number>();

    const onEvent = (e: Record<string, unknown>) => {
      switch (e.type) {
        case "history": {
          const add = ((e.messages as unknown[]) ?? []).map(toMsg).filter((m): m is Msg => !!m && !ids.has(m.id));
          for (const m of add) ids.add(m.id);
          setMsgs((xs) => [...xs, ...add].sort((a, b) => a.id - b.id));
          break;
        }
        case "history_complete":
          setLoading(false);
          break;
        case "message": {
          const m = toMsg(e.data);
          if (m && !ids.has(m.id)) {
            ids.add(m.id);
            setMsgs((xs) => [...xs, m]);
            if (m.channel !== roomRef.current && m.sender !== "user" && m.sender !== "system") {
              setUnread((u) => ({ ...u, [m.channel]: (u[m.channel] ?? 0) + 1 }));
            }
          }
          const sender = (e.data as { sender?: string } | null)?.sender;
          if (sender) setTyping((t) => (t.has(sender) ? new Set([...t].filter((x) => x !== sender)) : t));
          break;
        }
        case "clear": {
          const ch = e.channel == null ? null : String(e.channel);
          setMsgs((xs) => xs.filter((m) => !(ch == null || m.channel === ch)));
          if (ch == null) ids.clear();
          break;
        }
        case "settings": {
          const channels = (e.data as { channels?: unknown } | null)?.channels;
          if (Array.isArray(channels)) {
            const list = channels.filter((c): c is string => typeof c === "string" && !!c);
            if (!list.includes(GENERAL)) list.unshift(GENERAL);
            setRooms(list);
            const pending = pendingRoom.current;
            if (pending && list.includes(pending)) {
              pendingRoom.current = null;
              switchTo(pending);
            } else if (!list.includes(roomRef.current)) {
              switchTo(GENERAL);
            }
            setUnread((u) => Object.fromEntries(Object.entries(u).filter(([k]) => list.includes(k))));
          }
          break;
        }
        case "channel_renamed": {
          const from = String(e.old_name ?? "");
          const to = String(e.new_name ?? "");
          setMsgs((xs) => xs.map((m) => (m.channel === from ? { ...m, channel: to } : m)));
          setUnread((u) => {
            const next: Record<string, number> = { ...u };
            const n = next[from];
            delete next[from];
            if (n !== undefined) next[to] = n;
            return next;
          });
          if (roomRef.current === from) switchTo(to);
          if (pendingRoom.current === from) pendingRoom.current = to;
          break;
        }
        case "base_colors":
          if (e.data && typeof e.data === "object") {
            const next: Record<string, { label: string; color: string }> = {};
            for (const [name, v] of Object.entries(e.data as Record<string, { label?: string; color?: string }>)) {
              next[name] = { label: v?.label ?? name, color: v?.color ?? "#888" };
            }
            setKnown((k) => ({ ...k, ...next }));
          }
          break;
        case "status":
          if (e.data && typeof e.data === "object") {
            const data = e.data as Record<string, unknown>;
            setPaused(data.paused === true);
            const list: Agent[] = [];
            for (const [name, v] of Object.entries(data)) {
              if (!v || typeof v !== "object") continue;
              const a = v as { label?: string; color?: string; available?: boolean; busy?: boolean };
              list.push({ name, label: a.label ?? name, color: a.color ?? "#888", online: a.available === true, busy: a.busy === true });
            }
            list.sort((a, b) => a.name.localeCompare(b.name));
            setAgents(list);
            setKnown((k) => ({ ...k, ...Object.fromEntries(list.map((a) => [a.name, { label: a.label, color: a.color }])) }));
          }
          break;
        case "typing": {
          const agent = String(e.agent ?? "");
          setTyping((t) => {
            const next = new Set(t);
            if (e.active === true) next.add(agent);
            else next.delete(agent);
            return next;
          });
          break;
        }
        case "relay_error":
          setError(String(e.message ?? "连不上聊天室"));
          setLoading(false);
          break;
      }
    };

    const connect = () => {
      if (disposed) return;
      const proto = location.protocol === "https:" ? "wss" : "ws";
      const ws = new WebSocket(`${proto}://${location.host}/ws/chat`);
      wsRef.current = ws;
      ws.onmessage = (ev) => {
        backoff = 1000;
        setConnected(true);
        setError(null);
        try {
          onEvent(JSON.parse(String(ev.data)) as Record<string, unknown>);
        } catch {
          // 认不出的事件跳过
        }
      };
      ws.onclose = () => {
        if (disposed || wsRef.current !== ws) return;
        setConnected(false);
        retry = setTimeout(() => {
          // 重连会重新收到全部历史，先清掉
          ids.clear();
          setMsgs([]);
          setLoading(true);
          connect();
        }, backoff);
        backoff = Math.min(backoff * 2, 30_000);
      };
    };
    connect();
    return () => {
      disposed = true;
      clearTimeout(retry);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  function switchTo(r: string) {
    setRoom(r);
    roomRef.current = r;
    localStorage.setItem(ROOM_PREF, r);
    announceRoom(r); // 侧栏的聊天室列表跟着高亮
    setUnread((u) => {
      const next = { ...u };
      delete next[r];
      return next;
    });
  }

  const send = (override?: string) => {
    const t = (override ?? text).trim();
    const ws = wsRef.current;
    if (!t || !connected || ws?.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: "message", text: t, channel: room }));
    if (override === undefined) setText("");
  };

  /** 在光标处插入「@名字 」。 */
  const mention = (name: string) => {
    const el = input.current;
    const start = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? text.length;
    const before = text.slice(0, start);
    const pad = before === "" || /[\s]$/.test(before) ? "" : " ";
    const insert = `${pad}@${name} `;
    setText(before + insert + text.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      const pos = start + insert.length;
      el?.setSelectionRange(pos, pos);
    });
  };

  /** 提交新建 / 改名；名字不合法或重名时留在输入框里继续改。 */
  const submitEditing = () => {
    if (!editing) return;
    const name = editing.value.trim().toLowerCase();
    if (!name) return setEditing(null);
    if (!ROOM_NAME.test(name)) {
      toast.error("名字只能用中文、字母、数字、- 和 _，不能有空格，最多 20 个字");
      return;
    }
    const clash = rooms.includes(name) && !(editing.mode === "rename" && name === room);
    if (clash) {
      toast.error(`已经有叫「${name}」的聊天室了`);
      return;
    }
    const ws = wsRef.current;
    if (ws?.readyState !== WebSocket.OPEN) return;
    if (editing.mode === "create") {
      pendingRoom.current = name;
      ws.send(JSON.stringify({ type: "channel_create", name }));
    } else {
      ws.send(JSON.stringify({ type: "channel_rename", old_name: room, new_name: name }));
    }
    setEditing(null);
  };

  const removeRoom = async () => {
    setMenu(false);
    if (room === GENERAL) return;
    const ok = await confirmDialog({
      title: `删除聊天室「${room}」？`,
      description: "这个聊天室里的聊天记录会一起删除。agent 自己会话里的内容不受影响。",
      action: "删除",
      destructive: true,
    });
    if (!ok) return;
    wsRef.current?.send(JSON.stringify({ type: "channel_delete", name: room }));
  };

  const online = agents.filter((a) => a.online);
  const shown = msgs.filter((m) => m.channel === room);
  const status = !connected ? (error ? "未连接" : "连接中…") : online.length === 0 ? "没有 agent 在线" : `${online.length} 个 agent 在线`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b px-2 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2">
        {!wide && (
          <Button variant="ghost" size="icon" aria-label="返回" onClick={() => openSession(null)}>
            <ArrowLeftIcon />
          </Button>
        )}
        <span className={cn("inline-flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary ring-1 ring-primary/25", wide && "ml-1")}>
          <MessagesSquareIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">
            AI 聊天室 <span className="text-muted-foreground">· {roomLabel(room)}</span>
          </div>
          <div className="truncate text-xs text-muted-foreground">{status}</div>
        </div>
      </header>

      {/* 聊天室切换：点一下切换；输入框出现时新建 / 改名 */}
      <div className="flex items-center gap-1.5 overflow-x-auto border-b px-2 py-1.5 [scrollbar-width:none]">
        {editing ? (
          <div className="flex min-w-64 flex-1 items-center gap-1">
            <input
              autoFocus
              aria-label={editing.mode === "create" ? "新聊天室的名字" : "聊天室的新名字"}
              value={editing.value}
              onChange={(e) => setEditing({ ...editing, value: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) submitEditing();
                if (e.key === "Escape") setEditing(null);
              }}
              placeholder={editing.mode === "create" ? "新聊天室的名字（可以用中文）" : "新的名字"}
              className="h-7 min-w-0 flex-1 rounded-md border bg-card px-2 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
            />
            <Button size="icon-sm" variant="ghost" aria-label="确定" onClick={submitEditing}>
              <CheckIcon />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label="取消" onClick={() => setEditing(null)}>
              <XIcon />
            </Button>
          </div>
        ) : (
          <>
            {rooms.map((r) => (
              <button
                key={r}
                onClick={() => switchTo(r)}
                className={cn(
                  "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[13px] transition-colors",
                  r === room ? "border-primary/40 bg-primary/10 text-foreground" : "text-muted-foreground hover:bg-accent",
                )}
              >
                {roomLabel(r)}
                {r !== room && (unread[r] ?? 0) > 0 && (
                  <span className="rounded-full bg-status-blocked px-1.5 text-[10px] leading-4 text-white tabular-nums">{unread[r]}</span>
                )}
              </button>
            ))}
            <button
              className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-dashed px-2 py-0.5 text-[13px] text-muted-foreground transition-colors hover:bg-accent"
              onClick={() => setEditing({ mode: "create", value: "" })}
            >
              <PlusIcon className="size-3.5" /> 新建
            </button>
            {room !== GENERAL && (
              <div className="relative shrink-0">
                <button
                  aria-label="管理这个聊天室"
                  className="inline-flex size-6 items-center justify-center rounded-full border text-muted-foreground transition-colors hover:bg-accent"
                  onClick={() => setMenu((m) => !m)}
                >
                  <MoreHorizontalIcon className="size-4" />
                </button>
                {menu && (
                  <>
                    <div className="fixed inset-0 z-10" onClick={() => setMenu(false)} />
                    <div className="absolute top-7 right-0 z-20 w-36 overflow-hidden rounded-md border bg-popover py-1 text-[13px] shadow-md">
                      <button
                        className="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-accent"
                        onClick={() => {
                          setMenu(false);
                          setEditing({ mode: "rename", value: room });
                        }}
                      >
                        <PencilIcon className="size-3.5" /> 改名
                      </button>
                      <button className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-destructive hover:bg-accent" onClick={() => void removeRoom()}>
                        <XIcon className="size-3.5" /> 删除聊天室
                      </button>
                    </div>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* 一个 agent 都没有时也要显示这一行：「+ 新 agent」是唯一能把第一个 agent 加进来的入口 */}
      {connected && (
        <div className="flex flex-wrap gap-x-4 gap-y-1 border-b px-3 py-1.5 text-xs">
          {agents.map((a) => {
            const thinking = a.busy || typing.has(a.name);
            return (
              <span key={a.name} className={cn("inline-flex items-center gap-1.5", !a.online && "text-muted-foreground")}>
                <span
                  className={cn(
                    "size-2 rounded-full",
                    !a.online ? "bg-muted-foreground/40" : thinking ? "animate-pulse bg-status-working" : "bg-status-done",
                  )}
                />
                {thinking ? `${a.label} 思考中` : a.label}
              </span>
            );
          })}
          <button
            className="inline-flex items-center gap-0.5 rounded-full border border-dashed px-2 text-[11px] text-muted-foreground transition-colors hover:bg-accent"
            onClick={() => {
              setAddMode("new");
              setPickedPane(null);
              setSessionQuery("");
              setAdding({ base: "claude", name: "" });
            }}
          >
            <PlusIcon className="size-3" /> 新 agent
          </button>
        </div>
      )}

      {paused && (
        <div className="flex items-center gap-2 border-b bg-status-blocked/10 px-3 py-1.5 text-sm">
          <PauseCircleIcon className="size-4 shrink-0 text-status-blocked" />
          <span className="flex-1">agent 之间连续对话太多轮，已自动暂停</span>
          <Button size="sm" variant="ghost" onClick={() => send("/continue")}>
            继续
          </Button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        <div ref={scroller} className="h-full overflow-y-auto">
          <div className="mx-auto flex max-w-3xl flex-col px-3 py-3">
            {error && !connected ? (
              <div className="flex flex-col items-center gap-3 px-6 py-16 text-center text-sm text-muted-foreground">
                <MessagesSquareIcon className="size-9" />
                <p className="leading-relaxed">{error}</p>
              </div>
            ) : loading ? (
              <div className="flex justify-center py-16">
                <Spinner />
              </div>
            ) : shown.length === 0 ? (
              <p className="py-16 text-center text-sm text-muted-foreground">还没有消息。@ 一个 agent 开始讨论</p>
            ) : (
              shown.map((m, i) => <Bubble key={m.id} msg={m} prev={shown[i - 1]} known={known} />)
            )}
          </div>
        </div>
        {!atBottom && (
          <Button
            size="icon-sm"
            variant="secondary"
            className="absolute right-4 bottom-3 rounded-full shadow"
            aria-label="回到底部"
            onClick={scrollToBottom}
          >
            <ArrowDownIcon />
          </Button>
        )}
      </div>

      <div className="border-t bg-background px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))]">
        <div className="mx-auto max-w-3xl">
          {online.length > 0 && (
            <div className="mb-1.5 flex gap-1.5 overflow-x-auto [scrollbar-width:none]">
              {online.map((a) => (
                <button
                  key={a.name}
                  className="shrink-0 rounded-full border px-2.5 py-0.5 text-[13px] transition-colors hover:bg-accent"
                  style={{ color: a.color }}
                  onClick={() => mention(a.name)}
                >
                  @{a.name}
                </button>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <textarea
              ref={input}
              value={text}
              rows={1}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                // 电脑上回车发送、Shift+回车换行；手机上回车只换行，用发送按钮提交。输入法组字时的回车不算
                if (wide && e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
              placeholder={connected ? (wide ? "@ 一个 agent 说点什么（回车发送，Shift+回车换行）" : "@ 一个 agent 说点什么") : "连接中…"}
              className="field-sizing-content max-h-[33vh] min-h-10 flex-1 resize-none rounded-2xl border bg-card px-3.5 py-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring/50 md:text-sm"
            />
            <Button size="icon" className="shrink-0 rounded-full" aria-label="发送" disabled={!connected || !text.trim()} onClick={() => send()}>
              <ArrowUpIcon />
            </Button>
          </div>
        </div>
      </div>

      <Dialog open={!!adding} onOpenChange={(open) => !open && setAdding(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>加一个 agent</DialogTitle>
            <DialogDescription>
              {addMode === "new"
                ? "会在电脑上启动一个新的 Claude 或 Codex 会话并把它加进聊天室。名字留空就用默认的 claude-2 这种。"
                : "选一个已经建好的对话拉进聊天室：在聊天室里 @ 它的名字，消息就转发给那个对话，它的回复再发回聊天室。"}
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3 py-1">
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-0.5 text-sm" role="tablist" aria-label="加入方式">
              {(["new", "existing"] as const).map((m) => (
                <button
                  key={m}
                  role="tab"
                  aria-selected={addMode === m}
                  onClick={() => setAddMode(m)}
                  className={cn("rounded-md px-3 py-1 transition-colors", addMode === m ? "bg-background shadow-xs" : "text-muted-foreground hover:text-foreground")}
                >
                  {m === "new" ? "新建" : "已有会话"}
                </button>
              ))}
            </div>
            {addMode === "existing" && (
              <div className="flex flex-col gap-2">
                <Input value={sessionQuery} placeholder="搜索对话名称或项目" onChange={(e) => setSessionQuery(e.target.value)} />
                <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto rounded-lg border p-1" role="listbox" aria-label="已有会话">
                  {attachable.length === 0 ? (
                    <p className="px-2 py-3 text-center text-xs text-muted-foreground">没有可以拉进来的对话</p>
                  ) : (
                    attachable.map((a) => (
                      <button
                        key={a.paneId}
                        role="option"
                        aria-selected={pickedPane === a.paneId}
                        onClick={() => {
                          setPickedPane(a.paneId);
                          setAdding((cur) => cur && { ...cur, name: cur.name || defaultAgentName(a.title) });
                        }}
                        className={cn("flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm", pickedPane === a.paneId ? "bg-accent" : "hover:bg-accent/60")}
                      >
                        <AgentIcon kind={a.kind} size="sm" />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{a.title}</span>
                          <span className="block truncate text-xs text-muted-foreground">{a.project}</span>
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}
            <div className={cn("grid grid-cols-2 gap-2", addMode === "existing" && "hidden")}>
              {CHAT_AGENT_KINDS.map(([k, label]) => (
                <button
                  key={k}
                  onClick={() => setAdding((a) => a && { ...a, base: k })}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-sm transition-colors",
                    adding?.base === k ? "border-primary/50 bg-primary/10" : "hover:bg-accent",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            <Input
              autoFocus
              value={adding?.name ?? ""}
              placeholder={addMode === "existing" ? "它在聊天室里的名字（必填，可以中文）" : "名字（可以中文，比如：架构师）"}
              onChange={(e) => setAdding((a) => a && { ...a, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void submitAgent();
              }}
            />
            <p className="text-xs text-muted-foreground">
              名字会用在聊天室里 @ 它。每个实例都是独立的模型会话，聊一次算一次额度。
            </p>
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setAdding(null)}>
              取消
            </Button>
            <Button disabled={addingBusy || (addMode === "existing" && (!pickedPane || !(adding?.name ?? "").trim()))} onClick={() => void submitAgent()}>
              {addingBusy ? "启动中…" : addMode === "existing" ? "拉进聊天室" : "启动"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );

  async function submitAgent() {
    if (!adding) return;
    setAddingBusy(true);
    try {
      if (addMode === "existing") {
        if (!pickedPane) throw new Error("先选一个对话");
        await api.attachChatSession(pickedPane, adding.name.trim());
        toast.success("正在加入，几秒后出现在上面的在线列表里");
      } else {
        await api.createChatAgent(adding.base, adding.name.trim());
        toast.success("正在启动，几秒后出现在上面的在线列表里");
      }
      setAdding(null);
    } catch (err) {
      toast.error(`启动失败：${(err as Error).message}`);
    } finally {
      setAddingBusy(false);
    }
  }
}

function Bubble({ msg: m, prev, known }: { msg: Msg; prev: Msg | undefined; known: Record<string, { label: string; color: string }> }) {
  const same = prev?.sender === m.sender && prev.type === m.type;
  if (m.sender === "system" || (m.type !== "chat" && m.type !== "message")) {
    return <p className="py-1.5 text-center text-xs text-muted-foreground">{m.text}</p>;
  }
  const agent = known[m.sender];
  if (!agent) {
    // 人发的（网页、手机上的你）：靠右
    return (
      <div className={cn("flex justify-end pl-12", same ? "mt-1" : "mt-3")}>
        <div className="rounded-2xl bg-secondary px-3.5 py-2 text-[15px] leading-relaxed whitespace-pre-wrap break-words">{m.text}</div>
      </div>
    );
  }
  const kind = kindOf(m.sender);
  return (
    <div className={cn("flex gap-2", same ? "mt-0.5" : "mt-3")}>
      <div className="w-7 shrink-0 pt-0.5">
        {!same &&
          (kind ? (
            <AgentIcon kind={kind} size="sm" />
          ) : (
            <span
              className="inline-flex size-6 items-center justify-center rounded-full text-xs"
              style={{ color: agent.color, background: `${agent.color}33` }}
            >
              {agent.label.charAt(0).toUpperCase()}
            </span>
          ))}
      </div>
      <div className="min-w-0 flex-1">
        {!same && (
          <div className="mb-0.5 text-[13px]">
            <span className="font-semibold" style={{ color: agent.color }}>
              {agent.label}
            </span>
            <span className="ml-2 text-[11px] text-muted-foreground">{m.time}</span>
          </div>
        )}
        <Markdown text={m.text} />
      </div>
    </div>
  );
}
