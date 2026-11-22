/** 从 PROJECT.md 里取出某一节（从标题行到下一个同级或更高级标题之前）。找不到返回 null。 */
export function extractSection(md: string, heading: string): string | null {
  const lines = md.split("\n");
  const level = /^(#+)\s/.exec(heading)?.[1]?.length ?? 2;
  const start = lines.findIndex((l) => l.trim() === heading.trim());
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const m = /^(#+)\s/.exec(lines[i]!);
    if (m && m[1]!.length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n").trim();
}

/** 去掉托管块的标记注释，显示时用。 */
export const stripMarkers = (md: string): string => md.replace(/<!--\s*\/?projdeck:[\w-]+\s*-->\n?/g, "");

/** 任务记录里还没做完的有几条：「待办」里 `- [ ]` 开头的行，加上「进行中」里的条目。 */
export function countOpenTasks(md: string): number {
  const todo = extractSection(md, "### 待办") ?? "";
  const n = todo.split("\n").filter((l) => /^\s*[-*]\s+\[ \]/.test(l)).length;
  return n + parseTasks(md).doing.length;
}

// ---- 把 PROJECT.md 里的任务、服务器整理成可以画成卡片、进度条的结构 ----

export interface TaskItem {
  text: string;
  done: boolean;
  /** 进行中条目末尾「（谁在做，日期 开始）」里的谁和日期。 */
  who?: string;
  since?: string;
  /** 已完成条目开头的日期（2026-11-16 或 2026-11-20～21），没有就是 undefined。 */
  date?: string;
}

const DONE_ENTRY = /^(\d{4}-\d{2}-\d{2}(?:[～~-]\d{1,2}(?:-\d{1,2})?)?)\s*[：:]\s*(.*)$/;

/** 任务记录里的待办（`- [ ]`，勾了的算完成）和已完成条目。已完成里「说明：」这种备注行不算。 */
export function parseTasks(md: string): { todo: TaskItem[]; doing: TaskItem[]; done: TaskItem[] } {
  const todo: TaskItem[] = [];
  const doing: TaskItem[] = [];
  const done: TaskItem[] = [];
  const todoSection = extractSection(md, "### 待办") ?? "";
  for (const line of todoSection.split("\n")) {
    const m = /^\s*[-*]\s+\[( |x|X)\]\s+(.*\S)\s*$/.exec(line);
    if (!m) continue;
    const checked = m[1] !== " ";
    (checked ? done : todo).push({ text: m[2]!, done: checked });
  }
  const doingSection = extractSection(md, "### 进行中") ?? "";
  for (const line of doingSection.split("\n")) {
    const m = /^\s*[-*]\s+(?:\[[ ~xX]\]\s+)?(.*\S)\s*$/.exec(line);
    if (!m || /^说明[：:]/.test(m[1]!) || /^（暂无）/.test(m[1]!)) continue;
    const w = /^(.*?)（([^（）]*?)[，,]\s*(\d{4}-\d{2}-\d{2})\s*开始）$/.exec(m[1]!);
    doing.push(w ? { text: w[1]!, done: false, who: w[2]!, since: w[3]! } : { text: m[1]!, done: false });
  }
  const doneSection = extractSection(md, "### 已完成") ?? "";
  for (const line of doneSection.split("\n")) {
    const m = /^\s*[-*]\s+(.*\S)\s*$/.exec(line);
    if (!m || /^说明[：:]/.test(m[1]!) || /^（暂无）/.test(m[1]!)) continue;
    const d = DONE_ENTRY.exec(m[1]!);
    done.push({ text: d ? d[2]! : m[1]!, done: true, ...(d ? { date: d[1]! } : {}) });
  }
  return { todo, doing, done };
}

/** 完成进度：已完成 / 全部，百分比取整；没有任务时是 null。 */
export function taskProgress(t: { todo: TaskItem[]; doing?: TaskItem[]; done: TaskItem[] }): { done: number; total: number; percent: number } | null {
  const total = t.todo.length + (t.doing?.length ?? 0) + t.done.length;
  if (total === 0) return null;
  return { done: t.done.length, total, percent: Math.round((t.done.length / total) * 100) };
}

export type ServerIcon = "repo" | "dev" | "deploy" | "server" | "test" | "other";

export interface ServerItem {
  label: string;
  text: string;
  icon: ServerIcon;
}

/** 去掉行内的 ** 和 ` 标记，卡片里显示纯文字。 */
export const plain = (s: string): string => s.replace(/\*\*/g, "").replace(/`/g, "").trim();
const stripFormat = plain;

/** 「其他服务器（手写）」下面的每一条：标题（冒号前）、内容、配什么图标。 */
export function parseServerItems(md: string): ServerItem[] {
  const section = extractSection(md, "### 其他服务器（手写，projdeck 不会改）") ?? "";
  const items: ServerItem[] = [];
  for (const line of section.split("\n")) {
    const m = /^\s*[-*]\s+(.*\S)\s*$/.exec(line);
    if (!m) continue;
    const body = m[1]!;
    const cut = /[：:]/.exec(body);
    const label = stripFormat(cut ? body.slice(0, cut.index) : body.slice(0, 12));
    const text = stripFormat(cut ? body.slice(cut.index + 1) : body);
    const icon: ServerIcon = /仓库|git|代码/i.test(label) ? "repo" : /本机|开发|dev/i.test(label) ? "dev" : /部署|发布|上线/.test(label) ? "deploy" : /测试|演练/.test(label) ? "test" : /服务器|主机|ssh/i.test(label) ? "server" : "other";
    items.push({ label, text, icon });
  }
  return items;
}
