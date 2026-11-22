import assert from "node:assert/strict";
import { test } from "node:test";
import { groupRooms } from "./chatRoomProjects.ts";

test("按项目分组房间；没记录的、项目已不存在的算临时", () => {
  const g = groupRooms(["general", "小程序", "排障", "旧"], { 小程序: "p1", 排障: "p1", 旧: "已删项目" }, new Set(["p1", "p2"]));
  assert.deepEqual(g.byProject, { p1: ["小程序", "排障"] });
  assert.deepEqual(g.temp, ["general", "旧"]);
});
