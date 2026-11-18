import type { ServerResponse } from "node:http";
import type { PushPayload } from "./push.ts";

/** 断线期间的通知保留这么久，App 重连后补发。 */
const KEEP_MS = 60 * 60_000;
const KEEP_MAX = 100;

/**
 * 给 projdeck 安卓 App 的通知通道（Server-Sent Events）：App 在后台保持一条连接，
 * 收到就显示系统通知。不经过谷歌的推送服务（国内网络收不到），与网页推送（PushService）并行。
 *
 * 手机息屏、切网络时连接会断一会儿，这期间的通知不能丢：每条通知带递增的 id（取当前毫秒数，
 * agentd 重启后也只会更大），App 重连时带上收到的最后一个 id（Last-Event-ID），这里补发之后的通知。
 */
export class NotifyStream {
  private readonly clients = new Set<ServerResponse>();
  private readonly recent: { id: number; at: number; data: string }[] = [];
  private lastId = 0;

  get count(): number {
    return this.clients.size;
  }

  /** lastEventId：App 收到的最后一条通知的 id；没有（第一次连接）就不补发。 */
  add(res: ServerResponse, lastEventId?: string | null): void {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "x-accel-buffering": "no", connection: "keep-alive" });
    res.write(": connected\n\n");
    const since = Number(lastEventId);
    if (lastEventId && Number.isSafeInteger(since)) {
      this.prune();
      for (const e of this.recent) if (e.id > since) res.write(e.data);
    }
    this.clients.add(res);
    // 定时发心跳：手机切网络时尽快发现连接断了
    const ping = setInterval(() => res.write(": ping\n\n"), 25_000);
    res.on("close", () => {
      clearInterval(ping);
      this.clients.delete(res);
    });
  }

  /** 发给所有连着的 App；keep 为 false 的（测试通知）不补发。返回当前连接数。 */
  send(payload: PushPayload, keep = true): number {
    const id = (this.lastId = Math.max(this.lastId + 1, Date.now()));
    const data = `id: ${id}\ndata: ${JSON.stringify(payload)}\n\n`;
    if (keep) {
      this.recent.push({ id, at: Date.now(), data });
      this.prune();
    }
    for (const res of this.clients) res.write(data);
    return this.clients.size;
  }

  private prune(): void {
    const cutoff = Date.now() - KEEP_MS;
    while (this.recent.length && (this.recent.length > KEEP_MAX || this.recent[0]!.at < cutoff)) this.recent.shift();
  }
}
