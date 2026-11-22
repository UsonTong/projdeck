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

/** 任务记录里「待办」里还有几条没做的：数 `- [ ]` 开头的行。 */
export function countOpenTasks(md: string): number {
  const todo = extractSection(md, "### 待办") ?? "";
  return todo.split("\n").filter((l) => /^\s*[-*]\s+\[ \]/.test(l)).length;
}
