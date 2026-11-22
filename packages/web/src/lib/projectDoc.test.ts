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

import { parseServerItems, parseTasks, taskProgress } from "./projectDoc.ts";

const full = [
  "## 服务器与连接", "<!-- projdeck:servers -->", "（还没有绑定）", "<!-- /projdeck:servers -->", "",
  "### 其他服务器（手写，projdeck 不会改）", "",
  "- 生产服务器：（项目里没找到，待补充）。甲方尚未提供。",
  "- 代码仓库：`https://github.com/x/y`（主分支 dev）",
  "- 本机开发：`pnpm dev:api` 访问 `http://127.0.0.1:3000`",
  "- 部署方式：`deploy.sh --env-file x`", "- 测试环境演练：`rehearsal.sh`", "",
  "## 任务记录", "### 待办", "- [ ] 向甲方要服务器", "- [x] 已勾掉的", "- [ ] 做支付", "",
  "### 已完成", "- 2026-11-16：签订合同，建骨架", "- 2026-11-20～21：Role B Sprint 0–2", "- 说明：本节依据 git 提交整理", "- 没有日期的一条", "", "## 其他",
].join("\n");

test("任务解析：待办、勾掉的算完成、已完成带日期、「说明」行不算", () => {
  const t = parseTasks(full);
  assert.deepEqual(t.todo.map((x) => x.text), ["向甲方要服务器", "做支付"]);
  assert.deepEqual(t.done.map((x) => [x.date, x.text]), [[undefined, "已勾掉的"], ["2026-11-16", "签订合同，建骨架"], ["2026-11-20～21", "Role B Sprint 0–2"], [undefined, "没有日期的一条"]]);
});

test("进度：已完成 / 全部，没有任务时是 null", () => {
  assert.deepEqual(taskProgress(parseTasks(full)), { done: 4, total: 6, percent: 67 });
  assert.equal(taskProgress({ todo: [], done: [] }), null);
  assert.equal(taskProgress(parseTasks("# 空")), null);
});

test("服务器条目：标题、内容、图标", () => {
  const s = parseServerItems(full);
  assert.deepEqual(s.map((x) => [x.label, x.icon]), [["生产服务器", "server"], ["代码仓库", "repo"], ["本机开发", "dev"], ["部署方式", "deploy"], ["测试环境演练", "test"]]);
  assert.ok(s[1]!.text.startsWith("https://github.com/x/y"));
  assert.deepEqual(parseServerItems("# 没有这一节"), []);
});

import { plain } from "./projectDoc.ts";
test("卡片里显示纯文字：去掉 ** 和 ` 标记", () => {
  assert.equal(plain("改 `docs/qa/x.md` 里的 **重点**"), "改 docs/qa/x.md 里的 重点");
});

test("进行中：解析谁、哪天开始；手写条目也算；算进进度和未完成数", () => {
  const md = "## 任务记录\n\n### 待办\n\n- [ ] 做支付\n\n### 进行中\n\n- [~] 修登录超时（Claude，2026-11-22 开始）\n- 手写的一条\n\n### 已完成\n\n- 2026-11-20：签合同\n";
  const t = parseTasks(md);
  assert.deepEqual(t.doing.map((x) => [x.text, x.who, x.since]), [["修登录超时", "Claude", "2026-11-22"], ["手写的一条", undefined, undefined]]);
  assert.deepEqual(taskProgress(t), { done: 1, total: 4, percent: 25 });
  assert.equal(countOpenTasks(md), 3);
  assert.deepEqual(parseTasks("# 没有进行中").doing, []);
});
