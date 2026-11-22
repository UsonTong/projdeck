import type { Overview, SessionKind } from "@projdeck/shared";

/** 能拉进聊天室的对话类型（和 agentd 的 assertChatAttachable 一致）。 */
export const ATTACHABLE_KINDS: SessionKind[] = ["claude", "codex", "pi", "agy", "harness"];

export interface Attachable {
  paneId: string;
  kind: SessionKind;
  title: string;
  /** 所在项目名；没绑项目的叫「临时」。 */
  project: string;
  /** 所在项目的 id；临时的是 null。 */
  projectId: string | null;
}

/** 可以拉进聊天室的已有对话，按名称或项目搜索。空的 DeepSeek 会话、隐藏的不列。给了 projectId 就只列这个项目里的。 */
export function attachableSessions(overview: Overview | null | undefined, query: string, projectId?: string): Attachable[] {
  if (!overview) return [];
  const q = query.trim().toLowerCase();
  const all: Attachable[] = [
    ...overview.projects.filter((p) => !projectId || p.id === projectId).flatMap((p) => p.sessions.map((s) => ({ s, project: p.note || p.name, projectId: p.id as string | null }))),
    ...(projectId ? [] : overview.unassigned.map((s) => ({ s, project: "临时", projectId: null as string | null }))),
  ]
    .filter(({ s }) => ATTACHABLE_KINDS.includes(s.kind) && !s.hidden && !(s.kind === "harness" && s.title.startsWith("空会话")))
    .map(({ s, project, projectId }) => ({ paneId: s.paneId, kind: s.kind, title: s.title, project, projectId }));
  return q ? all.filter((a) => a.title.toLowerCase().includes(q) || a.project.toLowerCase().includes(q)) : all;
}

/** 默认的聊天室名字：取对话标题的前 20 个字（agentd 也限制 20）。 */
export const defaultAgentName = (title: string): string => title.trim().replace(/\s+/g, " ").slice(0, 20);
