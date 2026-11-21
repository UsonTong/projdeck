import assert from "node:assert/strict";
import { test } from "node:test";
import { filterCommands, slashQuery } from "./slash.ts";

const list = [
  { name: "compact", description: "压缩对话", source: "内置" as const },
  { name: "context", description: "查看上下文用量", source: "内置" as const },
  { name: "model", description: "切换模型", source: "内置" as const },
  { name: "myplug:compare", description: "对比两个文件", source: "插件" as const },
];

test("slashQuery：只有在敲命令名时才有查询，敲了空格或参数就没有", () => {
  assert.equal(slashQuery("/"), "");
  assert.equal(slashQuery("/mo"), "mo");
  assert.equal(slashQuery("/myplug:co"), "myplug:co");
  assert.equal(slashQuery("/model "), null);
  assert.equal(slashQuery("/model opus"), null);
  assert.equal(slashQuery("hello /model"), null);
  assert.equal(slashQuery("/home/x"), null);
});

test("filterCommands：前缀匹配优先，其次名字包含，再次说明里包含", () => {
  assert.deepEqual(filterCommands(list, "").map((c) => c.name), ["compact", "context", "model", "myplug:compare"]);
  assert.deepEqual(filterCommands(list, "co").map((c) => c.name), ["compact", "context", "myplug:compare"]);
  assert.deepEqual(filterCommands(list, "mod").map((c) => c.name), ["model"]);
  assert.deepEqual(filterCommands(list, "切换").map((c) => c.name), ["model"]);
  assert.deepEqual(filterCommands(list, "zzz"), []);
});
