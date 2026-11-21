/**
 * 把新收到的一批对话条目合并进已有的：同 id 的替换（保持原来的位置），新的追加在后面。
 * 工具的输出和图片是在工具调用之后才到的，服务端用同一个 id 再发一次带 result 的条目（见 shared 的 ToolResult），
 * 所以必须「按 id 替换」而不是「按 id 忽略」。新客户端加入时服务端也可能重复发同一段，替换同样是安全的。
 * 没有任何变化时返回原数组（引用不变），避免无谓的重新渲染。
 */
export function mergeEntries<T extends { id: string }>(existing: T[], incoming: T[]): T[] {
  if (incoming.length === 0) return existing;
  const at = new Map<string, number>();
  existing.forEach((e, i) => at.set(e.id, i));
  let out: T[] | null = null;
  for (const e of incoming) {
    const i = at.get(e.id);
    if (i === undefined) {
      out ??= existing.slice();
      at.set(e.id, out.length);
      out.push(e);
    } else if (JSON.stringify((out ?? existing)[i]) !== JSON.stringify(e)) {
      out ??= existing.slice();
      out[i] = e;
    }
  }
  return out ?? existing;
}
