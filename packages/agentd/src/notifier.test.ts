import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import type { Overview, Session } from "@projdeck/shared";
import type { HerdrClient } from "./herdr/client.ts";
import { Notifier } from "./notifier.ts";
import type { PushPayload, PushService } from "./push.ts";
import type { ProjdeckService } from "./service.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function session(paneId: string, status: Session["status"]): Session {
  return { paneId, terminalId: `t-${paneId}`, workspaceId: "w", kind: "claude", status, title: paneId, cwd: "/", conversationId: null, hidden: false, order: 0, activeAt: null };
}

/** 依次返回给定的总览；sent 记录推送的内容。 */
function setup(frames: { unassigned: Session[]; mutedProject?: Session[]; harnessOnline?: boolean }[], options: { minWorkMs?: number } = {}) {
  let i = 0;
  const sent: PushPayload[] = [];
  const service = {
    refresh: async () => {
      const f = frames[Math.min(i++, frames.length - 1)]!;
      const overview = {
        herdr: { online: true },
        ...(f.harnessOnline === undefined ? {} : { harness: { configured: true, online: f.harnessOnline } }),
        projects: f.mutedProject ? [{ id: "p", name: "P", notify: false, sessions: f.mutedProject }] : [],
        unassigned: f.unassigned,
      } as unknown as Overview;
      return { overview };
    },
    lastReply: async () => "最后一句",
    isViewed: () => false,
  } as unknown as ProjdeckService;
  const push = { count: 1, send: async (p: PushPayload) => void sent.push(p) } as unknown as PushService;
  const herdr = new EventEmitter() as unknown as HerdrClient;
  const notifier = new Notifier(service, herdr, push, null, options);
  const tick = async () => {
    await (notifier as unknown as { check(): Promise<void> }).check();
    await sleep(5);
  };
  return { notifier, sent, tick };
}

test("工作中 → 已完成时通知，附上最后一句回复；第一次看到不通知", async () => {
  const { sent, tick } = setup([
    { unassigned: [session("a", "done")] }, // 刚启动：已经是完成，不通知
    { unassigned: [session("a", "working")] },
    { unassigned: [session("a", "done")] },
  ]);
  await tick();
  await tick();
  assert.equal(sent.length, 0);
  await tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.title, /完成了/);
  assert.match(sent[0]!.body, /最后一句/);
  assert.equal(sent[0]!.url, "/#/s/a");
});

test("需处理持续 3 秒才通知；很快被处理掉（如自动信任）就不通知", async () => {
  const { sent, tick } = setup([
    { unassigned: [session("a", "working"), session("b", "working")] },
    { unassigned: [session("a", "blocked"), session("b", "blocked")] },
    { unassigned: [session("a", "working"), session("b", "blocked")] }, // a 立刻恢复
  ]);
  await tick();
  await tick();
  await tick();
  assert.equal(sent.length, 0);
  await sleep(3_100);
  assert.deepEqual(
    sent.map((s) => s.tag),
    ["b"],
  );
  assert.match(sent[0]!.title, /需要你处理/);
});

test("关掉通知的项目不通知", async () => {
  const { sent, tick } = setup([{ unassigned: [], mutedProject: [session("m", "working")] }, { unassigned: [], mutedProject: [session("m", "done")] }]);
  await tick();
  await tick();
  assert.equal(sent.length, 0);
});

test("DeepSeek Harness 完成（working → idle / unknown）都通知，因为它没有 done 状态", async () => {
  const harness = (status: Session["status"]) => ({ ...session("dsh", status), kind: "harness" as const });
  const { sent, tick } = setup([
    { unassigned: [harness("working")] },
    { unassigned: [harness("idle")] },
  ]);
  await tick();
  assert.equal(sent.length, 0); // 第一次看到 working，不通知
  await tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.title, /DeepSeek 完成了/);
});

test("DeepSeek Harness 完成后 agent 实例被销毁（working → unknown）也通知", async () => {
  const harness = (status: Session["status"]) => ({ ...session("dsh2", status), kind: "harness" as const });
  const { sent, tick } = setup([
    { unassigned: [harness("working")] },
    { unassigned: [harness("unknown")] },
  ]);
  await tick();
  await tick();
  assert.equal(sent.length, 1);
  assert.match(sent[0]!.title, /DeepSeek 完成了/);
});

test("没有接收者（无订阅、无连接）也跟踪状态，不因 count=0 跳过", async () => {
  const frames = [{ unassigned: [session("a", "working")] }, { unassigned: [session("a", "done")] }];
  let i = 0;
  const sent: PushPayload[] = [];
  const service = {
    refresh: async () => ({ overview: { herdr: { online: true }, projects: [], unassigned: frames[Math.min(i++, frames.length - 1)]!.unassigned } }),
    lastReply: async () => "最后一句",
    isViewed: () => false,
  } as unknown as ProjdeckService;
  const push = { count: 0, send: async (p: PushPayload) => void sent.push(p) } as unknown as PushService;
  const notifier = new Notifier(service, new EventEmitter() as unknown as HerdrClient, push);
  const check = () => (notifier as unknown as { check(): Promise<void> }).check();
  await check(); // working，第一次看到
  await check(); // done：没有接收者，但状态要正常走到完成（发送自然落空，但不再把 before 重置成 undefined）
  // 此时再接一个接收者，下一次状态变化应能正常通知
  assert.equal(sent.length, 0);
});

test("正看着时完成（herdr 报 working → idle）也通知，但新开 agent 启动时的短暂工作不算", async () => {
  const long = setup([{ unassigned: [session("a", "working")] }, { unassigned: [session("a", "idle")] }], { minWorkMs: 50 });
  await long.tick();
  await sleep(60);
  await long.tick();
  assert.equal(long.sent.length, 1);
  assert.match(long.sent[0]!.title, /完成了/);
  assert.equal(long.sent[0]!.paneId, "a");
  assert.equal(long.sent[0]!.event, "done");

  const blip = setup([{ unassigned: [session("b", "working")] }, { unassigned: [session("b", "idle")] }], { minWorkMs: 10_000 });
  await blip.tick();
  await blip.tick();
  assert.equal(blip.sent.length, 0);
});

test("Harness 断线（所有会话变成 unknown）不算完成", async () => {
  const harness = (status: Session["status"]) => ({ ...session("dsh3", status), kind: "harness" as const });
  const { sent, tick } = setup([
    { unassigned: [harness("working")], harnessOnline: true },
    { unassigned: [harness("unknown")], harnessOnline: false },
  ]);
  await tick();
  await tick();
  assert.equal(sent.length, 0);
});

test("别处刷新出的总览（onRefresh）也会检查，同一份结果只处理一次", async () => {
  const sent: PushPayload[] = [];
  let listener: ((snap: unknown) => void) | undefined;
  const snap = (status: Session["status"], startedAt: number) => ({ startedAt, overview: { herdr: { online: true }, projects: [], unassigned: [session("a", status)] } });
  const service = {
    refresh: async () => snap("working", Date.now()),
    onRefresh: (fn: (snap: unknown) => void) => ((listener = fn), () => (listener = undefined)),
    lastReply: async () => "最后一句",
  } as unknown as ProjdeckService;
  const push = { count: 1, send: async (p: PushPayload) => void sent.push(p) } as unknown as PushService;
  const notifier = new Notifier(service, new EventEmitter() as unknown as HerdrClient, push);
  notifier.start();
  await sleep(5);
  const done = snap("done", Date.now() + 1);
  listener!(done);
  listener!(done);
  listener!(snap("working", Date.now() - 60_000)); // 晚到的旧结果：丢掉
  await sleep(5);
  notifier.stop();
  assert.equal(sent.length, 1);
});
