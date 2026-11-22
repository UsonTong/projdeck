import assert from "node:assert/strict";
import { test } from "node:test";
import { categoryOf, isRemoteSession, matchesFilter } from "./sessionCategory.ts";

test("「远程协助 · 机器名」是远程对话，其余是普通对话", () => {
  assert.equal(categoryOf({ title: "远程协助 · DESKTOP-0NE5S5U" }), "remote");
  assert.equal(categoryOf({ title: "远程协助连接客户机确认通道" }), "chat", "只是名字里带这几个字、不是我们改的格式，不算");
  assert.equal(categoryOf({ title: "远程协助" }), "remote");
  assert.equal(categoryOf({ title: "  远程协助 · X" }), "remote");
  assert.equal(categoryOf({ title: "修登录" }), "chat");
  assert.equal(isRemoteSession({ title: "Claude Code" }), false);
});

test("筛选：全部都显示；聊天室筛选下没有会话；对话/远程各自过滤", () => {
  const remote = { title: "远程协助 · A" }, chat = { title: "修登录" };
  assert.equal(matchesFilter(remote, "all"), true);
  assert.equal(matchesFilter(chat, "all"), true);
  assert.equal(matchesFilter(remote, "remote"), true);
  assert.equal(matchesFilter(chat, "remote"), false);
  assert.equal(matchesFilter(chat, "chat"), true);
  assert.equal(matchesFilter(remote, "room"), false);
});
