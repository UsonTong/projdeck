/** 对话里 AI 产出的图片（工具结果里的截图等）。内存里按最近使用淘汰，有条数和总大小上限。 */

/** 只放行常见位图：不回传 svg/html 等能在页面里执行内容的类型。 */
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export interface MediaItem {
  mime: string;
  data: Buffer;
}

export class MediaStore {
  private readonly items = new Map<string, MediaItem>();
  private bytes = 0;

  private readonly maxItems: number;
  private readonly maxBytes: number;

  constructor(maxItems = 300, maxBytes = 200 * 1024 * 1024) {
    this.maxItems = maxItems;
    this.maxBytes = maxBytes;
  }

  /** 存入图片；类型不允许或太大返回 false。 */
  put(key: string, mime: string, data: Buffer): boolean {
    const type = mime.toLowerCase().split(";")[0]!.trim();
    if (!ALLOWED_MIME.has(type) || data.length === 0 || data.length > MAX_IMAGE_BYTES) return false;
    const old = this.items.get(key);
    if (old) {
      this.bytes -= old.data.length;
      this.items.delete(key);
    }
    this.items.set(key, { mime: type, data });
    this.bytes += data.length;
    while (this.items.size > this.maxItems || this.bytes > this.maxBytes) {
      const oldest = this.items.keys().next().value;
      if (oldest === undefined) break;
      this.bytes -= this.items.get(oldest)!.data.length;
      this.items.delete(oldest);
    }
    return true;
  }

  /** 取出并标记为最近使用。 */
  get(key: string): MediaItem | undefined {
    const item = this.items.get(key);
    if (item) {
      this.items.delete(key);
      this.items.set(key, item);
    }
    return item;
  }

  get size(): number {
    return this.items.size;
  }

  get totalBytes(): number {
    return this.bytes;
  }
}

/**
 * 折叠同一页里 id 重复的条目：保持第一次出现的位置，内容取最后一次。
 * 全量解析时，带结果的工具条目会和之前没有结果的同 id 条目出现在同一页里。
 */
export function collapseById<T extends { id: string }>(entries: T[]): T[] {
  const at = new Map<string, number>();
  const out: T[] = [];
  for (const e of entries) {
    const i = at.get(e.id);
    if (i === undefined) {
      at.set(e.id, out.length);
      out.push(e);
    } else {
      out[i] = e;
    }
  }
  return out;
}
