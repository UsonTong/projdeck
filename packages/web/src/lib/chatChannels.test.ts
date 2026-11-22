import assert from "node:assert/strict";
import { test } from "node:test";
import { applyEvent, roomLabel } from "./chatChannels.ts";

const base = { channels: ["general"], online: 0, connected: false };

test("settings 里的房间名单：大厅永远在最前面", () => {
  const s = applyEvent(base, { type: "settings", data: { channels: ["小程序", "排障"] } });
  assert.deepEqual(s.channels, ["general", "小程序", "排障"]);
  assert.deepEqual(applyEvent(base, { type: "settings", data: { channels: ["general", "a"] } }).channels, ["general", "a"]);
});

test("status 里 available 的 agent 数就是在线数", () => {
  const s = applyEvent(base, { type: "status", data: { claude: { available: true }, codex: { available: false }, paused: false } });
  assert.equal(s.online, 1);
});

test("无关事件不改变状态；房间显示名", () => {
  assert.equal(applyEvent(base, { type: "message", data: {} }), base);
  assert.equal(roomLabel("general"), "大厅");
  assert.equal(roomLabel("小程序"), "# 小程序");
});

import { ROOM_NAME, normalizeRoomName } from "./chatChannels.ts";
test("房间名规则：中文/字母/数字开头，可含 - _，最多 20 个字，不能有空格", () => {
  for (const ok of ["小程序", "a", "排障-2", "dev_1"]) assert.ok(ROOM_NAME.test(ok), ok);
  for (const bad of ["", " a", "a b", "-a", "一二三四五六七八九十一二三四五六七八九十多"]) assert.ok(!ROOM_NAME.test(bad), JSON.stringify(bad));
  assert.equal(normalizeRoomName("  Dev "), "dev");
});
