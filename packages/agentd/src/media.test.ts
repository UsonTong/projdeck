import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_IMAGE_BYTES, MediaStore, collapseById } from "./media.ts";

const buf = (n: number) => Buffer.alloc(n, 1);

test("存取，类型带参数也能识别", () => {
  const m = new MediaStore();
  assert.equal(m.put("a", "image/png", buf(10)), true);
  assert.equal(m.put("b", "image/jpeg; charset=binary", buf(10)), true);
  assert.equal(m.get("a")?.mime, "image/png");
  assert.equal(m.get("b")?.mime, "image/jpeg");
  assert.equal(m.get("nope"), undefined);
});

test("只放行位图：svg / html / 其他类型被拒绝", () => {
  const m = new MediaStore();
  for (const bad of ["image/svg+xml", "text/html", "application/javascript", "", "image/x-icon"]) assert.equal(m.put("k", bad, buf(5)), false, bad);
  assert.equal(m.size, 0);
});

test("空数据和超大图片被拒绝", () => {
  const m = new MediaStore();
  assert.equal(m.put("e", "image/png", Buffer.alloc(0)), false);
  assert.equal(m.put("big", "image/png", Buffer.alloc(MAX_IMAGE_BYTES + 1)), false);
});

test("超过条数按最近使用淘汰，读过的会被保留", () => {
  const m = new MediaStore(3, 1_000_000);
  m.put("1", "image/png", buf(1)); m.put("2", "image/png", buf(1)); m.put("3", "image/png", buf(1));
  m.get("1");                       // 1 变成最近使用
  m.put("4", "image/png", buf(1));  // 淘汰最久没用的 2
  assert.ok(m.get("1") && m.get("3") && m.get("4"));
  assert.equal(m.get("2"), undefined);
});

test("超过总大小淘汰旧的，字节数记账正确", () => {
  const m = new MediaStore(100, 25);
  m.put("a", "image/png", buf(10)); m.put("b", "image/png", buf(10));
  m.put("c", "image/png", buf(10));  // 30 > 25，淘汰 a
  assert.equal(m.get("a"), undefined);
  assert.equal(m.totalBytes, 20);
  m.put("b", "image/png", buf(4));   // 同 key 覆盖，旧的字节要扣掉
  assert.equal(m.totalBytes, 14);
});

test("collapseById：保持首次出现的位置，取最后一次的内容", () => {
  const out = collapseById([{ id: "a", v: 1 }, { id: "b", v: 1 }, { id: "a", v: 2 }, { id: "c", v: 1 }]);
  assert.deepEqual(out, [{ id: "a", v: 2 }, { id: "b", v: 1 }, { id: "c", v: 1 }]);
});

test("collapseById：没有重复时原样返回", () => {
  const input = [{ id: "x" }, { id: "y" }];
  assert.deepEqual(collapseById(input), input);
});
