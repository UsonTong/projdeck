import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChatRoomProjects } from "./chatRooms.ts";

const fresh = () => join(mkdtempSync(join(tmpdir(), "rooms-")), "r.json");

test("记下房间属于哪个项目，重启后还在；移出项目后变回临时", () => {
  const f = fresh();
  const a = new ChatRoomProjects(f);
  assert.deepEqual(a.all(), {});
  a.set("小程序", "p1");
  assert.deepEqual(new ChatRoomProjects(f).all(), { 小程序: "p1" }, "重新读文件还在");
  a.set("小程序", null);
  assert.deepEqual(new ChatRoomProjects(f).all(), {});
});

test("房间改名后归属跟着走；删除房间清掉记录；没记录的改名/删除不报错", () => {
  const f = fresh();
  const a = new ChatRoomProjects(f);
  a.set("a", "p1");
  a.rename("a", "b");
  assert.deepEqual(a.all(), { b: "p1" });
  a.rename("没有", "x");
  a.forget("没有");
  a.forget("b");
  assert.deepEqual(new ChatRoomProjects(f).all(), {});
  assert.doesNotThrow(() => readFileSync(f));
});
