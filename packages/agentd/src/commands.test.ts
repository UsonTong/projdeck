import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { listSlashCommands } from "./commands.ts";

const put = (file: string, text: string) => {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, text);
};

test("Claude：内置命令 + 自定义命令 / 项目命令 / 技能 / 插件，子目录用冒号，同名项目优先", () => {
  const home = mkdtempSync(join(tmpdir(), "cmd-home-"));
  const cwd = mkdtempSync(join(tmpdir(), "cmd-proj-"));
  put(join(home, ".claude/commands/deploy.md"), "---\ndescription: 部署到生产\n---\n正文");
  put(join(home, ".claude/commands/git/sync.md"), "# 标题\n同步远程分支\n");
  put(join(cwd, ".claude/commands/deploy.md"), "---\ndescription: 项目里的部署\n---\n");
  put(join(home, ".claude/skills/pdf/SKILL.md"), "---\nname: pdf\ndescription: 处理 PDF\n---\n");
  put(join(home, ".claude/plugins/p1/commands/hello.md"), "---\ndescription: 插件命令\n---\n");
  put(join(home, ".claude/plugins/p1/skills/s1/SKILL.md"), "---\ndescription: 插件技能\n---\n");
  put(join(home, ".claude/plugins/installed_plugins.json"), JSON.stringify({ version: 2, plugins: { "myplug@market": [{ installPath: join(home, ".claude/plugins/p1") }] } }));

  const list = listSlashCommands("claude", cwd, home);
  const by = (n: string) => list.find((c) => c.name === n);
  assert.equal(by("deploy")?.description, "项目里的部署");
  assert.equal(by("deploy")?.source, "项目");
  assert.equal(by("git:sync")?.description, "同步远程分支");
  assert.equal(by("pdf")?.source, "技能");
  assert.equal(by("myplug:hello")?.source, "插件");
  assert.equal(by("myplug:s1")?.description, "插件技能");
  assert.equal(by("compact")?.source, "内置");
  assert.equal(list.filter((c) => c.name === "deploy").length, 1);
});

test("没有任何配置目录也能给出内置命令；不认识的智能体没有列表；Codex 用自己的", () => {
  const home = mkdtempSync(join(tmpdir(), "cmd-empty-"));
  assert.ok(listSlashCommands("claude", undefined, home).some((c) => c.name === "model"));
  assert.deepEqual(listSlashCommands("shell", undefined, home), []);
  assert.ok(listSlashCommands("codex", undefined, home).some((c) => c.name === "approvals"));
});
