import assert from "node:assert/strict";
import { test } from "node:test";
import { writeKeepingScroll, type ScrollableTerm } from "./terminalScroll.ts";

/** 模拟 ghostty-web：write 会增加滚动历史，并且只要 viewportY 不是 0 就强行回到底部。 */
function fake(scrollback: number, viewportY: number, grow: number): ScrollableTerm & { scrollback: number } {
  const t = {
    scrollback,
    viewportY,
    getScrollbackLength: () => t.scrollback,
    scrollToLine: (n: number) => { t.viewportY = Math.max(0, Math.min(t.scrollback, n)); },
    write: () => {
      t.scrollback += grow;
      if (t.viewportY !== 0) t.viewportY = 0; // 库的行为
    },
  };
  return t;
}

test("用户往上翻着：写入后还停在原来看的内容上（离底部的行数 + 新增的历史行数）", () => {
  const t = fake(100, 30, 2);
  writeKeepingScroll(t, "output");
  assert.equal(t.viewportY, 32);
});

test("没有新增历史行（只是重画状态行）：位置不变", () => {
  const t = fake(100, 30, 0);
  writeKeepingScroll(t, "spinner");
  assert.equal(t.viewportY, 30);
});

test("本来就在底部：保持在底部", () => {
  const t = fake(100, 0, 3);
  writeKeepingScroll(t, "x");
  assert.equal(t.viewportY, 0);
});

test("不会超过滚动历史的总长度", () => {
  const t = fake(50, 50, 5);
  writeKeepingScroll(t, "x");
  assert.equal(t.viewportY, 55 > t.scrollback ? t.scrollback : 55);
});
