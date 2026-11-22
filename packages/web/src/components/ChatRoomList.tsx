import { FolderOpenIcon, MessagesSquareIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useEffect, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { api } from "../api.ts";
import {
  GENERAL,
  ROOM_NAME,
  createChannel,
  deleteChannel,
  normalizeRoomName,
  renameChannel,
  roomLabel,
  selectRoom,
  useChatChannels,
  useCurrentRoom,
} from "@/lib/chatChannels.ts";
import { groupRooms, refreshRoomProjects, useRoomProjects, useRoomPurposes } from "@/lib/chatRoomProjects.ts";
import { cn } from "@/lib/utils";
import { useLive } from "../live.ts";
import { openChatRoom } from "../router.ts";
import { confirmDialog } from "./Confirm.tsx";

const fail = (err: unknown) => toast.error((err as Error).message);

const subscribeHash = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};
const inChatRoute = () => location.hash === "#/chat";

/** 房间归属：分好项目的、临时的。项目被删掉的房间算临时。 */
export function useGroupedRooms() {
  const { channels, online, connected } = useChatChannels();
  const projectOf = useRoomProjects();
  const { overview } = useLive();
  const known = new Set((overview?.projects ?? []).filter((p) => !p.archived).map((p) => p.id));
  return { channels, online, connected, ...groupRooms(channels, projectOf, known), projectOf };
}

/** 聊天室当成对话来显示：每个房间一行；点开在右边显示；右边的「⋯」管理（改名、移到项目、删除）。 */
export function RoomRow({ room, inProject }: { room: string; inProject: boolean }) {
  const { online, connected } = useChatChannels();
  const purpose = useRoomPurposes()[room];
  const [editingPurpose, setEditingPurpose] = useState(false);
  const onChat = useSyncExternalStore(subscribeHash, inChatRoute);
  const current = useCurrentRoom();
  const active = onChat && current === room;
  const [renaming, setRenaming] = useState(false);
  const [moving, setMoving] = useState(false);

  const remove = async () => {
    const ok = await confirmDialog({
      title: `删除聊天室「${roomLabel(room)}」？`,
      description: "这个聊天室里的聊天记录会一起删除。拉进来的 agent 自己会话里的内容不受影响。",
      action: "删除",
      destructive: true,
    });
    if (!ok) return;
    if (!deleteChannel(room)) return toast.error("聊天室还没连上，稍后再试");
    void api.chatRoomDeleted(room).then(refreshRoomProjects, fail);
    if (current === room) selectRoom(GENERAL);
  };

  return (
    <div role="listitem" className={cn("group/row relative flex items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent/60", active && "bg-accent hover:bg-accent")}>
      <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-secondary text-muted-foreground">
        <MessagesSquareIcon className="size-[18px]" />
      </div>
      <div className="min-w-0 flex-1">
        <button
          className="block w-full truncate text-left text-sm after:absolute after:inset-0"
          onClick={() => {
            selectRoom(room);
            openChatRoom();
          }}
        >
          {roomLabel(room)}
        </button>
        <div className="truncate text-xs text-muted-foreground" title={purpose}>
          {purpose ? purpose : !connected ? "连接中…" : online > 0 ? `聊天室 · ${online} 个 agent 在线` : "聊天室 · 没有 agent 在线"}
        </div>
      </div>
      {/* 删除按钮一直显示（大厅不能删，没有）；「⋯」里是改名、移到项目 */}
      {room !== GENERAL && (
        <button
          aria-label={`删除聊天室 ${roomLabel(room)}`}
          title="删除聊天室"
          onClick={() => void remove()}
          className="relative z-10 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/15 hover:text-destructive"
        >
          <Trash2Icon className="size-4" />
        </button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            aria-label={`管理聊天室 ${roomLabel(room)}`}
            title="更多：改名、移到项目"
            className="relative z-10 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent"
          >
            <MoreHorizontalIcon className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44">
          <DropdownMenuItem onSelect={() => setMoving(true)}>
            <FolderOpenIcon /> {inProject ? "换到别的项目…" : "移到项目…"}
          </DropdownMenuItem>
          {inProject && (
            <DropdownMenuItem onSelect={() => void api.setChatRoomProject(room, null).then(refreshRoomProjects, fail)}>移出项目（变成临时）</DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setEditingPurpose(true)}>
            <PencilIcon /> {purpose ? "改用途…" : "写用途…"}
          </DropdownMenuItem>
          {room !== GENERAL && (
            <>
              <DropdownMenuItem onSelect={() => setRenaming(true)}>
                <PencilIcon /> 改名
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => void remove()}>
                <Trash2Icon /> 删除聊天室
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <RoomNameDialog mode="rename" room={room} open={renaming} onOpenChange={setRenaming} />
      <RoomProjectDialog room={room} open={moving} onOpenChange={setMoving} />
      <RoomPurposeDialog room={room} open={editingPurpose} onOpenChange={setEditingPurpose} />
    </div>
  );
}

/** 聊天室的用途：一句话，写进所在项目的 PROJECT.md，方便后来的人和 agent 知道这个房间是干什么的。 */
export function RoomPurposeDialog(props: { room: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const current = useRoomPurposes()[props.room] ?? "";
  const [value, setValue] = useState(current);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (props.open) setValue(current);
  }, [props.open, current]);
  const save = async () => {
    setBusy(true);
    try {
      await api.setChatRoomPurpose(props.room, value.trim());
      await refreshRoomProjects();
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
          <DialogTitle>聊天室用途</DialogTitle>
          <DialogDescription>「{roomLabel(props.room)}」是干什么的？一句话。如果它属于某个项目，会写进项目文件夹的 PROJECT.md。</DialogDescription>
        </DialogHeader>
        <Textarea autoFocus rows={3} aria-label="聊天室用途" value={value} placeholder="比如：讨论小程序的开发，Claude 写代码、Codex 审查" onChange={(e) => setValue(e.target.value)} />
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

export function RoomList({ rooms, inProject }: { rooms: string[]; inProject: boolean }) {
  if (rooms.length === 0) return null;
  return (
    <div className="flex flex-col gap-0.5" role="list" aria-label="聊天室">
      {rooms.map((r) => (
        <RoomRow key={r} room={r} inProject={inProject} />
      ))}
    </div>
  );
}

/** 新建聊天室 / 给聊天室改名。 */
export function RoomNameDialog(props: { mode: "create" | "rename"; room?: string; projectId?: string | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { channels } = useChatChannels();
  const [value, setValue] = useState("");
  const [purpose, setPurpose] = useState("");
  const [pending, setPending] = useState<string | null>(null);

  useEffect(() => {
    if (props.open) {
      setValue(props.mode === "rename" ? (props.room ?? "") : "");
      setPurpose("");
      setPending(null);
    }
  }, [props.open, props.mode, props.room]);

  // 新建后等聊天室服务把新房间报上来，再切过去并归到项目
  useEffect(() => {
    if (!pending || !channels.includes(pending)) return;
    const name = pending;
    setPending(null);
    props.onOpenChange(false);
    // 先记用途、再归项目：项目的 PROJECT.md 在归项目那一步写，用途要先到位
    void api
      .setChatRoomPurpose(name, purpose.trim())
      .then(() => (props.projectId ? api.setChatRoomProject(name, props.projectId) : undefined))
      .then(refreshRoomProjects, fail);
    selectRoom(name);
    openChatRoom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [channels, pending]);

  const submit = () => {
    const name = normalizeRoomName(value);
    if (!name) return;
    if (!ROOM_NAME.test(name)) return toast.error("名字只能用中文、字母、数字、- 和 _，不能有空格，最多 20 个字");
    if (channels.includes(name) && name !== props.room) return toast.error(`已经有叫「${name}」的聊天室了`);
    if (props.mode === "create") {
      if (purpose.trim().length < 2) return toast.error("请写一句这个聊天室是干什么的");
      if (!createChannel(name)) return toast.error("聊天室还没连上，稍后再试");
      setPending(name);
      return;
    }
    if (!props.room || name === props.room) return props.onOpenChange(false);
    if (!renameChannel(props.room, name)) return toast.error("聊天室还没连上，稍后再试");
    void api.chatRoomRenamed(props.room, name).then(refreshRoomProjects, fail);
    selectRoom(name);
    props.onOpenChange(false);
  };

  return (
    <Dialog open={props.open} onOpenChange={(o) => !pending && props.onOpenChange(o)}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>{props.mode === "create" ? "新建聊天室" : "聊天室改名"}</DialogTitle>
          <DialogDescription>名字可以用中文、字母、数字、- 和 _，最多 20 个字，不能有空格。</DialogDescription>
        </DialogHeader>
        <Input
          autoFocus
          aria-label="聊天室名字"
          value={value}
          placeholder="比如：小程序、排障"
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) submit();
          }}
        />
        {props.mode === "create" && (
          <Textarea
            aria-label="聊天室用途"
            rows={2}
            value={purpose}
            placeholder="用途（必填，一句话）：这个聊天室是干什么的"
            onChange={(e) => setPurpose(e.target.value)}
          />
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => props.onOpenChange(false)} disabled={!!pending}>
            取消
          </Button>
          <Button onClick={submit} disabled={!!pending || !value.trim() || (props.mode === "create" && purpose.trim().length < 2)}>
            {pending ? "创建中…" : props.mode === "create" ? "创建" : "确定"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 把聊天室移到某个项目里（或移出来变成临时）。 */
export function RoomProjectDialog(props: { room: string; open: boolean; onOpenChange: (o: boolean) => void }) {
  const { overview } = useLive();
  const current = useRoomProjects()[props.room];
  const projects = (overview?.projects ?? []).filter((p) => !p.archived && p.id !== current);
  const move = async (id: string | null, label: string) => {
    try {
      await api.setChatRoomProject(props.room, id);
      await refreshRoomProjects();
      toast.success(id ? `已移到 ${label}` : "已移出项目");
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
          <DialogDescription>「{roomLabel(props.room)}」会归在选中的项目下，在项目里一起显示。</DialogDescription>
        </DialogHeader>
        {projects.length === 0 ? (
          <p className="py-4 text-center text-sm text-muted-foreground">没有可以选的项目了。</p>
        ) : (
          <div className="-mx-1 flex max-h-80 flex-col gap-0.5 overflow-y-auto px-1" role="listbox" aria-label="项目">
            {projects.map((p) => (
              <button key={p.id} role="option" aria-selected={false} onClick={() => void move(p.id, p.note || p.name)} className="flex items-center gap-3 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent">
                <FolderOpenIcon className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1 truncate text-sm">{p.note || p.name}</div>
              </button>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** 「聊天室」筛选下的整块：顶部新建，下面按项目分组，最后是临时的。 */
export function RoomsView({ projectNames }: { projectNames: Record<string, string> }) {
  const { byProject, temp } = useGroupedRooms();
  const [creating, setCreating] = useState(false);
  return (
    <div className="flex flex-col gap-3 px-1 pt-1">
      <div className="flex items-center justify-between px-2">
        <span className="text-xs text-muted-foreground">点开一个聊天室，右边显示；每行右边有删除，「⋯」里可以改名、移到项目</span>
        <Button size="sm" variant="outline" onClick={() => setCreating(true)} aria-label="新建聊天室">
          <PlusIcon /> 新建
        </Button>
      </div>
      {Object.entries(byProject).map(([pid, rooms]) => (
        <section key={pid} className="rounded-xl border border-border/60 bg-secondary/30 p-1.5" aria-label={projectNames[pid] ?? pid}>
          <div className="truncate px-2 py-1 text-sm font-semibold">{projectNames[pid] ?? pid}</div>
          <RoomList rooms={rooms} inProject />
        </section>
      ))}
      {temp.length > 0 && (
        <section className="rounded-xl border border-dashed border-border/70 p-1.5" aria-label="临时聊天室">
          <div className="px-2 py-1 text-sm font-semibold">
            临时<span className="ml-1.5 text-xs font-normal text-muted-foreground">没绑项目的</span>
          </div>
          <RoomList rooms={temp} inProject={false} />
        </section>
      )}
      <RoomNameDialog mode="create" open={creating} onOpenChange={setCreating} />
    </div>
  );
}
