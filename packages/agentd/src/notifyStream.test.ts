import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { ServerResponse } from "node:http";
import { test } from "node:test";
import { NotifyStream } from "./notifyStream.ts";

/** 记录写出内容的假连接。 */
function client() {
  const res = Object.assign(new EventEmitter(), {
    out: "",
    writeHead() {},
    write(chunk: string) {
      res.out += chunk;
      return true;
    },
  });
  return res as typeof res & ServerResponse;
}

const ids = (out: string) => [...out.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]));
const titles = (out: string) => [...out.matchAll(/^data: (.*)$/gm)].map((m) => JSON.parse(m[1]!).title as string);

test("每条通知带递增的 id；重连时带上最后收到的 id，补发断线期间的通知", () => {
  const stream = new NotifyStream();
  const a = client();
  stream.add(a);
  stream.send({ title: "一", body: "" });
  const [first] = ids(a.out);
  a.emit("close");

  // 断线期间的两条
  stream.send({ title: "二", body: "" });
  stream.send({ title: "三", body: "" });

  const b = client();
  stream.add(b, String(first));
  assert.deepEqual(titles(b.out), ["二", "三"]);
  const got = ids(b.out);
  assert.ok(got[0]! > first! && got[1]! > got[0]!);
  b.emit("close");
});

test("第一次连接（没有 id）不补发旧通知；测试通知不补发", () => {
  const stream = new NotifyStream();
  stream.send({ title: "旧的", body: "" });
  const a = client();
  stream.add(a);
  assert.deepEqual(titles(a.out), []);
  const sent = stream.send({ title: "测试", body: "" }, false);
  assert.equal(sent, 1);
  const last = ids(a.out).at(-1)!;
  a.emit("close");

  const b = client();
  stream.add(b, String(last - 1));
  assert.deepEqual(titles(b.out), []);
  b.emit("close");
});
