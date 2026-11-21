import assert from "node:assert/strict";
import { test } from "node:test";
import { viewerSrc } from "./remoteScreen.ts";

test("密码放在 # 后面并做 URL 编码，不进查询串（不会发给服务器）", () => {
  const src = viewerSrc({ url: "https://h:8557/abc/index.html?peer=123", password: "a&b=c+/ 中" });
  assert.ok(src.startsWith("https://h:8557/abc/index.html?peer=123#pw="));
  assert.equal(new URL(src).search, "?peer=123");
  assert.equal(new URLSearchParams(new URL(src).hash.slice(1)).get("pw"), "a&b=c+/ 中");
});
