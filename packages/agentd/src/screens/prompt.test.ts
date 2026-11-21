import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { dialogText, looksLikeMenu, parseActivity, parsePrompt, planChoice, stripAnsi } from "./prompt.ts";

const fx = (name: string): string => readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), "utf8");

// —— 真实的 Claude Code 画面 ——

test("真实画面：单选题（水果）", () => {
  const p = parsePrompt(fx("question1"))!;
  assert.ok(p, "应识别为选择提示");
  assert.equal(p.title, "你喜欢什么水果?");
  assert.deepEqual(p.tabs, [{ label: "水果", done: false }, { label: "颜色", done: false }]);
  assert.equal(p.multi, false);
  assert.deepEqual(p.options.map((o) => o.label), ["苹果", "香蕉", "橙子", "Type something.", "Chat about this"]);
  assert.equal(p.options[0]!.description, "苹果");
  assert.equal(p.cursor, 0);
  assert.equal(p.options[3]!.kind, "other");
  assert.match(p.hint, /Enter to select/);
});

test("真实画面：多选题，已答的标签页打勾", () => {
  const p = parsePrompt(fx("question2"))!;
  assert.equal(p.title, "你喜欢哪些颜色?");
  assert.equal(p.multi, true);
  assert.deepEqual(p.tabs, [{ label: "水果", done: true }, { label: "颜色", done: false }]);
  assert.deepEqual(p.options.filter((o) => o.kind === "option").map((o) => [o.label, o.checked]), [["红", false], ["绿", false], ["蓝", false]]);
  assert.equal(p.options.at(-2)!.kind, "submit");
});

test("真实画面：勾选后状态和光标位置", () => {
  const p = parsePrompt(fx("q2_checked"))!;
  assert.deepEqual(p.options.filter((o) => o.kind === "option").map((o) => o.checked), [true, false, true]);
  assert.equal(p.cursor, 2); // 光标在「蓝」
  const s = parsePrompt(fx("q2_atsubmit"))!;
  assert.equal(s.options[s.cursor]!.kind, "submit");
});

test("真实画面：最后的确认页是个两项单选", () => {
  const p = parsePrompt(fx("review"))!;
  assert.ok(p);
  assert.deepEqual(p.options.map((o) => o.label), ["Submit answers", "Cancel"]);
  assert.equal(p.cursor, 0);
  assert.equal(p.title, "Ready to submit your answers?");
});

test("真实画面：工作中没有选择提示，但能读到状态行", () => {
  const w = fx("working");
  assert.equal(parsePrompt(w), null);
  const a = parseActivity(w)!;
  assert.equal(a.label, "Clauding…");
  assert.match(a.detail, /^\d+s · ↓ \d+ tokens/);
});

test("真实画面：只有一个问题时，「☐ 标题」是标签不是补充内容", () => {
  const p = parsePrompt(fx("question_single"))!;
  assert.equal(p.title, "今天想先处理哪件事？");
  assert.deepEqual(p.tabs, [{ label: "今日任务", done: false }]);
  assert.deepEqual(p.detail, []);
  assert.deepEqual(p.options.slice(0, 3).map((o) => o.label), ["整理文档", "修复 bug", "写测试"]);
  assert.match(p.hint, /↑\/↓ to navigate/);
});

test("真实画面：流式输出文字时的状态行（ ✶ / * 两种转圈字符，只有计时和 thinking）", () => {
  const a = parseActivity(fx("working_text"))!;
  assert.equal(a.label, "Bootstrapping…");
  assert.match(a.detail, /^\d+s · thinking$/);
  for (const glyph of ["✶", "*", "·", "✻", "✽"]) {
    const x = parseActivity(`${glyph} Pondering… (12s · ↓ 1.2k tokens)\n❯ \n`)!;
    assert.equal(x.label, "Pondering…", glyph);
    assert.equal(x.detail, "12s · ↓ 1.2k tokens", glyph);
  }
});

test("已完成的那行（Cooked for 16s · done）和普通文字不是状态行", () => {
  assert.equal(parseActivity("✻ Cooked for 16s · done 18:40\n❯ \n"), null);
  assert.equal(parseActivity("● 我们用 3 个步骤（先 5 分钟准备）来做\n❯ \n"), null);
});

// —— 防误判（最重要）——

test("助手回复里的编号列表（没有光标）不是选择提示", () => {
  const screen = [
    "● 方案有三种：",
    "  1. 重启服务",
    "  2. 清缓存",
    "  3. 回滚版本",
    "",
    "──────────────────────────────────────────",
    "❯ ",
    "──────────────────────────────────────────",
  ].join("\n");
  assert.equal(parsePrompt(screen), null);
});

test("输入框里的 ❯ 不会让上面的编号列表变成选择提示", () => {
  const screen = ["  1. 第一条", "  2. 第二条", "", "❯ 继续", "  ⏵⏵ bypass permissions on"].join("\n");
  assert.equal(parsePrompt(screen), null);
});

test("编号不从 1 开始的不算", () => {
  assert.equal(parsePrompt("  ❯ 3. 某项\n    4. 另一项"), null);
});

// —— 其他智能体常见写法 ——

test("Claude 权限确认：命令详情 + 三个选项", () => {
  const screen = [
    "● 我来删除临时文件。",
    "╭──────────────────────────────────────╮",
    "  Bash command",
    "",
    "    rm -rf /tmp/old-build",
    "    Remove old build output",
    "",
    " Do you want to proceed?",
    " ❯ 1. Yes",
    "   2. Yes, and don't ask again for rm commands in /home/xiaji",
    "   3. No, and tell Claude what to do differently (esc)",
  ].join("\n");
  const p = parsePrompt(screen)!;
  assert.equal(p.title, "Do you want to proceed?");
  assert.deepEqual(p.options.map((o) => o.label), ["Yes", "Yes, and don't ask again for rm commands in /home/xiaji", "No, and tell Claude what to do differently (esc)"]);
  assert.ok(p.detail.some((l) => l.includes("rm -rf /tmp/old-build")), p.detail.join("|"));
  assert.equal(p.multi, false);
});

test("Codex 审批：› 光标", () => {
  const screen = [
    "  Would you like to run the following command?",
    "",
    "  $ git push origin main",
    "",
    "› 1. Yes, proceed (y)",
    "  2. Yes, and don't ask again for this command (a)",
    "  3. No, and tell Codex what to do differently (esc)",
  ].join("\n");
  const p = parsePrompt(screen)!;
  assert.equal(p.title, "$ git push origin main");
  assert.equal(p.options.length, 3);
  assert.equal(p.cursor, 0);
});

test("带 ANSI 转义的原始画面也能解析", () => {
  const raw = "\x1b[1m提问\x1b[0m\n\x1b[36m❯ 1. 是\x1b[0m\n  2. 否\n";
  assert.equal(stripAnsi(raw).includes("\x1b"), false);
  const p = parsePrompt(raw)!;
  assert.deepEqual(p.options.map((o) => o.label), ["是", "否"]);
});

// —— 按键规划 ——

test("单选：光标在第 1 项，选第 3 项 = 下下回车", () => {
  const p = parsePrompt(fx("question1"))!;
  assert.deepEqual(planChoice(p, [2]), ["down", "down", "enter"]);
  assert.deepEqual(planChoice(p, [0]), ["enter"]);
});

test("单选：光标在下面，往上移", () => {
  const p = parsePrompt(fx("q2_checked"))!; // 光标在第 3 项(index 2)
  assert.deepEqual(planChoice({ ...p, multi: false }, [0]), ["up", "up", "enter"]);
});

test("多选：只切换需要变化的项，最后移到 Submit 回车", () => {
  const p = parsePrompt(fx("question2"))!; // 全未勾选，光标在 0，Submit 在 index 4(options: 红绿蓝 Type Submit Chat?)
  const keys = planChoice(p, [0, 2])!;
  // 红(0) 回车 → 蓝(2) 下下回车 → Submit 下…回车
  assert.deepEqual(keys.slice(0, 4), ["enter", "down", "down", "enter"]);
  assert.equal(keys.at(-1), "enter");
  const submitIdx = p.options.findIndex((o) => o.kind === "submit");
  assert.equal(keys.filter((k) => k === "down").length, submitIdx); // 总共从 0 下移到 Submit
});

test("多选：已勾选且仍想选的不再切换；想取消的会切换", () => {
  const p = parsePrompt(fx("q2_checked"))!; // 红✔ 蓝✔，光标在蓝
  const keys = planChoice(p, [0])!;         // 只留红 → 要把蓝取消
  assert.deepEqual(keys.slice(0, 1), ["enter"]); // 光标就在蓝上，回车取消蓝
  const none = planChoice(p, [0, 2])!;       // 保持不变，只提交
  assert.equal(none.filter((k) => k === "enter").length, 1);
});

test("不支持的：自己输入文字的选项、没有选任何项", () => {
  const p = parsePrompt(fx("question1"))!;
  assert.equal(planChoice(p, [3]), null);
  assert.equal(planChoice(p, []), null);
  assert.equal(planChoice(p, [99]), null);
});

test("真实画面：/model 弹出的模型菜单能解析成单选，光标在当前模型上", () => {
  const p = parsePrompt(fx("model_menu"))!;
  assert.ok(p, "应识别为选择提示");
  assert.equal(p.multi, false);
  assert.equal(p.options.length, 5);
  assert.equal(p.cursor, 3);
  assert.match(p.options[3]!.label, /claude-sonnet-5-5/);
  assert.ok(looksLikeMenu(fx("model_menu")));
  assert.deepEqual(planChoice(p, [0]), ["up", "up", "up", "enter"]);
});

test("looksLikeMenu：普通输入界面不是菜单；有「Esc to cancel」的才是", () => {
  assert.equal(looksLikeMenu(fx("working")), false);
  assert.equal(looksLikeMenu("● 你好\n\n❯ \n  ⏵⏵ bypass permissions on"), false);
  assert.equal(looksLikeMenu("Search sessions…\n  a\n  b\n\nType to search · Esc to cancel"), true);
});

test("真实画面：/cost 的信息面板——不是选项菜单，但能取出面板文字，对话页直接显示", () => {
  const screen = fx("cost_dialog");
  assert.equal(parsePrompt(screen), null);
  assert.ok(looksLikeMenu(screen));
  const t = dialogText(screen);
  assert.match(t, /^Session\n/);
  assert.match(t, /Total cost:/);
  assert.match(t, /Esc to cancel$/);
});
