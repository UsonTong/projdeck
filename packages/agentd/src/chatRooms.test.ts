import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChatRoomProjects, chatAgentCommand, chatAgentEnv } from "./chatRooms.ts";

const fresh = () => join(mkdtempSync(join(tmpdir(), "rooms-")), "r.json");

test("记下房间属于哪个项目和用途，重启后还在；移出项目后变回临时", () => {
  const f = fresh();
  const a = new ChatRoomProjects(f);
  assert.deepEqual(a.all(), { projects: {}, purposes: {} });
  a.set("小程序", "p1");
  a.setPurpose("小程序", "讨论小程序的开发");
  assert.deepEqual(new ChatRoomProjects(f).all(), { projects: { 小程序: "p1" }, purposes: { 小程序: "讨论小程序的开发" } });
  assert.deepEqual(a.roomsOf("p1"), [{ name: "小程序", purpose: "讨论小程序的开发" }]);
  a.set("小程序", null);
  assert.equal(new ChatRoomProjects(f).projectOf("小程序"), null);
  assert.deepEqual(a.roomsOf("p1"), []);
});

test("房间改名后归属和用途跟着走；删除房间清掉记录；没记录的改名/删除不报错", () => {
  const f = fresh();
  const a = new ChatRoomProjects(f);
  a.set("a", "p1");
  a.setPurpose("a", "用途");
  a.rename("a", "b");
  assert.deepEqual(a.all(), { projects: { b: "p1" }, purposes: { b: "用途" } });
  a.rename("没有", "x");
  a.forget("没有");
  a.forget("b");
  assert.deepEqual(new ChatRoomProjects(f).all(), { projects: {}, purposes: {} });
});

test("兼容旧版平铺格式 { 房间: 项目 }", () => {
  const f = fresh();
  writeFileSync(f, JSON.stringify({ 小程序: "p1", 排障: "p2" }));
  const a = new ChatRoomProjects(f);
  assert.deepEqual(a.all(), { projects: { 小程序: "p1", 排障: "p2" }, purposes: {} });
  a.setPurpose("排障", "排查问题");
  assert.ok(JSON.parse(readFileSync(f, "utf8")).projects, "写回时用新格式");
});

test("用途最长 200 字，清空等于删除", () => {
  const a = new ChatRoomProjects(fresh());
  a.setPurpose("x", "字".repeat(300));
  assert.equal(a.all().purposes.x!.length, 200);
  a.setPurpose("x", "  ");
  assert.deepEqual(a.all().purposes, {});
});

test("新建 AI 落在聊天室所属项目：设项目 id 和目录；没有项目就清掉，不继承外面的值", () => {
  assert.deepEqual(chatAgentEnv({ A: "1" }, { id: "yuancheng", path: "/p/yuancheng" }), { A: "1", PROJDECK_PROJECT: "yuancheng", AGENTCHATTR_CWD: "/p/yuancheng" });
  assert.deepEqual(chatAgentEnv({ A: "1", PROJDECK_PROJECT: "旧的", AGENTCHATTR_CWD: "/旧" }, null), { A: "1" });
});

test("聊天室 agent 的启动命令：有 systemd-run 就放进自己的 scope（agentd 重启不会杀掉它们），没有就直接启动", () => {
  assert.deepEqual(chatAgentCommand("/x/start_agent.sh", ["claude", "审查"], null), { command: "/x/start_agent.sh", args: ["claude", "审查"] });
  const c = chatAgentCommand("/x/start_agent.sh", ["claude", "审查"], "/usr/bin/systemd-run");
  assert.equal(c.command, "/usr/bin/systemd-run");
  assert.deepEqual(c.args.slice(0, 3), ["--user", "--scope", "--quiet"]);
  assert.deepEqual(c.args.slice(-3), ["/x/start_agent.sh", "claude", "审查"]);
});
