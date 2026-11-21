import assert from "node:assert/strict";
import { test } from "node:test";
import { parseClaudeRecords, stripSystemReminders, type ClaudeParseContext } from "./claude.ts";

const assistant = (uuid: string, blocks: unknown[]) => ({ type: "assistant", uuid, timestamp: "2026-11-21T10:00:00Z", message: { role: "assistant", content: blocks } });
const user = (uuid: string, blocks: unknown[]) => ({ type: "user", uuid, timestamp: "2026-11-21T10:00:05Z", message: { role: "user", content: blocks } });
const call = (id: string, name = "Bash", input: unknown = { command: "ls" }) => ({ type: "tool_use", id, name, input });
const result = (id: string, content: unknown, extra: object = {}) => ({ type: "tool_result", tool_use_id: id, content, ...extra });

test("工具结果用同一个 id 再发一次带 result 的条目", () => {
  const ctx: ClaudeParseContext = { calls: new Map() };
  const first = parseClaudeRecords([assistant("a1", [call("toolu_1")])], ctx);
  assert.equal(first.length, 1);
  assert.equal(first[0]!.kind === "tool" && first[0]!.result, undefined);
  const second = parseClaudeRecords([user("u1", [result("toolu_1", "file1\nfile2")])], ctx);
  assert.equal(second.length, 1);
  const e = second[0]!;
  assert.equal(e.kind, "tool");
  assert.equal(e.id, first[0]!.id, "id 必须相同，客户端才会按 id 替换");
  assert.equal(e.kind === "tool" && e.result?.text, "file1\nfile2");
  assert.equal(e.kind === "tool" && e.name, "Bash");
});

test("结果和调用在同一批记录里也行", () => {
  const out = parseClaudeRecords([assistant("a1", [call("t1")]), user("u1", [result("t1", [{ type: "text", text: "ok" }])])]);
  assert.equal(out.length, 2);
  assert.equal(out[1]!.kind === "tool" && out[1]!.result?.text, "ok");
});

test("报错的结果带 isError", () => {
  const out = parseClaudeRecords([assistant("a1", [call("t1")]), user("u1", [result("t1", "boom", { is_error: true })])]);
  assert.equal(out[1]!.kind === "tool" && out[1]!.result?.isError, true);
});

test("不认识的 tool_use_id（调用不在记忆里）被忽略，不产生空条目", () => {
  assert.deepEqual(parseClaudeRecords([user("u1", [result("nope", "x")])]), []);
});

test("过长的输出被截断并注明", () => {
  const big = "x".repeat(10_000);
  const out = parseClaudeRecords([assistant("a1", [call("t1")]), user("u1", [result("t1", big)])]);
  const r = out[1]!.kind === "tool" ? out[1]!.result!.text : "";
  assert.ok(r.length < 3200);
  assert.match(r, /共 10000 字符，已截断/);
});

test("工具结果里的图片交给 storeImage，条目里只有地址（不内嵌 base64）", () => {
  const stored: string[] = [];
  const ctx: ClaudeParseContext = { calls: new Map(), storeImage: (id, mime, b64) => { stored.push(`${id}|${mime}|${b64.length}`); return `/media/${id}`; } };
  const img = { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } };
  const out = parseClaudeRecords([assistant("a1", [call("t1", "mcp__remote-screen__remote_screenshot", {})]), user("u1", [result("t1", [{ type: "text", text: "截图 1280x720" }, img])])], ctx);
  const e = out[1]!;
  assert.deepEqual(e.kind === "tool" && e.result?.images, ["/media/u1:r0:1"]);
  assert.equal(e.kind === "tool" && e.result?.text, "截图 1280x720");
  assert.deepEqual(stored, ["u1:r0:1|image/jpeg|4"]);
  assert.ok(!JSON.stringify(e).includes("QUJD"), "条目里不能带 base64 原文");
});

test("storeImage 返回 null（太大等）时丢弃图片，文字结果仍保留", () => {
  const ctx: ClaudeParseContext = { calls: new Map(), storeImage: () => null };
  const out = parseClaudeRecords([assistant("a1", [call("t1")]), user("u1", [result("t1", [{ type: "text", text: "t" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AA" } }])])], ctx);
  const e = out[1]!;
  assert.equal(e.kind === "tool" && e.result?.images, undefined);
  assert.equal(e.kind === "tool" && e.result?.text, "t");
});

test("纯 tool_result 的用户记录不会再产生用户气泡", () => {
  const out = parseClaudeRecords([assistant("a1", [call("t1")]), user("u1", [result("t1", "ok")])]);
  assert.equal(out.filter((e) => e.kind === "user").length, 0);
});

test("原有行为不变：普通用户消息和助手文字", () => {
  const out = parseClaudeRecords([user("u0", [{ type: "text", text: "你好" }]), assistant("a0", [{ type: "text", text: "在" }])]);
  assert.deepEqual(out.map((e) => e.kind), ["user", "assistant"]);
});

test("过滤 Claude 夹在结果里的 [Image: source: …] 内部备注", () => {
  const out = parseClaudeRecords([assistant("a1", [call("t1")]), user("u1", [result("t1", "截图 1280x720\n[Image: source: /home/xiaji/.claude/x.png]")])]);
  assert.equal(out[1]!.kind === "tool" && out[1]!.result?.text, "截图 1280x720");
});

test("斜杠命令：用户消息变成「/命令 参数」，文字输出变成可展开的工具条目", () => {
  const ctx: ClaudeParseContext = { calls: new Map() };
  const out = parseClaudeRecords(
    [
      user("u1", [{ type: "text", text: "<command-name>/model</command-name>\n <command-message>model</command-message>\n <command-args>opus</command-args>" }]),
      user("u2", [{ type: "text", text: "<local-command-stdout>Set model to `Opus 5.5`\n第二行</local-command-stdout>" }]),
    ],
    ctx,
  );
  assert.equal(out.length, 2);
  assert.deepEqual(out[0], { kind: "user", id: "u1", text: "/model opus", images: [], time: "2026-11-21T10:00:05Z" });
  const e = out[1]!;
  assert.equal(e.kind, "tool");
  assert.equal(e.kind === "tool" && e.name, "/model");
  assert.equal(e.kind === "tool" && e.summary, "Set model to `Opus 5.5`");
  assert.equal(e.kind === "tool" && e.result?.text, "Set model to `Opus 5.5`\n第二行");
});

test("空的命令输出不产生条目；stderr 标为错误；没有命令名时叫「命令输出」", () => {
  const out = parseClaudeRecords([
    user("u1", [{ type: "text", text: "<local-command-stdout></local-command-stdout>" }]),
    user("u2", [{ type: "text", text: "<local-command-stderr>出错了</local-command-stderr>" }]),
  ]);
  assert.equal(out.length, 1);
  const e = out[0]!;
  assert.equal(e.kind === "tool" && e.name, "命令输出");
  assert.equal(e.kind === "tool" && e.result?.isError, true);
});

test("系统提醒不显示成用户气泡；夹在用户文字里的只去掉提醒部分", () => {
  const only = parseClaudeRecords([user("u1", [{ type: "text", text: "<system-reminder>\n[SYSTEM NOTIFICATION] Goal check-in…\n</system-reminder>" }])]);
  assert.equal(only.length, 0);
  const mixed = parseClaudeRecords([user("u2", [{ type: "text", text: "帮我看看这个\n<system-reminder>附带的提醒</system-reminder>" }])]);
  assert.equal(mixed.length, 1);
  assert.equal(mixed[0]!.kind === "user" && mixed[0]!.text, "帮我看看这个");
  assert.equal(stripSystemReminders("a<system-reminder>x</system-reminder>b<system-reminder>y</system-reminder>c"), "abc");
  assert.equal(stripSystemReminders("前文<system-reminder>没有结束标签"), "前文");
});
