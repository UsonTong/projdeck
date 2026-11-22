import type { SessionKind } from "@projdeck/shared";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  LinkIcon,
  MessagesSquareIcon,
  PauseCircleIcon,
  PlusIcon,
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
import { openProject, openSession } from "../router.ts";
import { AgentIcon } from "./AgentIcon.tsx";
import { Markdown } from "./Markdown.tsx";
import { useStickToBottom } from "./useStickToBottom.ts";
import { announceRoom, onRoomSelected } from "@/lib/chatChannels.ts";
import { attachableSessions, defaultAgentName } from "@/lib/chatAttach.ts";
import { useRoomProjects } from "@/lib/chatRoomProjects.ts";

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
  /** 「新建 agent」对话框：选类型、起名字，agentd 去 herdr 里启动一个。 */
  const [adding, setAdding] = useState<{ base: ChatAgentBase; name: string } | null>(null);
  const [addingBusy, setAddingBusy] = useState(false);
  // 「新建」启动一个新的 agent；「已有会话」把已经建好的对话拉进聊天室
  const [addMode, setAddMode] = useState<"new" | "existing">("new");
  const [pickedPane, setPickedPane] = useState<string | null>(null);
  const [sessionQuery, setSessionQuery] = useState("");
  const { overview } = useLive();
  // 这个房间属于哪个项目：有的话，左上角返回到项目的「聊天室」栏；拉已有会话也默认只列这个项目里的
  const roomProjectId = useRoomProjects()[room];
  const roomProject = overview?.projects.find((p) => p.id === roomProjectId);
  const [allProjects, setAllProjects] = useState(false);
  const scoped = !!roomProject && !allProjects;
  const attachable = attachableSessions(overview, sessionQuery, scoped ? roomProject.id : undefined);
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

  const openAdd = (mode: "new" | "existing") => {
    setAddMode(mode);
    setPickedPane(null);
    setSessionQuery("");
    setAdding({ base: "claude", name: "" });
  };

  const online = agents.filter((a) => a.online);
  const shown = msgs.filter((m) => m.channel === room);
  const status = !connected ? (error ? "未连接" : "连接中…") : online.length === 0 ? "没有 agent 在线" : `${online.length} 个 agent 在线`;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex items-center gap-2 border-b px-2 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2">
        {roomProject ? (
          <Button
            variant="ghost"
            size={wide ? "sm" : "icon"}
            aria-label={`返回项目 ${roomProject.note || roomProject.name}`}
            title={`返回项目：${roomProject.note || roomProject.name}`}
            className={wide ? "max-w-44 gap-1 pr-2 pl-1.5" : undefined}
            onClick={() => openProject(roomProject.id, "rooms")}
          >
            <ArrowLeftIcon />
            {wide && <span className="truncate">{roomProject.note || roomProject.name}</span>}
          </Button>
        ) : (
          !wide && (
            <Button variant="ghost" size="icon" aria-label="返回" onClick={() => openSession(null)}>
              <ArrowLeftIcon />
            </Button>
          )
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
        {connected && (
          <div className="flex shrink-0 items-center gap-1.5">
            <Button size="sm" variant="outline" onClick={() => openAdd("new")} aria-label="新建 AI">
              <PlusIcon /> <span className="hidden sm:inline">新建 AI</span>
            </Button>
            <Button size="sm" variant="outline" onClick={() => openAdd("existing")} aria-label="拉取已有会话">
              <LinkIcon /> <span className="hidden sm:inline">拉取已有会话</span>
            </Button>
          </div>
        )}
      </header>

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
                : `${scoped ? `选一个「${roomProject.note || roomProject.name}」项目里已经建好的对话` : "选一个已经建好的对话"}拉进聊天室：在聊天室里 @ 它的名字，消息就转发给那个对话，它的回复再发回聊天室。`}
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
                  {m === "new" ? "新建" : roomProject ? "项目里的会话" : "已有会话"}
                </button>
              ))}
            </div>
            {addMode === "existing" && (
              <div className="flex flex-col gap-2">
                <Input value={sessionQuery} placeholder={scoped ? "搜索对话名称" : "搜索对话名称或项目"} onChange={(e) => setSessionQuery(e.target.value)} />
                {roomProject && (
                  <button className="self-start text-xs text-muted-foreground hover:text-foreground" onClick={() => setAllProjects((v) => !v)}>
                    {scoped ? `只显示「${roomProject.note || roomProject.name}」项目里的对话 · 显示全部项目` : "显示全部项目的对话 · 只看这个项目"}
                  </button>
                )}
                <div className="flex max-h-56 flex-col gap-0.5 overflow-y-auto rounded-lg border p-1" role="listbox" aria-label="已有会话">
                  {attachable.length === 0 ? (
                    <p className="px-2 py-3 text-center text-xs text-muted-foreground">{scoped ? "这个项目里没有可以拉进来的对话" : "没有可以拉进来的对话"}</p>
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
        // 聊天室属于某个项目时，新 agent 的对话也建在这个项目里（项目页的「对话」里能看到）
        await api.createChatAgent(adding.base, adding.name.trim(), roomProject?.id);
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
