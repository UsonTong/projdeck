import assert from "node:assert/strict";
import { test } from "node:test";
import { attachableSessions, defaultAgentName } from "./chatAttach.ts";

const s = (paneId: string, kind: string, title: string, hidden = false) => ({ paneId, kind, title, hidden });
const overview = {
  projects: [{ id: "qcw", name: "qichewang", note: "骑车网", sessions: [s("a", "claude", "修登录"), s("b", "shell", "终端"), s("c", "claude", "隐藏的", true)] }],
  unassigned: [s("d", "harness", "空会话 1"), s("e", "codex", "查日志"), s("f", "harness", "整理文档")],
} as never;

test("只列能转发的 AI 对话：不要终端、隐藏的、空的 DeepSeek 会话；带上所在项目", () => {
  const list = attachableSessions(overview, "");
  assert.deepEqual(list.map((a) => a.paneId), ["a", "e", "f"]);
  assert.equal(list[0]!.project, "骑车网");
  assert.equal(list[1]!.project, "临时");
});

test("给了项目：只列这个项目里的对话，不含临时的", () => {
  assert.deepEqual(attachableSessions(overview, "", "qcw").map((a) => a.paneId), ["a"]);
  assert.deepEqual(attachableSessions(overview, "日志", "qcw"), []);
  assert.deepEqual(attachableSessions(overview, "", "没有这个项目"), []);
});

test("按名称或项目搜索", () => {
  assert.deepEqual(attachableSessions(overview, "日志").map((a) => a.paneId), ["e"]);
  assert.deepEqual(attachableSessions(overview, "骑车").map((a) => a.paneId), ["a"]);
  assert.deepEqual(attachableSessions(null, "x"), []);
});

test("默认名字取标题前 20 个字，空白压成一个空格", () => {
  assert.equal(defaultAgentName("  修登录   bug "), "修登录 bug");
  assert.equal(defaultAgentName("一二三四五六七八九十一二三四五六七八九十多余"), "一二三四五六七八九十一二三四五六七八九十");
});
