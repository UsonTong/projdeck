import { loadConfig } from "./config.ts";
import { HerdrClient } from "./herdr/client.ts";
import { SUPPORTED_PROTOCOL } from "./herdr/types.ts";
import { ProjectStore } from "./projects/store.ts";
import { buildServer } from "./server.ts";
import { ProjdeckService } from "./service.ts";
import { DocNudger } from "./docNudge.ts";
import { Notifier } from "./notifier.ts";
import { PushService } from "./push.ts";
import { startAutoTrust } from "./trust.ts";
import { pruneUploads, SHARED_UPLOAD_ROOT } from "./uploads.ts";
import { NotifyStream } from "./notifyStream.ts";

const config = loadConfig();
const herdr = new HerdrClient(config.herdrSocket);
const store = new ProjectStore();
const service = new ProjdeckService(config, herdr, store);
const push = new PushService();
const notifyStream = new NotifyStream();
const app = await buildServer(config, service, herdr, push, notifyStream);

if (!config.passwordHash) {
  app.log.warn("尚未设置登录密码，所有登录都会被拒绝。请运行：pnpm --filter @projdeck/agentd cli set-password");
}

// herdr 未运行时不阻止启动，事件订阅会自动重连
herdr
  .ping()
  .then(({ version, protocol }) => {
    if (protocol !== SUPPORTED_PROTOCOL) {
      app.log.warn(`herdr ${version} 的协议版本为 ${protocol}，projdeck 按 ${SUPPORTED_PROTOCOL} 开发，部分功能可能异常`);
    } else {
      app.log.info(`已连接 herdr ${version}（${config.herdrSocket}）`);
    }
  })
  .catch((err: Error) => app.log.warn(`暂时无法连接 herdr：${err.message}`));
herdr.subscribe();
// 会话完成 / 需处理时推送到手机
// 做完一轮、PROJECT.md 的任务记录没更新时，提醒 agent 留痕（只提醒一次）
const nudger = new DocNudger({
  project: (id) => service.nudgeState(id),
  prompt: (paneId, text) => service.prompt(paneId, text),
  log: (m) => app.log.info(m),
});
const notifier = new Notifier(service, herdr, push, notifyStream, { onTurnDone: (t) => void nudger.onTurnDone(t) });
notifier.start();
const stopAutoTrust = startAutoTrust(herdr, () => store.settings.autoTrust, (paneId) =>
  app.log.info(`已自动信任 ${paneId} 的工作目录`),
);

const prune = () =>
  pruneUploads([...store.projects.map((p) => p.path), SHARED_UPLOAD_ROOT], config.uploadRetentionDays)
    .then((n) => n && app.log.info(`已清理 ${n} 个过期上传文件`))
    .catch((err: Error) => app.log.warn(`清理上传文件失败：${err.message}`));
void prune();
setInterval(prune, 86_400_000).unref();

await app.listen({ host: config.host, port: config.port });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopAutoTrust();
    notifier.stop();
    herdr.close();
    void app.close().then(() => process.exit(0));
  });
}
