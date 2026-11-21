/*
 * 从终端画面里解析出「需要你选择」的提示和「正在做什么」的状态行，让对话视图不用切到终端也能处理。
 * 纯函数、不碰 IO；用真实的 Claude Code 画面做测试（见 fixtures/）。
 *
 * 判定「这是个选择提示」要求有光标（❯ › > ▶）正好落在某个编号选项上：助手回复里常有「1. xxx 2. xxx」的编号列表，
 * 没有光标，不能当成选择题，否则网页上会冒出假的按钮面板。
 */

import type { Activity, PromptOption, ScreenPrompt as SharedScreenPrompt } from "@projdeck/shared";

export type { Activity, PromptOption };
/** 解析器的结果还没有指纹，指纹由 withFingerprint 补上。 */
export type ScreenPrompt = Omit<SharedScreenPrompt, "fingerprint">;

/** 提示内容（问题 + 选项）的指纹。 */
export function fingerprintOf(p: ScreenPrompt): string {
  let h = 5381;
  const text = `${p.title}|${p.tabs.map((t) => t.label + t.done).join(",")}|${p.options.map((o) => o.label).join("\u0001")}`;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

const CURSOR = "❯›▶>";
// 例：  "❯ 1. 苹果"  "  2. [ ] 绿"  "› 1. Yes, proceed (y)"
const NUMBERED = new RegExp(`^(\\s*)([${CURSOR}])?\\s*(\\d{1,2})[.)]\\s+(.*?)\\s*$`);
const SEPARATOR = /^\s*[─━—-]{8,}\s*$/;
const SUBMIT_ROW = new RegExp(`^(\\s*)([${CURSOR}])?\\s*Submit\\s*$`);
const TABS = /^\s*←.*→\s*$/;
const HINT = /(Enter to select|Esc to cancel|esc to cancel|to navigate|Press enter|enter to confirm)/i;
const CHECKBOX = /^\[([ ✔✓xX])\]\s*(.*)$/;

const indentOf = (line: string): number => line.length - line.trimStart().length;

export function parsePrompt(screen: string): ScreenPrompt | null {
  const lines = stripAnsi(screen)
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""));
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  const region = lines.slice(-45);
  const base = lines.length - region.length;
  void base;

  // 1. 找最后一个编号行，再向上收集到编号 1
  let last = -1;
  for (let i = region.length - 1; i >= 0; i--) {
    if (NUMBERED.test(region[i]!)) {
      last = i;
      break;
    }
  }
  if (last < 0) return null;
  const numberedAt: number[] = [];
  let expect = Number(NUMBERED.exec(region[last]!)![3]);
  for (let i = last; i >= 0 && expect >= 1; i--) {
    const m = NUMBERED.exec(region[i]!);
    if (m && Number(m[3]) === expect) {
      numberedAt.unshift(i);
      expect--;
    } else if (m && Number(m[3]) !== expect) {
      // 编号对不上：不是同一个列表
      if (i < last && numberedAt.length === 0) return null;
    }
  }
  if (expect !== 0) return null; // 没找到 1
  const first = numberedAt[0]!;

  // 2. 逐个编号行建选项，夹在中间的缩进行是说明；Submit 行单独识别
  const options: PromptOption[] = [];
  let cursor = -1;
  let multi = false;
  for (let k = 0; k < numberedAt.length; k++) {
    const at = numberedAt[k]!;
    const m = NUMBERED.exec(region[at]!)!;
    let label = m[4]!;
    const cb = CHECKBOX.exec(label);
    let checked: boolean | undefined;
    if (cb) {
      multi = true;
      checked = cb[1] !== " ";
      label = cb[2]!;
    }
    const nextAt = k + 1 < numberedAt.length ? numberedAt[k + 1]! : Math.min(region.length, at + 6);
    const desc: string[] = [];
    let submitAt = -1;
    for (let j = at + 1; j < nextAt && j < region.length; j++) {
      const t = region[j]!;
      if (SEPARATOR.test(t) || HINT.test(t)) break;
      if (SUBMIT_ROW.test(t)) {
        submitAt = j;
        break;
      }
      if (t.trim() && indentOf(t) > indentOf(region[at]!)) desc.push(t.trim());
      else if (t.trim()) break;
    }
    const isOther = /^(Type something|Other|Chat about this)/i.test(label);
    options.push({
      index: options.length,
      number: Number(m[3]),
      label,
      ...(desc.length ? { description: desc.join(" ") } : {}),
      ...(checked !== undefined ? { checked } : {}),
      kind: isOther ? "other" : "option",
    });
    if (m[2]) cursor = options.length - 1;
    if (submitAt >= 0) {
      const sm = SUBMIT_ROW.exec(region[submitAt]!)!;
      options.push({ index: options.length, label: "Submit", kind: "submit" });
      if (sm[2]) cursor = options.length - 1;
    }
  }
  // 3. 必须有光标落在某个选项上，否则只是助手回复里的编号列表
  if (cursor < 0) return null;

  // 4. 提示语、补充内容、标签页
  let t = first - 1;
  while (t >= 0 && region[t]!.trim() === "") t--;
  let title = t >= 0 ? region[t]!.trim() : "";
  let tabs: ScreenPrompt["tabs"] = [];
  if (t >= 0 && TABS.test(region[t]!)) {
    // 提示语行就是标签页：没有单独的问题行
    tabs = parseTabs(region[t]!);
    title = "";
    t--;
  } else {
    // 标签页在问题行上方，中间可能隔着空行
    let u = t - 1;
    while (u >= 0 && region[u]!.trim() === "") u--;
    if (u >= 0 && TABS.test(region[u]!)) {
      tabs = parseTabs(region[u]!);
      t = u - 1;
    } else {
      t--;
    }
  }
  const detail: string[] = [];
  for (; t >= 0 && detail.length < 8; t--) {
    const row = region[t]!;
    if (SEPARATOR.test(row)) break;
    if (!row.trim()) {
      if (detail.length) break;
      continue;
    }
    detail.unshift(row.trim());
  }

  // 只有一个问题时，顶部是单个「☐ 标题」标签（没有 ← → 的标签栏）：当作标签，不算补充内容
  if (tabs.length === 0) {
    for (let k = detail.length - 1; k >= 0; k--) {
      const m = /^([☐☒☑✔✓])\s*(\S.*)$/.exec(detail[k]!);
      if (m) {
        tabs.unshift({ label: m[2]!.trim(), done: m[1] !== "☐" });
        detail.splice(k, 1);
      }
    }
  }

  let hint = "";
  for (let i = region.length - 1; i > last; i--) {
    if (HINT.test(region[i]!)) {
      hint = region[i]!.trim();
      break;
    }
  }
  return { title, detail, tabs, options, cursor, multi, hint };
}

function parseTabs(line: string): ScreenPrompt["tabs"] {
  const out: ScreenPrompt["tabs"] = [];
  for (const m of line.matchAll(/([☐☒☑✔✓])\s*([^☐☒☑✔✓→←]+?)(?=\s{2,}|\s*[☐☒☑✔✓→]|$)/g)) {
    const label = m[2]!.trim();
    if (!label || label === "Submit") continue;
    out.push({ label, done: m[1] !== "☐" });
  }
  return out;
}

/** 「正在做什么」的状态行：Claude 的 "· Clauding… (11s · ↓ 396 tokens)"、Codex 的 "• Working (12s • esc to interrupt)" 等。 */
/** 屏幕底部是不是开着一个交互菜单（底部有「Esc to cancel」「Enter to select」之类的操作提示）。 */
export function looksLikeMenu(screen: string): boolean {
  const tail = stripAnsi(screen).split("\n").map((l) => l.trim()).filter(Boolean).slice(-6);
  return tail.some((l) => /\b(esc|escape) to (cancel|close|exit|go back)\b/i.test(l) || /\benter to (select|confirm|set|apply)\b/i.test(l) || /↑\/↓ to (navigate|select)/i.test(l));
}

/** 终端底部那个面板（/cost、/status 之类的信息面板）的文字：最后一条横线之后的内容，去掉公共缩进。 */
export function dialogText(screen: string): string {
  const lines = stripAnsi(screen).split("\n").map((l) => l.replace(/\s+$/, ""));
  let start = 0;
  lines.forEach((l, i) => {
    if (/^[\s─━═▔▁_-]{10,}$/.test(l) && l.trim()) start = i + 1;
  });
  const body = lines.slice(start);
  while (body.length && !body[0]!.trim()) body.shift();
  while (body.length && !body.at(-1)!.trim()) body.pop();
  const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.length - l.trimStart().length), Infinity);
  const text = body.map((l) => (Number.isFinite(indent) ? l.slice(indent) : l)).join("\n");
  return text.length > 3000 ? `${text.slice(0, 3000)}\n…` : text;
}

export function parseActivity(screen: string): Activity | null {
  const lines = stripAnsi(screen)
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-14);
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^[^\w\s(（]\s*([A-Za-z][\w' -]{2,30}…?)\s*\(([^)]*\d+\s*[smh][^)]*)\)\s*$/.exec(lines[i]!);
    if (m) return { label: m[1]!.trim(), detail: m[2]!.trim() };
  }
  return null;
}

/**
 * 把「选这些项」换算成要发的按键。
 * 单选：移到目标行再回车。多选：只对需要变化的选项移动并回车切换，最后移到 Submit 行回车。
 * 返回 null 表示这种提示不支持远程选择（目前是要自己输入文字的「其他」选项）。
 */
export function planChoice(prompt: ScreenPrompt, picks: number[]): string[] | null {
  const byIndex = new Map(prompt.options.map((o) => [o.index, o]));
  const chosen = [...new Set(picks)].sort((a, b) => a - b);
  if (chosen.length === 0) return null;
  for (const i of chosen) {
    const o = byIndex.get(i);
    if (!o || o.kind === "other" || (o.kind === "submit" && !prompt.multi)) return null;
  }
  const keys: string[] = [];
  let at = prompt.cursor;
  const moveTo = (to: number): void => {
    const step = to > at ? "down" : "up";
    for (let n = Math.abs(to - at); n > 0; n--) keys.push(step);
    at = to;
  };
  if (!prompt.multi) {
    moveTo(chosen[0]!);
    keys.push("enter");
    return keys;
  }
  const want = new Set(chosen);
  for (const o of prompt.options) {
    if (o.kind !== "option") continue;
    if (Boolean(o.checked) !== want.has(o.index)) {
      moveTo(o.index);
      keys.push("enter");
    }
  }
  const submit = prompt.options.find((o) => o.kind === "submit");
  if (submit) {
    moveTo(submit.index);
    keys.push("enter");
  }
  return keys;
}
