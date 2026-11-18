import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { ChatRoomRelay } from "./chatroom.ts";

const require = createRequire(import.meta.url);
const ws = createRequire(require.resolve("@fastify/websocket"))("ws") as typeof import("ws");

const TOKEN = "ab".repeat(32);

/** A stand-in for agentchattr: token in the home page, /ws checks it, records what it receives. */
async function fakeChatRoom(): Promise<{ url: string; received: unknown[]; close: () => Promise<void> }> {
  const received: unknown[] = [];
  const wss = new ws.WebSocketServer({ noServer: true });
  const server: Server = createServer((_req, res) => {
    res.end(`<html><head><script>window.__SESSION_TOKEN__="${TOKEN}";</script></head></html>`);
  });
  server.on("upgrade", (req, socket, head) => {
    const ok = new URL(req.url!, "http://x").searchParams.get("token") === TOKEN;
    wss.handleUpgrade(req, socket, head, (s) => {
      if (!ok) return s.close(4003);
      s.send(JSON.stringify({ type: "history", messages: [{ id: 1, sender: "claude", text: "hi" }] }));
      s.on("message", (d) => received.push(JSON.parse(d.toString())));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    received,
    close: async () => {
      for (const c of wss.clients) c.terminate();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** The phone side: a ws server whose connections are handed to the relay, plus a client to it. */
async function phone(relay: ChatRoomRelay) {
  const wss = new ws.WebSocketServer({ port: 0, host: "127.0.0.1" });
  wss.on("connection", (s) => relay.attach(s));
  await new Promise<void>((r) => wss.once("listening", r));
  const { port } = wss.address() as AddressInfo;
  const client = new ws.WebSocket(`ws://127.0.0.1:${port}`);
  const events: Record<string, unknown>[] = [];
  client.on("message", (d) => events.push(JSON.parse(d.toString())));
  const closed = new Promise<void>((r) => client.on("close", () => r()));
  await new Promise<void>((r) => client.once("open", () => r()));
  return { client, events, closed, close: () => new Promise<void>((r) => wss.close(() => r())) };
}

const until = async (cond: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

test("relays room events to the phone and only plain messages back", async () => {
  const room = await fakeChatRoom();
  const p = await phone(new ChatRoomRelay(room.url + "/"));
  await until(() => p.events.some((e) => e.type === "history"));

  // Sender, unknown event types and empty text must not reach the room.
  p.client.send(JSON.stringify({ type: "message", text: "@claude 你好", sender: "codex", reply_to: 1 }));
  p.client.send(JSON.stringify({ type: "delete", id: 1 }));
  p.client.send(JSON.stringify({ type: "message", text: "   " }));
  p.client.send("not json");
  // Room management passes through, rebuilt without extra fields.
  p.client.send(JSON.stringify({ type: "channel_create", name: "龙舟", sender: "codex" }));
  p.client.send(JSON.stringify({ type: "channel_rename", old_name: "龙舟", new_name: "龙舟-2", x: 1 }));
  p.client.send(JSON.stringify({ type: "channel_rename", old_name: "龙舟" }));
  p.client.send(JSON.stringify({ type: "channel_delete", name: "龙舟-2" }));
  p.client.send(JSON.stringify({ type: "channel_delete", name: "x".repeat(41) }));
  await until(() => room.received.length >= 4);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(room.received, [
    { type: "message", text: "@claude 你好", channel: "general", reply_to: 1 },
    { type: "channel_create", name: "龙舟" },
    { type: "channel_rename", old_name: "龙舟", new_name: "龙舟-2" },
    { type: "channel_delete", name: "龙舟-2" },
  ]);

  p.client.close();
  await p.close();
  await room.close();
});

test("tells the phone when the chat room is not running", async () => {
  const p = await phone(new ChatRoomRelay("http://127.0.0.1:9"));
  await p.closed;
  assert.equal(p.events[0]?.type, "relay_error");
  assert.match(String(p.events[0]?.message), /没在运行/);
  await p.close();
});
