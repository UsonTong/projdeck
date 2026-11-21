import assert from "node:assert/strict";
import { test } from "node:test";
import { isSlashCommand } from "./liveProbe.ts";

test("斜杠命令：/model、/git:sync 参数；不是路径", () => {
  assert.equal(isSlashCommand("/model"), true);
  assert.equal(isSlashCommand("  /compact 保留结论"), true);
  assert.equal(isSlashCommand("/myplug:hello world"), true);
  assert.equal(isSlashCommand("/home/xiaji/a.txt 帮我看看"), false);
  assert.equal(isSlashCommand("请运行 /model"), false);
  assert.equal(isSlashCommand("/"), false);
});
