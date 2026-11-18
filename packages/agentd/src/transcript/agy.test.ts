import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { findAgyTranscript, listAgySessions, parseAgyRecords } from "./agy.ts";

test("parseAgyRecords 解析用户请求、媒体图片、助手回复与工具调用", () => {
  const entries = parseAgyRecords([
    {
      step_index: 0,
      type: "USER_INPUT",
      created_at: "2026-11-17T06:24:53Z",
      content: "<USER_REQUEST>\n帮我检查报错\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>",
      media: [
        { mime_type: "image/png", uri: "file:///tmp/shot.png" },
        { mime_type: "image/jpeg", uri: "/tmp/photo.jpg" },
      ],
    },
    {
      step_index: 1,
      type: "PLANNER_RESPONSE",
      created_at: "2026-11-17T06:24:55Z",
      content: "正在检查。",
      tool_calls: [
        { name: "run_command", args: { CommandLine: '"pnpm test"', toolSummary: '"Run tests"' } },
      ],
    },
    { step_index: 2, type: "GENERIC", content: "ok" },
    { step_index: 3, type: "SYSTEM_MESSAGE", content: "sys" },
    { step_index: 4, type: "ERROR_MESSAGE", created_at: "2026-11-17T06:25:00Z", error: "发生错误" },
    { step_index: 0, type: "USER_INPUT", created_at: "2026-11-17T06:26:00Z", content: "<USER_REQUEST>\n重试\n</USER_REQUEST>" },
  ]);

  assert.deepEqual(entries, [
    { kind: "user", id: "step:0:2026-11-17T06:24:53Z", text: "帮我检查报错", images: ["/tmp/shot.png", "/tmp/photo.jpg"], time: "2026-11-17T06:24:53Z" },
    { kind: "assistant", id: "step:1:2026-11-17T06:24:55Z", text: "正在检查。", time: "2026-11-17T06:24:55Z" },
    { kind: "tool", id: "step:1:2026-11-17T06:24:55Z:t0", name: "run_command", summary: "Run tests", time: "2026-11-17T06:24:55Z" },
    { kind: "assistant", id: "step:4:2026-11-17T06:25:00Z:err", text: "发生错误", time: "2026-11-17T06:25:00Z" },
    { kind: "user", id: "step:0:2026-11-17T06:26:00Z", text: "重试", images: [], time: "2026-11-17T06:26:00Z" },
  ]);
});

test("listAgySessions 读取 SQLite 摘要并过滤桌面版中的 CLI 镜像记录", () => {
  const dir = mkdtempSync(join(tmpdir(), "projdeck-agy-"));
  try {
    const appDir = join(dir, "antigravity");
    mkdirSync(join(appDir, "brain", "conv-1", ".system_generated", "logs"), { recursive: true });
    writeFileSync(join(appDir, "brain", "conv-1", ".system_generated", "logs", "transcript.jsonl"), "{}\n");

    const db = new DatabaseSync(join(appDir, "conversation_summaries.db"));
    db.exec(`
      CREATE TABLE conversation_summaries (
        conversation_id text PRIMARY KEY,
        title text NOT NULL DEFAULT '',
        workspace_uris text NOT NULL DEFAULT '',
        status text NOT NULL DEFAULT '',
        source text NOT NULL DEFAULT '',
        not_fully_idle numeric NOT NULL DEFAULT false,
        last_modified_time datetime NOT NULL
      );
    `);
    db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "conv-1",
      "Desktop Task",
      '["file:///home/xiaji/Repositories/projdeck"]',
      "CASCADE_RUN_STATUS_RUNNING",
      "",
      1,
      "2026-11-17T10:00:00Z",
    );
    db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?)").run(
      "cli-mirror",
      "",
      '["file:///home/xiaji"]',
      "CASCADE_RUN_STATUS_IDLE",
      "CORTEX_TRAJECTORY_SOURCE_CLI",
      0,
      "2026-11-17T11:00:00Z",
    );
    db.close();

    const list = listAgySessions("antigravity", dir);
    assert.equal(list.length, 1);
    assert.deepEqual(list[0], {
      id: "conv-1",
      title: "Desktop Task",
      cwd: "/home/xiaji/Repositories/projdeck",
      status: "working",
      activeAt: Date.parse("2026-11-17T10:00:00Z"),
    });

    assert.ok(findAgyTranscript("conv-1", "antigravity", dir)?.endsWith("transcript.jsonl"));
    assert.equal(findAgyTranscript("../escape", "antigravity", dir), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
