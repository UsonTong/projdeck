import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensureProjectDocs, getBlock, renderProjectDoc, setBlock, syncProjectDoc, withAgentRules } from "./projectDoc.ts";

const dir = () => mkdtempSync(join(tmpdir(), "pdoc-"));

test("新建 PROJECT.md：有简介、服务器、聊天室、任务记录四节，简介是填写的内容", () => {
  const d = renderProjectDoc({ name: "骑车网", description: "共享单车租赁小程序" });
  for (const h of ["# 骑车网", "## 项目简介", "## 服务器与连接", "## 聊天室", "## 任务记录", "### 待办", "### 已完成"]) assert.ok(d.includes(h), h);
  assert.equal(getBlock(d, "description"), "共享单车租赁小程序");
});

test("同步只改托管块，标记外你写的内容和 agent 写的任务记录原样保留", () => {
  const first = renderProjectDoc({ name: "P", description: "旧描述" });
  const edited = first.replace("（暂无）\n\n### 已完成", "- [ ] 修登录超时\n\n### 已完成").replace("## 聊天室", "## 聊天室\n\n我自己写的一句话");
  const synced = syncProjectDoc(edited, { name: "P", description: "新描述", servers: "- 服务器 A：ssh root@1.1.1.1", rooms: "- 小程序：讨论小程序" });
  assert.equal(getBlock(synced, "description"), "新描述");
  assert.equal(getBlock(synced, "servers"), "- 服务器 A：ssh root@1.1.1.1");
  assert.ok(synced.includes("- [ ] 修登录超时"), "任务记录被保留");
  assert.ok(synced.includes("我自己写的一句话"), "手写内容被保留");
});

test("没传 servers / rooms 就不动它们（人手改过的不会被占位符盖掉）", () => {
  const first = renderProjectDoc({ name: "P", description: "d", servers: "手写的服务器信息" });
  const synced = syncProjectDoc(first, { name: "P", description: "d2" });
  assert.equal(getBlock(synced, "servers"), "手写的服务器信息");
});

test("块缺失时补在对应标题后面；setBlock 可重复执行结果一样", () => {
  const bare = "# P\n\n## 项目简介\n\n## 服务器与连接\n";
  const once = setBlock(bare, "description", "x", "## 项目简介");
  assert.ok(once.indexOf("projdeck:description") > once.indexOf("## 项目简介"));
  assert.equal(setBlock(once, "description", "x", "## 项目简介"), once);
});

test("规矩块放进 CLAUDE.md 不影响原有内容，重复放不会重复", () => {
  const a = withAgentRules("# 我的规范\n\n用 pnpm。\n");
  assert.ok(a.includes("用 pnpm。") && a.includes("PROJECT.md"));
  assert.equal(withAgentRules(a), a);
  assert.equal((a.match(/projdeck:agent-rules/g) ?? []).length, 2); // 开始和结束标记各一次
});

test("ensureProjectDocs：新目录写三个文件；再跑一次不再写；不覆盖已有 CLAUDE.md 内容", () => {
  const d = dir();
  writeFileSync(join(d, "CLAUDE.md"), "# 原有\n\n别动我。\n");
  const w1 = ensureProjectDocs(d, { name: "P", description: "描述" });
  assert.deepEqual(w1.sort(), ["AGENTS.md", "CLAUDE.md", "PROJECT.md"]);
  assert.ok(readFileSync(join(d, "CLAUDE.md"), "utf8").includes("别动我。"));
  assert.deepEqual(ensureProjectDocs(d, { name: "P", description: "描述" }), []);
  ensureProjectDocs(d, { name: "P", description: "改了描述" });
  assert.equal(getBlock(readFileSync(join(d, "PROJECT.md"), "utf8"), "description"), "改了描述");
});

test("文档里不含任何密码字样的占位（只教怎么存）", () => {
  const d = renderProjectDoc({ name: "P", description: "d" });
  assert.ok(!/password\s*[:=]/i.test(d));
});
