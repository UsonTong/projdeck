import type { SlashCommand } from "@projdeck/shared";

/** 输入框里正在敲的命令（只有开头的 `/xxx`，还没敲空格和参数）；不是在敲命令返回 null。 */
export function slashQuery(text: string): string | null {
  const m = /^\/([\w:.-]*)$/.exec(text);
  return m ? m[1]! : null;
}

/** 过滤：名字前缀匹配优先，其次名字包含，最后说明里包含。 */
export function filterCommands(list: SlashCommand[], query: string): SlashCommand[] {
  const q = query.toLowerCase();
  if (!q) return list;
  const rank = (c: SlashCommand) => {
    const n = c.name.toLowerCase();
    if (n.startsWith(q)) return 0;
    if (n.includes(q)) return 1;
    return c.description.toLowerCase().includes(q) ? 2 : 3;
  };
  return list
    .map((c) => [rank(c), c] as const)
    .filter(([r]) => r < 3)
    .sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name))
    .map(([, c]) => c);
}

