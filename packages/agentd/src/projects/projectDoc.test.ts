import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ensureProjectDocs, getBlock, renderProjectDoc, renderRoomsBlock, renderServersBlock, setBlock, syncProjectDoc, withAgentRules } from "./projectDoc.ts";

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

test("服务器块：列出绑定的机器和怎么连；没有机器时是占位说明；不含密码", () => {
  const b = renderServersBlock([{ name: "DESKTOP-0NE5S5U", os: "windows/amd64", rustdeskId: "66214413" }, { name: "客户B" }]);
  assert.ok(b.includes("**DESKTOP-0NE5S5U**（windows/amd64，RustDesk 编号 66214413）"));
  assert.ok(b.includes("**客户B**"));
  assert.ok(b.includes("remote-ops") && !/密码\s*[:：=]/.test(b));
  assert.ok(renderServersBlock([]).includes("还没有绑定"));
});

test("聊天室块：每个房间一行写用途；大厅叫大厅；没写用途有提示", () => {
  const b = renderRoomsBlock([{ name: "general", purpose: "日常讨论" }, { name: "小程序", purpose: "讨论小程序开发" }, { name: "排障" }]);
  assert.ok(b.includes("- **大厅**：日常讨论"));
  assert.ok(b.includes("- **#小程序**：讨论小程序开发"));
  assert.ok(b.includes("- **#排障**：（还没写用途）"));
});

test("同步机器和聊天室后，手写的「其他服务器」和任务记录不动", () => {
  const first = renderProjectDoc({ name: "P", description: "d" });
  const edited = first.replace("例：生产服务器", "我的服务器 A");
  const synced = syncProjectDoc(edited, { name: "P", description: "d", servers: renderServersBlock([{ name: "M1" }]), rooms: renderRoomsBlock([{ name: "a", purpose: "x" }]) });
  assert.ok(synced.includes("**M1**") && synced.includes("**#a**：x"));
  assert.ok(synced.includes("我的服务器 A"), "手写区保留");
  assert.ok(synced.includes("### 其他服务器（手写，projdeck 不会改）"));
});

import { BACKFILL_PROMPT, filledDescription } from "./projectDoc.ts";

test("补档案：占位符不算已有描述；Claude 写了简介就能取到", () => {
  assert.equal(filledDescription(renderProjectDoc({ name: "P", description: "（待补充）" })), null);
  assert.equal(filledDescription(renderProjectDoc({ name: "P", description: "x" })), null, "太短不算");
  assert.equal(filledDescription(renderProjectDoc({ name: "P", description: "共享单车租赁小程序，给骑车网用" })), "共享单车租赁小程序，给骑车网用");
  assert.equal(filledDescription("# 没有标记的文档"), null);
});

test("补档案的任务：要求读项目、只改 PROJECT.md、不写密码、不编造", () => {
  for (const must of ["git", "PROJECT.md", "不要改项目里的任何其他文件", "密码、密钥、令牌一律不要写", "不要编造", "projdeck:description"]) assert.ok(BACKFILL_PROMPT.includes(must), must);
});

import { NUDGE_PROMPT, addTask, completeTask, hasOpenTask, introPrompt, taskPrompt } from "./projectDoc.ts";

test("加待办：替掉「（暂无）」占位，再加的追加在后面；说明接在标题后", () => {
  const d0 = renderProjectDoc({ name: "P", description: "d" });
  const d1 = addTask(d0, "修登录超时", "接口 30 秒超时")!;
  assert.ok(d1.includes("- [ ] 修登录超时：接口 30 秒超时"));
  const todo = d1.slice(d1.indexOf("### 待办"), d1.indexOf("### 已完成"));
  assert.ok(!todo.includes("（暂无）"), "待办里的占位被替掉");
  assert.ok(d1.slice(d1.indexOf("### 已完成")).includes("（暂无）"), "已完成的占位不受影响");
  const d2 = addTask(d1, "做支付")!;
  assert.ok(d2.indexOf("修登录超时") < d2.indexOf("做支付"));
  assert.equal(addTask("# 没有任务记录的文档", "x"), null);
});

test("标成完成：从待办删掉，加到已完成（带日期和总结）；待办空了放回占位", () => {
  let d = renderProjectDoc({ name: "P", description: "d" });
  d = addTask(d, "修登录超时")!;
  d = addTask(d, "做支付")!;
  const done = completeTask(d, "修登录超时", "改了 auth.ts", "2026-11-22")!;
  assert.ok(!hasOpenTask(done, "修登录超时") && hasOpenTask(done, "做支付"));
  assert.ok(done.includes("- 2026-11-22：修登录超时（改了 auth.ts）"));
  const all = completeTask(done, "做支付", undefined, "2026-11-23")!;
  const todo = all.slice(all.indexOf("### 待办"), all.indexOf("### 已完成"));
  assert.ok(todo.includes("（暂无）"), "待办空了放回占位");
  assert.ok(all.includes("- 2026-11-23：做支付"));
  assert.equal(completeTask(all, "不存在的任务"), null);
});

test("手写的其他内容不会被任务操作动到", () => {
  const d = renderProjectDoc({ name: "P", description: "d" }).replace("## 聊天室", "## 聊天室\n\n手写一句");
  const out = addTask(d, "任务一")!;
  assert.ok(out.includes("手写一句") && out.includes("### 其他服务器（手写，projdeck 不会改）"));
});

test("提示词：任务、提醒、开场白都带着关键约定", () => {
  const t = taskPrompt("修登录超时", "30 秒");
  assert.ok(t.includes("修登录超时") && t.includes("30 秒") && t.includes("PROJECT.md") && t.includes("移到「已完成」"));
  assert.ok(NUDGE_PROMPT.includes("无需记录") && NUDGE_PROMPT.includes("任务记录"));
  const i = introPrompt("骑车网", "/home/x/Projects/qichewang");
  assert.ok(i.includes("/home/x/Projects/qichewang/PROJECT.md") && i.includes("已读") && i.includes("不要把密码"));
});

import { startTask } from "./projectDoc.ts";

test("进行中：开始 → 从待办挪到进行中；完成 → 从进行中挪到已完成，不带「谁、日期 开始」", () => {
  let d = renderProjectDoc({ name: "x", description: "测试项目" });
  d = addTask(d, "修登录超时")!;
  d = addTask(d, "做支付")!;
  const doing = startTask(d, "修登录超时", "Claude", "2026-11-22")!;
  assert.match(doing, /### 进行中\n\n- \[~\] 修登录超时（Claude，2026-11-22 开始）/);
  assert.doesNotMatch(doing.split("### 进行中")[0]!, /修登录超时/, "待办里不再有它");
  assert.equal(startTask(doing, "修登录超时", "Codex", "2026-11-23"), doing, "已经在进行中，不重复");
  assert.equal(hasOpenTask(doing, "修登录超时"), true);
  const done = completeTask(doing, "修登录超时", "改了 auth.ts", "2026-11-23")!;
  assert.match(done, /- 2026-11-23：修登录超时（改了 auth.ts）/);
  assert.doesNotMatch(done.split("### 待办")[1]!, /\[~\]/);
  assert.match(done.split("### 进行中")[1]!.split("### 已完成")[0]!, /（暂无）/, "进行中空了放回占位");
  assert.equal(hasOpenTask(done, "修登录超时"), false);
});

test("进行中：旧 PROJECT.md 没有这一节也能开始（补在已完成前面）；agent 手写的无 [~] 条目也能完成", () => {
  const old = "# x\n\n## 任务记录\n\n### 待办\n\n- [ ] 做支付\n\n### 已完成\n\n（暂无）\n";
  const d = startTask(old, "做支付", "DeepSeek", "2026-11-22")!;
  assert.match(d, /### 待办\n\n（暂无）\n\n### 进行中\n\n- \[~\] 做支付（DeepSeek，2026-11-22 开始）\n\n### 已完成/);
  const hand = "## 任务记录\n\n### 待办\n\n（暂无）\n\n### 进行中\n\n- 手写的一条\n\n### 已完成\n\n（暂无）\n";
  assert.match(completeTask(hand, "手写的一条", undefined, "2026-11-22")!, /- 2026-11-22：手写的一条/);
  assert.equal(startTask("# 没有任务记录", "x", "Claude"), null);
});
