import assert from "node:assert/strict";
import { test } from "node:test";
import { countOpenTasks, extractSection, stripMarkers } from "./projectDoc.ts";

const md = [
  "# P", "", "## 项目简介", "<!-- projdeck:description -->", "做什么", "<!-- /projdeck:description -->", "",
  "## 任务记录", "", "### 待办", "- [ ] 修登录", "- [x] 已勾掉的", "- [ ] 做支付", "", "### 已完成", "- 2026-11-21 部署了", "", "## 其他", "无",
].join("\n");

test("取出一节：到下一个同级或更高级标题为止", () => {
  const t = extractSection(md, "## 任务记录")!;
  assert.ok(t.includes("### 待办") && t.includes("### 已完成") && !t.includes("## 其他"));
  assert.equal(extractSection(md, "### 已完成"), "### 已完成\n- 2026-11-21 部署了");
  assert.equal(extractSection(md, "## 不存在"), null);
});

test("统计待办里没做完的（- [ ]），已勾的不算", () => {
  assert.equal(countOpenTasks(md), 2);
  assert.equal(countOpenTasks("# 空"), 0);
});

test("去掉托管块标记，其他内容不变", () => {
  const s = stripMarkers(md);
  assert.ok(!s.includes("projdeck:") && s.includes("做什么"));
});
