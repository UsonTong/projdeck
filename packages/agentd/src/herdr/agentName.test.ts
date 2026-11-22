import assert from "node:assert/strict";
import { test } from "node:test";
import { herdrAgentName } from "./agentName.ts";

const valid = /^[a-z][a-z0-9_-]{0,31}$/;

test("英文项目名照旧", () => {
  const n = herdrAgentName("qichewang", "claude", 123456789);
  assert.ok(n.startsWith("qichewang-claude-"));
  assert.match(n, valid);
});

test("中文项目名（herdr 会拒绝）：去掉不合法字符，没剩的用 p", () => {
  for (const id of ["渗透", "三阶段测试", "文档测试项目"]) assert.match(herdrAgentName(id, "claude", 99999), valid, id);
  assert.ok(herdrAgentName("渗透", "codex", 1).startsWith("p-codex-"));
});

test("中英混合取英文部分；数字或符号开头补掉；超长截断到 32", () => {
  assert.ok(herdrAgentName("my项目app", "pi", 5).startsWith("myapp-pi-"));
  assert.match(herdrAgentName("123-app", "agy", 5), valid);
  assert.ok(herdrAgentName("123-app", "agy", 5).startsWith("app-agy-"));
  const long = herdrAgentName("a".repeat(80), "claude", 1234567);
  assert.ok(long.length <= 32 && valid.test(long), long);
});

test("会话 id 没有项目时（session）也合法", () => {
  assert.match(herdrAgentName("session", "claude", 42), valid);
});
