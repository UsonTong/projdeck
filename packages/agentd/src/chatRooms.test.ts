import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChatRoomProjects } from "./chatRooms.ts";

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
