import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import type { SessionStatus, TranscriptEntry } from "@projdeck/shared";
import { summarizeInput, truncate } from "./jsonl.ts";

export type AgyAppDataDir = "antigravity-cli" | "antigravity";

export interface AgySummary {
  id: string;
  title: string;
  cwd: string;
  status: SessionStatus;
  activeAt: number | null;
}

const DEFAULT_GEMINI_DIR = join(homedir(), ".gemini");

export function agyRootDir(appDataDir: AgyAppDataDir = "antigravity-cli", geminiDir = DEFAULT_GEMINI_DIR): string {
  return join(geminiDir, appDataDir);
}

/** 查找某个 Antigravity / agy 会话的 transcript.jsonl 文件。 */
export function findAgyTranscript(
  conversationId: string,
  appDataDir: AgyAppDataDir = "antigravity-cli",
  geminiDir = DEFAULT_GEMINI_DIR,
): string | null {
  if (!conversationId || conversationId.includes("/") || conversationId.includes("..")) return null;
  const file = join(agyRootDir(appDataDir, geminiDir), "brain", conversationId, ".system_generated", "logs", "transcript.jsonl");
  return existsSync(file) ? file : null;
}

function parseWorkspaceUri(raw: string): string {
  if (!raw) return "";
  try {
    const parsed = JSON.parse(raw) as unknown;
    const list = Array.isArray(parsed) ? parsed : [];
    for (const item of list) {
      if (typeof item !== "string" || !item) continue;
      if (item.startsWith("file://")) return fileURLToPath(item);
      if (item.startsWith("/")) return item;
    }
  } catch {
    if (raw.startsWith("file://")) {
      try {
        return fileURLToPath(raw);
      } catch {
        return "";
      }
    }
  }
  return "";
}

function mapSummaryStatus(status: string, notFullyIdle: number | boolean): SessionStatus {
  if (status === "CASCADE_RUN_STATUS_RUNNING" || notFullyIdle === 1 || notFullyIdle === true) return "working";
  if (/WAITING|BLOCKED|PENDING/i.test(status)) return "blocked";
  if (status === "CASCADE_RUN_STATUS_IDLE" || status === "") return "idle";
  return "idle";
}

interface SummaryRow {
  conversation_id: string;
  title: string;
  workspace_uris: string;
  status: string;
  source: string;
  not_fully_idle: number;
  last_modified_time: string;
}

/** 从 conversation_summaries.db 读取会话摘要列表（桌面版自动排除纯 CLI 镜像记录）。 */
export function listAgySessions(appDataDir: AgyAppDataDir = "antigravity", geminiDir = DEFAULT_GEMINI_DIR): AgySummary[] {
  const dbPath = join(agyRootDir(appDataDir, geminiDir), "conversation_summaries.db");
  if (!existsSync(dbPath)) return [];
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const rows = db
      .prepare(
        "SELECT conversation_id, title, workspace_uris, status, source, not_fully_idle, last_modified_time FROM conversation_summaries ORDER BY last_modified_time DESC",
      )
      .all() as unknown as SummaryRow[];
    const items: AgySummary[] = [];
    for (const row of rows) {
      if (!row.conversation_id) continue;
      if (appDataDir === "antigravity" && row.source === "CORTEX_TRAJECTORY_SOURCE_CLI") continue;
      const ms = Date.parse(row.last_modified_time);
      items.push({
        id: row.conversation_id,
        title: row.title || "",
        cwd: parseWorkspaceUri(row.workspace_uris),
        status: mapSummaryStatus(row.status, row.not_fully_idle),
        activeAt: Number.isFinite(ms) ? ms : null,
      });
    }
    return items;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}

function unquoteJsonString(s: string): string {
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    try {
      const parsed = JSON.parse(s) as unknown;
      if (typeof parsed === "string") return parsed;
    } catch {
      // fall through
    }
  }
  return s;
}

function summarizeAgyTool(args: unknown): string {
  if (!args || typeof args !== "object") return summarizeInput(args);
  const o = args as Record<string, unknown>;
  for (const key of ["toolSummary", "Description", "CommandLine", "Path", "AbsolutePath", "TargetFile", "Query", "Prompt", "Url", "SearchPath"]) {
    const v = o[key];
    if (typeof v === "string" && v) return truncate(unquoteJsonString(v), 160);
  }
  return summarizeInput(args);
}

const USER_REQUEST_RE = /<USER_REQUEST>\r?\n?([\s\S]*?)\r?\n?<\/USER_REQUEST>/;

function extractUserText(raw: string): string {
  const m = USER_REQUEST_RE.exec(raw);
  if (m) return m[1]!.trim();
  return raw.replace(/<ADDITIONAL_METADATA>[\s\S]*$/m, "").trim();
}

interface AgyMedia {
  mime_type?: string;
  uri?: string;
}

interface AgyToolCall {
  name?: string;
  args?: unknown;
}

interface AgyRecord {
  step_index?: number;
  type?: string;
  created_at?: string;
  content?: string;
  error?: string;
  media?: AgyMedia[];
  tool_calls?: AgyToolCall[];
}

/** 把 Antigravity / agy 的 transcript.jsonl 记录转成聊天气泡。 */
export function parseAgyRecords(records: unknown[]): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  for (let idx = 0; idx < records.length; idx++) {
    const r = records[idx] as AgyRecord;
    const step = r.step_index ?? idx;
    const time = r.created_at;
    // 桌面版与 ACP 并存或重跑时 step_index 可能重复，带上时间戳避免前端按 id 去重时丢消息
    const key = time ? `${step}:${time}` : `${step}:${idx}`;
    if (r.type === "USER_INPUT") {
      const text = extractUserText(typeof r.content === "string" ? r.content : "");
      const images = (r.media ?? [])
        .filter((m) => m.uri && (!m.mime_type || m.mime_type.startsWith("image/")))
        .map((m) => (m.uri!.startsWith("file://") ? fileURLToPath(m.uri!) : m.uri!));
      if (text || images.length) entries.push({ kind: "user", id: `step:${key}`, text, images, time });
    } else if (r.type === "PLANNER_RESPONSE") {
      if (typeof r.content === "string" && r.content.trim()) {
        entries.push({ kind: "assistant", id: `step:${key}`, text: r.content, time });
      }
      if (Array.isArray(r.tool_calls)) {
        r.tool_calls.forEach((tc, i) => {
          if (!tc?.name) return;
          entries.push({
            kind: "tool",
            id: `step:${key}:t${i}`,
            name: tc.name,
            summary: summarizeAgyTool(tc.args),
            time,
          });
        });
      }
    } else if (r.type === "ERROR_MESSAGE") {
      const errText = (typeof r.error === "string" && r.error.trim()) || (typeof r.content === "string" && r.content.trim()) || "";
      if (errText) entries.push({ kind: "assistant", id: `step:${key}:err`, text: errText, time });
    }
  }
  return entries;
}
