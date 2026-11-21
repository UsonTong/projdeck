import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
import test from "node:test";
import { AgyDesktopBackend, type AcpProcess } from "./backend.ts";

class FakeAcpProcess extends EventEmitter implements AcpProcess {
  stdin = new PassThrough();
  stdout = new PassThrough();
  requests: { id?: number; method: string; params: Record<string, unknown> }[] = [];

  constructor(handler: (req: { id?: number; method: string; params: Record<string, unknown> }, reply: (obj: unknown) => void) => void) {
    super();
    createInterface({ input: this.stdin }).on("line", (line) => {
      const msg = JSON.parse(line) as { id?: number; method: string; params: Record<string, unknown> };
      this.requests.push(msg);
      handler(msg, (obj) => this.stdout.write(JSON.stringify(obj) + "\n"));
    });
  }

  kill(): void {
    this.emit("exit", 0, null);
  }
}

function setupTempDesktop(): string {
  const dir = mkdtempSync(join(tmpdir(), "projdeck-agydesktop-"));
  const appDir = join(dir, "antigravity");
  mkdirSync(join(appDir, "brain", "d1", ".system_generated", "logs"), { recursive: true });
  writeFileSync(
    join(appDir, "brain", "d1", ".system_generated", "logs", "transcript.jsonl"),
    JSON.stringify({ step_index: 0, type: "USER_INPUT", created_at: "2026-11-17T10:00:00Z", content: "<USER_REQUEST>\nhi\n</USER_REQUEST>" }) + "\n",
  );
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
    "d1",
    "Desktop Session",
    '["file:///tmp/proj"]',
    "CASCADE_RUN_STATUS_IDLE",
    "",
    0,
    "2026-11-17T10:00:00Z",
  );
  db.close();
  return dir;
}

test("AgyDesktopBackend 未授权时自动降级为只读查看且不阻塞列表与气泡", async () => {
  const dir = setupTempDesktop();
  try {
    const backend = new AgyDesktopBackend({
      geminiDir: dir,
      spawnAcp: () =>
        new FakeAcpProcess((req, reply) => {
          if (req.method === "initialize") reply({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1 } });
          else if (req.method === "session/list") reply({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: "Authentication required" } });
        }),
    });

    assert.equal(backend.installed(), true);
    const st = await backend.recheck();
    assert.equal(st.installed, true);
    assert.equal(st.acpReady, false);
    assert.match(st.error ?? "", /login/);

    const list = backend.list();
    assert.equal(list.length, 1);
    assert.equal(list[0]!.id, "d1");

    const page = await backend.transcript("d1", -1);
    assert.equal(page.entries.length, 1);
    assert.equal(page.entries[0]!.kind, "user");

    await assert.rejects(backend.prompt("d1", "hello"), /login/);
    backend.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AgyDesktopBackend 授权后支持新建、续聊（含图片）与取消", async () => {
  const dir = setupTempDesktop();
  const img = join(dir, "pic.png");
  writeFileSync(img, Buffer.from([137, 80, 78, 71]));
  let fakeProc: FakeAcpProcess | undefined;
  let resolvePrompt: (() => void) | undefined;
  try {
    const backend = new AgyDesktopBackend({
      geminiDir: dir,
      spawnAcp: () => {
        fakeProc = new FakeAcpProcess((req, reply) => {
          if (req.method === "initialize") reply({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1 } });
          else if (req.method === "session/list") reply({ jsonrpc: "2.0", id: req.id, result: { sessions: [] } });
          else if (req.method === "session/new") reply({ jsonrpc: "2.0", id: req.id, result: { sessionId: "d-new" } });
          else if (req.method === "session/resume") reply({ jsonrpc: "2.0", id: req.id, result: {} });
          else if (req.method === "session/prompt") {
            resolvePrompt = () => reply({ jsonrpc: "2.0", id: req.id, result: { stopReason: "end_turn" } });
          }
        });
        return fakeProc;
      },
    });

    const st = await backend.recheck();
    assert.equal(st.acpReady, true);

    const created = await backend.create("/tmp/proj");
    assert.equal(created, "d-new");
    assert.ok(backend.list().some((s) => s.id === "d-new" && s.blank));

    await backend.prompt("d1", "看图", [img]);
    assert.equal(backend.list().find((s) => s.id === "d1")?.status, "working");
    const promptReq = fakeProc!.requests.find((r) => r.method === "session/prompt");
    assert.ok(promptReq);
    const blocks = promptReq.params.prompt as { type: string; mimeType?: string }[];
    assert.equal(blocks[0]?.type, "text");
    assert.equal(blocks[1]?.type, "image");
    assert.equal(blocks[1]?.mimeType, "image/png");

    await backend.cancel("d1");
    assert.ok(fakeProc!.requests.some((r) => r.method === "session/cancel"));
    resolvePrompt?.();
    backend.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("AgyDesktopBackend 一次连不上后自动重试，恢复后不再只读", async () => {
  const dir = setupTempDesktop();
  let attempts = 0;
  try {
    const backend = new AgyDesktopBackend({
      geminiDir: dir,
      retryMs: 20,
      spawnAcp: () => {
        attempts++;
        const failing = attempts === 1;
        return new FakeAcpProcess((req, reply) => {
          if (req.method === "initialize") reply({ jsonrpc: "2.0", id: req.id, result: { protocolVersion: 1 } });
          else if (req.method === "session/list") {
            if (failing) reply({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: "Antigravity ACP session/list 超时" } });
            else reply({ jsonrpc: "2.0", id: req.id, result: { sessions: [] } });
          }
        });
      },
    });
    let changed = 0;
    backend.onChange = () => changed++;

    const st = await backend.recheck();
    assert.equal(st.acpReady, false);
    assert.match(st.error ?? "", /超时/);

    const deadline = Date.now() + 2000;
    while (!backend.status().acpReady && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
    assert.equal(backend.status().acpReady, true);
    assert.equal(backend.status().error, undefined);
    assert.ok(changed >= 1, "总览要刷新，App 才会重新显示输入框");
    assert.equal(attempts, 2);
    backend.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
