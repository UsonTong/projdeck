/**
 * 会话分类：普通 agent 对话 / 远程对话。
 * 第一阶段还没有「这个对话连了哪台机器」的服务端记录，先用对话名字识别：
 * 远程协助连上后会把对话改名成「远程协助 · 机器名」（见手机端 / 网页端 RemoteAssist）。
 * 第二阶段换成服务端的真实记录后，只需要改这个函数。
 */
export type Category = "chat" | "remote";

export const isRemoteSession = (s: { title: string }): boolean => /^远程协助(\s|·|$)/.test(s.title.trim());

export const categoryOf = (s: { title: string }): Category => (isRemoteSession(s) ? "remote" : "chat");

export const CATEGORY_LABEL: Record<Category, string> = { chat: "对话", remote: "远程" };

/** 侧栏筛选：全部 / 对话 / 远程 / 聊天室（聊天室目前在单独页面，第三阶段并进来）。 */
export type Filter = "all" | Category | "room";

export const matchesFilter = (s: { title: string }, filter: Filter): boolean =>
  filter === "all" ? true : filter === "room" ? false : categoryOf(s) === filter;
