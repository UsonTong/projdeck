import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TranscriptEntry } from "@projdeck/shared";
import { summarizeInput } from "./jsonl.ts";

const projectsDir = join(homedir(), ".claude", "projects");

/** Claude Code 把 cwd 中所有非字母数字字符替换为 - 作为目录名。 */
export function claudeProjectDirName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, "-");
}

export function findClaudeTranscript(cwd: string, sessionId: string): string | null {
  const direct = join(projectsDir, claudeProjectDirName(cwd), `${sessionId}.jsonl`);
  if (existsSync(direct)) return direct;
  // cwd 编码规则可能变化，或 claude 是在别的目录启动的：退化为全量查找
  try {
    for (const dir of readdirSync(projectsDir)) {
      const file = join(projectsDir, dir, `${sessionId}.jsonl`);
      if (existsSync(file)) return file;
    }
  } catch {
    // ~/.claude/projects 不存在
  }
  return null;
}

interface ClaudeRecord {
  type?: string;
  uuid?: string;
  timestamp?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  message?: { role?: string; content?: string | ContentBlock[] };
}

type ContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source?: { type?: string; media_type?: string; data?: string } }
  | { type: "tool_use"; id: string; name: string; input: unknown }
  | { type: "tool_result"; tool_use_id?: string; content?: string | ContentBlock[]; is_error?: boolean }
  | { type: "thinking" };

type ToolEntry = Extract<TranscriptEntry, { kind: "tool" }>;

/** 解析时的共享状态：工具调用和它的结果可能出现在不同批次的记录里，所以调用要记下来。 */
export interface ClaudeParseContext {
  /** tool_use 的 id → 已发出的工具条目。会被原地更新。 */
  calls: Map<string, ToolEntry>;
  /** 把工具结果里的图片存起来并返回访问地址；返回 null 表示丢弃（太大等）。不提供则不处理图片。 */
  storeImage?: (id: string, mime: string, base64: string) => string | null;
  /** 最近一条斜杠命令（如 /cost），它的文字输出到来时用作条目名称。 */
  lastCommand?: string;
}

const RESULT_TEXT_MAX = 3000;
const MAX_REMEMBERED_CALLS = 1000;

function resultText(content: string | ContentBlock[] | undefined): string {
  const raw = typeof content === "string" ? content : (content ?? []).filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text").map((b) => b.text).join("\n");
  // Claude 在含图片的工具结果里会夹一行 [Image: source: 路径] 的内部备注，不是给人看的
  const t = raw.split("\n").filter((l) => !/^\s*\[Image: source: .*\]\s*$/.test(l)).join("\n").replace(/\s+$/, "");
  return t.length > RESULT_TEXT_MAX ? `${t.slice(0, RESULT_TEXT_MAX)}\n…（共 ${t.length} 字符，已截断）` : t;
}

/**
 * 系统自动塞进用户消息里的 <system-reminder>（目标检查、后台通知等）不是用户写的，不该显示成一大段气泡。
 * 整条消息都是提醒就没有条目；夹在真正的用户文字里的只去掉提醒部分。没有结束标签的，从开始标签删到末尾。
 */
export function stripSystemReminders(text: string): string {
  return text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, "").replace(/<system-reminder>[\s\S]*$/, "");
}

const IMAGE_SOURCE = /^\[Image: source: (.+)\]$/;
const COMMAND_RECORD = /^<command-name>\s*(\/?[^<\s]+)\s*<\/command-name>/;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;
const COMMAND_OUTPUT = /^<local-command-(stdout|stderr)>([\s\S]*?)<\/local-command-\1>$/;
const OUTPUT_MAX = 3000;

/** 把 Claude Code 的 jsonl 记录转成聊天气泡。 */
export function parseClaudeRecords(records: unknown[], ctx: ClaudeParseContext = { calls: new Map() }): TranscriptEntry[] {
  const entries: TranscriptEntry[] = [];
  let lastUser: Extract<TranscriptEntry, { kind: "user" }> | undefined;

  for (const raw of records) {
    const r = raw as ClaudeRecord;
    if (r.isSidechain || !r.message || !r.uuid) continue;
    const time = r.timestamp;
    const content = r.message.content;

    if (r.type === "user") {
      const blocks: ContentBlock[] = typeof content === "string" ? [{ type: "text", text: content }] : (content ?? []);
      // 工具结果：补到之前发出的那条工具条目上，用同一个 id 再发一次（见 ToolResult 的说明）
      blocks.forEach((b, bi) => {
        if (b.type !== "tool_result" || !b.tool_use_id) return;
        const call = ctx.calls.get(b.tool_use_id);
        if (!call) return;
        const images: string[] = [];
        if (Array.isArray(b.content) && ctx.storeImage) {
          b.content.forEach((c, ci) => {
            if (c.type === "image" && c.source?.type === "base64" && c.source.data) {
              const url = ctx.storeImage!(`${r.uuid}:r${bi}:${ci}`, c.source.media_type || "image/png", c.source.data);
              if (url) images.push(url);
            }
          });
        }
        const updated: ToolEntry = { ...call, result: { text: resultText(b.content), ...(b.is_error ? { isError: true } : {}), ...(images.length ? { images } : {}) } };
        ctx.calls.set(b.tool_use_id, updated);
        entries.push(updated);
      });
      const text = stripSystemReminders(
        blocks
          .filter((b): b is Extract<ContentBlock, { type: "text" }> => b.type === "text")
          .map((b) => b.text)
          .join("\n"),
      ).trim();
      if (!text) continue; // 纯 tool_result

      if (r.isMeta) {
        // 粘贴图片时，Claude Code 会追加一条 meta 消息记录原图路径
        const m = IMAGE_SOURCE.exec(text);
        if (m && lastUser) lastUser.images.push(m[1]!);
        continue;
      }
      // 斜杠命令：用户消息显示成「/命令 参数」，命令的文字输出显示成一条可展开的工具条目（不新增条目类型，旧版 App 照常显示）
      const cmd = COMMAND_RECORD.exec(text);
      if (cmd) {
        const args = (COMMAND_ARGS.exec(text)?.[1] ?? "").trim();
        const name = cmd[1]!.startsWith("/") ? cmd[1]! : `/${cmd[1]}`;
        ctx.lastCommand = name;
        lastUser = { kind: "user", id: r.uuid, text: args ? `${name} ${args}` : name, images: [], time };
        entries.push(lastUser);
        continue;
      }
      const out = COMMAND_OUTPUT.exec(text);
      if (out) {
        const body = out[2]!.trim();
        if (!body) continue;
        const shown = body.length > OUTPUT_MAX ? `${body.slice(0, OUTPUT_MAX)}\n…（共 ${body.length} 字符，已截断）` : body;
        entries.push({
          kind: "tool",
          id: r.uuid,
          name: ctx.lastCommand ?? "命令输出",
          summary: (body.split("\n").find((l) => l.trim()) ?? "").slice(0, 120),
          result: { text: shown, ...(out[1] === "stderr" ? { isError: true } : {}) },
          time,
        });
        continue;
      }
      lastUser = { kind: "user", id: r.uuid, text: text.replace(/\[Image #\d+\]\s*/g, ""), images: [], time };
      entries.push(lastUser);
    } else if (r.type === "assistant" && Array.isArray(content)) {
      content.forEach((b, i) => {
        const id = `${r.uuid}:${i}`;
        if (b.type === "text" && b.text.trim()) entries.push({ kind: "assistant", id, text: b.text, time });
        else if (b.type === "tool_use") {
          const e: ToolEntry = { kind: "tool", id, name: b.name, summary: summarizeInput(b.input), callId: b.id, time };
          entries.push(e);
          ctx.calls.set(b.id, e);
          if (ctx.calls.size > MAX_REMEMBERED_CALLS) ctx.calls.delete(ctx.calls.keys().next().value!);
        }
      });
    }
  }
  return entries;
}
