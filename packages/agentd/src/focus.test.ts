import assert from "node:assert/strict";
import { mkdtempSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { appendFileSync } from "node:fs";
import { cachedFocus, focusFromPrompt, latestFocus } from "./focus.ts";

test("取一句话：第一行、去图片备注、超长截断；没信息的话不算", () => {
  assert.equal(focusFromPrompt("手机上绑定机器和聊天室都做不了\n全部让我去网页弄"), "手机上绑定机器和聊天室都做不了");
  assert.equal(focusFromPrompt("[Image #3] 这两个不需要了"), "这两个不需要了");
  assert.equal(focusFromPrompt("请完成这个任务：修登录超时\n\n开始前先读…"), "修登录超时");
  assert.match(focusFromPrompt("改".repeat(100))!, /…$/);
  for (const t of ["继续", "好的", "重启吧", "ok", "/model", "/goal", "刚才这一轮做了不少事，但 PROJECT.md", "嗯"]) assert.equal(focusFromPrompt(t), null, t);
});

test("/goal 长任务：目标就是正在做的事，取【】里的标题", () => {
  assert.equal(focusFromPrompt("/goal /goal 【Role B 第 7 批：系统配置可编辑】从最新 dev 拉分支，按…"), "Role B 第 7 批：系统配置可编辑");
  assert.equal(focusFromPrompt("/goal 把所有接口补上测试\n细节…"), "把所有接口补上测试");
});

test("对话记录：跳过末尾的「继续」，取更早的有内容的那条；工具结果、系统提醒不算", () => {
  const dir = mkdtempSync(join(tmpdir(), "focus-"));
  const file = join(dir, "s.jsonl");
  const rec = (uuid: string, type: string, content: unknown) => JSON.stringify({ uuid, type, timestamp: "2026-11-22T00:00:00Z", message: { role: type, content } });
  writeFileSync(
    file,
    [
      rec("1", "user", "把聊天室做成可以改名"),
      rec("2", "assistant", [{ type: "text", text: "好" }]),
      rec("3", "user", [{ type: "tool_result", tool_use_id: "x", content: "ok" }]),
      rec("4", "user", "<system-reminder>提醒</system-reminder>"),
      rec("5", "user", "继续"),
      "{坏行",
    ].join("\n"),
  );
  assert.equal(latestFocus(file), "把聊天室做成可以改名");
  assert.equal(latestFocus(join(dir, "不存在.jsonl")), null);
});

test("工作很久的对话：末尾全是工具结果也能往前找到；文件变长只看新增部分，有新的用户消息就换", () => {
  const dir = mkdtempSync(join(tmpdir(), "focus-"));
  const file = join(dir, "long.jsonl");
  const rec = (uuid: string, type: string, content: unknown) => JSON.stringify({ uuid, type, timestamp: "2026-11-22T00:00:00Z", message: { role: type, content } }) + "\n";
  writeFileSync(file, rec("u1", "user", "给支付接口加幂等"));
  const filler = "x".repeat(2000);
  for (let i = 0; i < 600; i++) appendFileSync(file, rec(`a${i}`, "assistant", [{ type: "text", text: filler }]));
  assert.equal(latestFocus(file), "给支付接口加幂等", "超过 512KB 也找得到");
  const { size } = statSync(file);
  assert.equal(cachedFocus(file, size), "给支付接口加幂等");
  appendFileSync(file, rec("a9", "assistant", [{ type: "text", text: "做完了" }]));
  assert.equal(cachedFocus(file, statSync(file).size), "给支付接口加幂等", "新增的只有助手回复，保持原来的");
  appendFileSync(file, rec("u2", "user", "再把退款也加上幂等"));
  assert.equal(cachedFocus(file, statSync(file).size), "再把退款也加上幂等");
});

test("Codex / Pi 的对话记录也能取到；注入的环境信息不算；不支持的类型返回 null", () => {
  const dir = mkdtempSync(join(tmpdir(), "focus-"));
  const codex = join(dir, "rollout.jsonl");
  const cr = (role: string, text: string, id: string) => JSON.stringify({ type: "response_item", timestamp: "t", payload: { type: "message", id, role, content: [{ type: "input_text", text }] } });
  writeFileSync(codex, [cr("user", "把登录页的验证码改成滑块", "c1"), cr("assistant", "好的", "c2"), cr("user", "<environment_context>cwd</environment_context>", "c3"), cr("user", "继续", "c4")].join("\n"));
  assert.equal(latestFocus(codex, "codex"), "把登录页的验证码改成滑块");
  const pi = join(dir, "pi.jsonl");
  writeFileSync(pi, JSON.stringify({ type: "message", id: "p1", timestamp: "t", message: { role: "user", content: "给订单列表加分页" } }));
  assert.equal(latestFocus(pi, "pi"), "给订单列表加分页");
  assert.equal(latestFocus(pi, "harness"), null);
});
