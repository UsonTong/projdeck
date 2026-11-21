import assert from "node:assert/strict";
import { test } from "node:test";
import { RemoteAssist, assistPrompt, findMachine, loadConfig, parseEnvFile, type Machine, type RemoteAssistDeps } from "./remoteAssist.ts";

const win: Machine = { id: "958f", name: "DESKTOP-0NE5S5U", os: "windows/amd64", rustdesk_id: "66214413", rustdesk_pw: "SECRETPW" };
const linux: Machine = { id: "a714", name: "shop-pc", os: "linux/amd64", rustdesk_id: "410454886", rustdesk_pw: "" };

function deps(over: Partial<RemoteAssistDeps> & { machines?: Machine[]; status?: number } = {}): RemoteAssistDeps & { launches: Array<[string, string | undefined]> } {
  const launches: Array<[string, string | undefined]> = [];
  return {
    launches,
    config: () => ({ server: "https://srv", adminKey: "K" }),
    fetch: (async () => new Response(JSON.stringify(over.machines ?? [win, linux]), { status: over.status ?? 200 })) as typeof fetch,
    launch: async (id, pw) => {
      launches.push([id, pw]);
      return true;
    },
    ...over,
  };
}

test("parseEnvFile：支持 export、引号和注释", () => {
  const env = parseEnvFile(`# c\nexport RO_SERVER=https://x:8557\nRO_ADMIN_KEY="abc"\n\nbad line\n`);
  assert.equal(env.RO_SERVER, "https://x:8557");
  assert.equal(env.RO_ADMIN_KEY, "abc");
});

test("loadConfig：环境变量优先，文件补充，缺项返回 null，末尾斜杠去掉", () => {
  const read = () => "export RO_SERVER=https://file/\nexport RO_ADMIN_KEY=filekey\n";
  assert.deepEqual(loadConfig({ HOME: "/h" }, read), { server: "https://file", adminKey: "filekey" });
  assert.deepEqual(loadConfig({ HOME: "/h", RO_ADMIN_KEY: "envkey" }, read), { server: "https://file", adminKey: "envkey" });
  assert.equal(loadConfig({ HOME: "/h" }, () => "RO_SERVER=https://only-server"), null);
  assert.equal(loadConfig({ HOME: "/h" }, () => { throw new Error("ENOENT"); }), null);
});

test("findMachine：按编号（忽略空格）、机器名（不分大小写）、id 匹配；名字有歧义时不猜", () => {
  assert.equal(findMachine([win, linux], "66214413"), win);
  assert.equal(findMachine([win, linux], " 662 144 13 "), win);
  assert.equal(findMachine([win, linux], "desktop-0ne5s5u"), win);
  assert.equal(findMachine([win, linux], "a714"), linux);
  assert.equal(findMachine([win, linux], "99999999"), null);
  assert.equal(findMachine([win, linux], ""), null);
  const twin = { ...linux, id: "other", rustdesk_id: "1" };
  assert.equal(findMachine([linux, twin], "shop-pc"), null);
});

test("assistPrompt：告诉 AI 用哪台机器，且不含密码", () => {
  const p = assistPrompt(win);
  assert.match(p, /DESKTOP-0NE5S5U/);
  assert.match(p, /run_command/);
  assert.match(p, /remote_screenshot/);
  assert.match(p, /remote_click/);
  assert.match(p, /PowerShell/);
  assert.doesNotMatch(p, /SECRETPW/);
  assert.match(assistPrompt(linux), /sh 语法/);
});

test("connect：找到机器就拉起 RustDesk（带密码），返回里没有密码", async () => {
  const d = deps();
  const r = await new RemoteAssist(d).connect("66214413");
  assert.deepEqual(d.launches, [["66214413", "SECRETPW"]]);
  assert.equal(r.launched, true);
  assert.deepEqual(r.machine, { name: "DESKTOP-0NE5S5U", os: "windows/amd64", rustdeskId: "66214413" });
  assert.doesNotMatch(JSON.stringify(r), /SECRETPW/);
});

test("connect：密码为空串时不传密码", async () => {
  const d = deps();
  await new RemoteAssist(d).connect("410454886");
  assert.deepEqual(d.launches, [["410454886", undefined]]);
});

test("connect：拉起失败不报错，launched=false（AI 终端通道仍可用）", async () => {
  const r = await new RemoteAssist(deps({ launch: async () => false })).connect("66214413");
  assert.equal(r.launched, false);
  assert.match(r.prompt, /run_command/);
});

test("connect：各种失败给出明确的状态码，且不会拉起 RustDesk", async () => {
  const code = async (d: ReturnType<typeof deps>, q: string) => {
    try {
      await new RemoteAssist(d).connect(q);
    } catch (e) {
      return (e as { statusCode?: number }).statusCode;
    }
    return 0;
  };
  const d1 = deps();
  assert.equal(await code(d1, "   "), 400);
  assert.equal(await code(d1, "x".repeat(65)), 400);
  assert.equal(await code(d1, "00000000"), 404);
  assert.equal(await code(deps({ config: () => null }), "66214413"), 503);
  assert.equal(await code(deps({ status: 401 }), "66214413"), 502);
  assert.equal(await code(deps({ fetch: (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch }), "66214413"), 502);
  assert.equal(await code(deps({ machines: [{ ...win, rustdesk_id: "" }] }), "DESKTOP-0NE5S5U"), 409);
  assert.equal(d1.launches.length, 0);
});

test("loadConfig：读取 RO_VIEWER_URL（可选）", () => {
  const read = () => "RO_SERVER=https://s\nRO_ADMIN_KEY=k\nRO_VIEWER_URL=https://s/abc/index.html\n";
  assert.equal(loadConfig({ HOME: "/h" }, read)?.viewerUrl, "https://s/abc/index.html");
  assert.equal(loadConfig({ HOME: "/h" }, () => "RO_SERVER=https://s\nRO_ADMIN_KEY=k")?.viewerUrl, undefined);
});

test("connect({ launch:false, viewer:true })：不拉起本机 RustDesk，返回网页客户端链接和密码，密码不进 AI 提示", async () => {
  const d = deps({ config: () => ({ server: "https://srv", adminKey: "K", viewerUrl: "https://srv/xyz/index.html" }) });
  const r = await new RemoteAssist(d).connect("66214413", { launch: false, viewer: true });
  assert.equal(d.launches.length, 0);
  assert.equal(r.launched, false);
  assert.deepEqual(r.viewer, { url: "https://srv/xyz/index.html?peer=66214413", password: "SECRETPW" });
  assert.doesNotMatch(r.prompt, /SECRETPW/);
});

test("connect：不要求 viewer 时不返回密码；默认仍拉起本机 RustDesk", async () => {
  const d = deps({ config: () => ({ server: "https://srv", adminKey: "K", viewerUrl: "https://srv/xyz/index.html" }) });
  const r = await new RemoteAssist(d).connect("66214413");
  assert.equal(r.viewer, undefined);
  assert.equal(d.launches.length, 1);
});

test("connect：要 viewer 但没配网页客户端 → 503；机器没有密码 → 409；都不会拉起 RustDesk", async () => {
  const code = async (d: ReturnType<typeof deps>, q: string) => {
    try {
      await new RemoteAssist(d).connect(q, { launch: false, viewer: true });
    } catch (e) {
      return (e as { statusCode?: number }).statusCode;
    }
    return 0;
  };
  const noViewer = deps();
  assert.equal(await code(noViewer, "66214413"), 503);
  const noPw = deps({ config: () => ({ server: "https://srv", adminKey: "K", viewerUrl: "https://srv/x/index.html" }) });
  assert.equal(await code(noPw, "410454886"), 409);
  assert.equal(noViewer.launches.length + noPw.launches.length, 0);
});

test("REMOTE_ASSIST_KINDS：包含已接入 remote-ops 的智能体，不含 shell", async () => {
  const { REMOTE_ASSIST_KINDS } = await import("./remoteAssist.ts");
  for (const k of ["claude", "codex", "harness", "agy", "agyDesktop"]) assert.ok(REMOTE_ASSIST_KINDS.includes(k), k);
  assert.ok(!REMOTE_ASSIST_KINDS.includes("shell"));
});
