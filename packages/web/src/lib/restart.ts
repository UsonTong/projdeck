import type { Overview, Session, SessionKind } from "@projdeck/shared";
import { api } from "../api.ts";

/** 能「重启并接着聊」的会话：herdr 终端里、已识别出对话的 agent。 */
export const RESTARTABLE: SessionKind[] = ["claude", "codex", "pi", "agy"];

export const canRestart = (s: Session) => RESTARTABLE.includes(s.kind) && !!s.conversationId;

/** CC Switch 里的应用对应的会话类型。 */
const APP_KIND: Record<string, SessionKind> = { claude: "claude", codex: "codex" };

/** 换了某个应用的供应商后，还开着、还在用旧配置的会话。 */
export function sessionsOfApp(overview: Overview | null, app: string): Session[] {
  const kind = APP_KIND[app];
  if (!overview || !kind) return [];
  return [...overview.projects.flatMap((p) => p.sessions), ...overview.unassigned].filter((s) => s.kind === kind && canRestart(s));
}

/** 逐个重启；正在工作 / 等确认的跳过。返回 [成功数, 跳过数, 失败信息]。 */
export async function restartAll(sessions: Session[]): Promise<[number, number, string[]]> {
  let ok = 0;
  let skipped = 0;
  const errors: string[] = [];
  for (const s of sessions) {
    if (s.status === "working" || s.status === "blocked") {
      skipped++;
      continue;
    }
    try {
      await api.restartSession(s.paneId);
      ok++;
    } catch (err) {
      errors.push(`${s.title}：${(err as Error).message}`);
    }
  }
  return [ok, skipped, errors];
}
