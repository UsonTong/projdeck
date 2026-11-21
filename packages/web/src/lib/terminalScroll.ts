/** ghostty-web 终端里和滚动有关的最小接口。viewportY 是视口离底部的行数（0 = 在底部）。 */
export interface ScrollableTerm {
  viewportY: number;
  getScrollbackLength(): number;
  scrollToLine(line: number): void;
  write(data: string | Uint8Array): void;
}

/**
 * ghostty-web 每次 write 都会把视口强行拉回底部（只要 viewportY 不是 0）。
 * Claude Code 这类程序一直在重画状态行，用户往上翻着看历史，一停手就被拉回最下面。
 * 这里在 write 之后把视口放回原来看的那几行：离底部的行数加上这次新增的滚动历史行数，内容就不会动。
 */
export function writeKeepingScroll(term: ScrollableTerm, data: string | Uint8Array): void {
  const away = term.viewportY;
  const before = term.getScrollbackLength();
  term.write(data);
  if (away <= 0) return;
  const total = term.getScrollbackLength();
  term.scrollToLine(Math.min(away + Math.max(0, total - before), total));
}
