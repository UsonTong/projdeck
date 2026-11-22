/**
 * herdr 对 agent 名字有要求：小写字母开头，只能有小写字母、数字、- 和 _，最长 32 个字符。
 * 项目 id 来自项目名，中文名的项目（比如「渗透」）直接拼进去会被 herdr 拒绝，导致在这个项目里开不了会话。
 * 所以先把项目 id 里不合法的字符去掉；去完没剩什么就用 p；再接上类型和一个短后缀（避免重名）。
 */
export function herdrAgentName(projectId: string, kind: string, now: number): string {
  const clean = (s: string) => s.toLowerCase().replace(/[^a-z0-9_-]/g, "");
  const suffix = now.toString(36).slice(-4);
  const k = clean(kind) || "agent";
  let base = clean(projectId).replace(/^[^a-z]+/, "");
  if (!base) base = "p";
  // 总长不超过 32：base-kind-suffix
  const room = 32 - (k.length + suffix.length + 2);
  return `${base.slice(0, Math.max(1, room))}-${k}-${suffix}`;
}
