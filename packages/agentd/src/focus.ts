import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import type { SessionKind, TranscriptEntry } from "@projdeck/shared";
import { parseAgyRecords } from "./transcript/agy.ts";
import { parseClaudeRecords } from "./transcript/claude.ts";
import { parseCodexRecords } from "./transcript/codex.ts";
import { parsePiRecords } from "./transcript/pi.ts";

type Parse = (records: unknown[]) => TranscriptEntry[];

/** 能取到「正在改什么」的对话类型（对话记录是 jsonl 文件的几种）。其他（DeepSeek、Agy 桌面版）用对话标题。 */
const PARSERS: Partial<Record<SessionKind, Parse>> = {
  claude: (r) => parseClaudeRecords(r),
  codex: (r) => parseCodexRecords(r, 0),
  pi: parsePiRecords,
  agy: parseAgyRecords,
};
export const hasFocus = (kind: SessionKind): boolean => kind in PARSERS;

/**
 * 「现在正在改什么」：从对话记录里取用户最近交代的、有实质内容的一句话（不用模型，零成本）。
 * 只读文件末尾一小段；「继续」「好的」这类没有信息的话、斜杠命令、projdeck 自己发的提醒都跳过。
 */
const TAIL_BYTES = 512 * 1024;
const MAX_LEN = 60;
const GENERIC = /^(继续|好的?|可以|行|嗯+|ok|okay|是的?|对|做吧|开始|按你推荐|重启吧|发布吧|接着做|继续做|没问题|谢谢)[。.!！\s]*$/i;
const PROJDECK_PROMPTS = [/^刚才这一轮做了不少事/, /^请为这个项目补全 PROJECT\.md/, /^你现在在项目「/];

/** 一条用户消息能不能当「正在改什么」；能就返回整理好的一句话。 */
export function focusFromPrompt(raw: string): string | null {
  let text = raw.trim();
  if (!text || PROJDECK_PROMPTS.some((re) => re.test(text))) return null;
  // /goal 是长任务：目标就是正在做的事；取【】里的标题（没有就取目标的第一行）。其他斜杠命令没有信息
  const goal = /^(?:\/goal\s+)+([\s\S]*)$/.exec(text);
  if (goal) {
    const body = goal[1]!.trim();
    const title = /^【([^】]+)】/.exec(body)?.[1];
    text = title ?? body;
  } else if (text.startsWith("/")) return null;
  // projdeck「交给 agent」发的任务提示：标题在第一行冒号后面
  const task = /^请完成这个任务：(.+)/.exec(text);
  if (task) text = task[1]!;
  const line = text
    .split("\n")
    .map((l) => l.replace(/\[Image[^\]]*\]/g, "").replace(/\s+/g, " ").trim())
    .find((l) => l.length > 0);
  if (!line || GENERIC.test(line) || line.length < 4) return null;
  return line.length > MAX_LEN ? `${line.slice(0, MAX_LEN)}…` : line;
}

function focusFromChunk(buf: Buffer, partialStart: boolean, parse: Parse): string | null {
  const lines = buf.toString("utf8").split("\n");
  if (partialStart) lines.shift(); // 第一行可能是被截断的半行
  const records: unknown[] = [];
  for (const l of lines) {
    if (!l.trim()) continue;
    try {
      records.push(JSON.parse(l));
    } catch {
      /* 跳过写了一半的行 */
    }
  }
  const users = parse(records).filter((e) => e.kind === "user");
  for (let i = users.length - 1; i >= 0; i--) {
    const f = focusFromPrompt((users[i] as { text: string }).text);
    if (f) return f;
  }
  return null;
}

function readRange(fd: number, start: number, end: number): Buffer {
  const buf = Buffer.alloc(end - start);
  readSync(fd, buf, 0, buf.length, start);
  return buf;
}

/** 从 Claude 对话记录文件末尾往前找最近一条有实质内容的用户消息：先看 512KB，没有再扩大到 4MB、16MB（工作很久的对话末尾全是工具结果）。 */
export function latestFocus(file: string, kind: SessionKind = "claude"): string | null {
  const parse = PARSERS[kind];
  if (!parse) return null;
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return null;
  }
  try {
    const { size } = fstatSync(fd);
    for (const window of [512 * 1024, 4 * 1024 * 1024, 16 * 1024 * 1024]) {
      const start = Math.max(0, size - window);
      const f = focusFromChunk(readRange(fd, start, size), start > 0, parse);
      if (f) return f;
      if (start === 0) break;
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

/** 文件变长了：只看新增的部分（往前多留 256KB 对齐行边界）；新增部分里有新的用户消息就换，没有就保持原来的。 */
function newFocus(file: string, kind: SessionKind, from: number, previous: string | null): string | null {
  const parse = PARSERS[kind];
  if (!parse) return previous;
  let fd: number;
  try {
    fd = openSync(file, "r");
  } catch {
    return previous;
  }
  try {
    const { size } = fstatSync(fd);
    const start = Math.max(0, from - 256 * 1024);
    return focusFromChunk(readRange(fd, start, size), start > 0, parse) ?? previous;
  } finally {
    closeSync(fd);
  }
}

const cache = new Map<string, { size: number; focus: string | null }>();

/** 带缓存：对话记录没变就不重读；变长了只读新增部分（工作中的对话每几秒就长一点，不能每次都重读几十兆）。 */
export function cachedFocus(file: string, size: number, kind: SessionKind = "claude"): string | null {
  const hit = cache.get(file);
  let focus: string | null;
  if (!hit || size < hit.size) focus = latestFocus(file, kind);
  else if (size === hit.size) return hit.focus;
  else focus = newFocus(file, kind, hit.size, hit.focus);
  cache.set(file, { size, focus });
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  return focus;
}
