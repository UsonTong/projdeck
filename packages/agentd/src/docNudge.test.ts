import assert from "node:assert/strict";
import { test } from "node:test";
import { DocNudger, MIN_NUDGE_WORK_MS, NUDGE_COOLDOWN_MS, type NudgeProject, type TurnInfo } from "./docNudge.ts";

function setup(project: Partial<NudgeProject> = {}) {
  const sent: string[] = [];
  let now = 10_000_000;
  const base: NudgeProject = { description: "共享单车小程序", docMtimeMs: 1_000_000, ...project };
  const nudger = new DocNudger({ project: () => base, prompt: async (_p, text) => void sent.push(text), now: () => now });
  const turn = (over: Partial<TurnInfo> = {}): TurnInfo => ({ paneId: "p1", kind: "claude", title: "修登录", projectId: "pj", startedAt: now - 5 * 60_000, workedMs: 5 * 60_000, ...over });
  return { nudger, sent, turn, advance: (ms: number) => (now += ms), setMtime: (m: number | null) => (base.docMtimeMs = m) };
}

test("做了一阵子、PROJECT.md 没动：提醒一次，内容是留痕的要求", async () => {
  const { nudger, sent, turn } = setup();
  assert.equal(await nudger.onTurnDone(turn()), true);
  assert.equal(sent.length, 1);
  assert.match(sent[0]!, /任务记录/);
  assert.match(sent[0]!, /无需记录/);
});

test("这一轮里 PROJECT.md 已经更新过：不提醒", async () => {
  const { nudger, sent, turn } = setup({ docMtimeMs: 10_000_000 - 60_000 });
  assert.equal(await nudger.onTurnDone(turn()), false);
  assert.equal(sent.length, 0);
});

test("太短的一轮（聊天）、不在项目里、没描述、没有 PROJECT.md、关了提醒、shell：都不提醒", async () => {
  const cases: [Partial<NudgeProject>, Partial<TurnInfo>][] = [
    [{}, { workedMs: MIN_NUDGE_WORK_MS - 1 }],
    [{}, { projectId: null }],
    [{ description: undefined }, {}],
    [{ docMtimeMs: null }, {}],
    [{ nudge: false }, {}],
    [{}, { kind: "shell" }],
    [{}, { title: "补全 PROJECT.md" }],
  ];
  for (const [p, t] of cases) {
    const { nudger, sent, turn } = setup(p);
    assert.equal(await nudger.onTurnDone(turn(t)), false, JSON.stringify([p, t]));
    assert.equal(sent.length, 0);
  }
});

test("不循环：提醒之后紧接着的那一轮（响应提醒）不再提醒；冷却期内也不再提醒；过了冷却再提醒", async () => {
  const { nudger, sent, turn, advance } = setup();
  assert.equal(await nudger.onTurnDone(turn()), true);
  advance(30_000);
  assert.equal(await nudger.onTurnDone(turn({ startedAt: Date.now(), workedMs: 120_000 })), false, "响应提醒的一轮");
  // 冷却期内的另一轮（用的是推进后的假时间，所以这里直接用相对值）
  advance(10 * 60_000);
  assert.equal(await nudger.onTurnDone(turn({ startedAt: 10_000_000 + 30_000 + 9 * 60_000 })), false, "冷却期内");
  advance(NUDGE_COOLDOWN_MS);
  assert.equal(await nudger.onTurnDone(turn({ startedAt: 10_000_000 + 30_000 + 25 * 60_000 })), true, "过了冷却");
  assert.equal(sent.length, 2);
});

test("发提醒失败不抛出，返回 false", async () => {
  const n = new DocNudger({ project: () => ({ description: "x", docMtimeMs: 1 }), prompt: async () => { throw new Error("herdr 不可用"); }, now: () => 9e9 });
  assert.equal(await n.onTurnDone({ paneId: "p", kind: "claude", title: "t", projectId: "pj", startedAt: 9e9 - 400_000, workedMs: 400_000 }), false);
});
