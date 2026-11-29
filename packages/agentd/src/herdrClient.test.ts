import assert from "node:assert/strict";
import { test } from "node:test";
import { sessionArgs } from "./herdrClient.ts";

test("默认会话不带参数，命名会话带 --session", () => {
  assert.deepEqual(sessionArgs("/home/yl/.config/herdr/herdr.sock"), []);
  assert.deepEqual(sessionArgs("/home/yl/.config/herdr/sessions/projdeck-test/herdr.sock"), ["--session", "projdeck-test"]);
});
