import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeEntries } from "./transcript.ts";

type E = { id: string; v?: number };

test("新条目追加在后面", () => {
  assert.deepEqual(mergeEntries<E>([{ id: "a" }], [{ id: "b" }]), [{ id: "a" }, { id: "b" }]);
});

test("同 id 的替换并保持原位置（工具结果补到工具调用上）", () => {
  const out = mergeEntries<E>([{ id: "a", v: 1 }, { id: "b", v: 1 }, { id: "c" }], [{ id: "b", v: 2 }]);
  assert.deepEqual(out, [{ id: "a", v: 1 }, { id: "b", v: 2 }, { id: "c" }]);
});

test("替换和追加混在一批里", () => {
  const out = mergeEntries<E>([{ id: "a", v: 1 }], [{ id: "a", v: 2 }, { id: "b" }, { id: "b", v: 9 }]);
  assert.deepEqual(out, [{ id: "a", v: 2 }, { id: "b", v: 9 }]);
});

test("完全相同的重复条目：返回原数组（引用不变，不触发重新渲染）", () => {
  const existing: E[] = [{ id: "a", v: 1 }];
  assert.equal(mergeEntries(existing, [{ id: "a", v: 1 }]), existing);
  assert.equal(mergeEntries(existing, []), existing);
});

test("不修改传入的数组", () => {
  const existing: E[] = [{ id: "a", v: 1 }];
  mergeEntries(existing, [{ id: "a", v: 2 }, { id: "b" }]);
  assert.deepEqual(existing, [{ id: "a", v: 1 }]);
});
