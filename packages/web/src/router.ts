import { useEffect, useState } from "react";

/**
 * 极简 hash 路由：
 *   #/                     总览
 *   #/s/<paneId>           会话页
 *   #/p/<projectId>[/<栏目>] 项目页（栏目：overview、chats、remote、rooms、tasks）
 *   #/f/<projectId>/<路径>  项目文件管理器（路径为项目内相对路径，可为空）
 *   #/ccs/<栏目>            CC Switch（栏目为 usage 或应用，如 claude、codex）
 *   #/devices              设备（连进 projdeck 的手机）
 *   #/chat                 AI 聊天室（agentchattr）
 *   #/t/<paneId>           纯终端页（安卓原生端的 WebView 加载）
 *   #/herdr                完整的 herdr 终端（和电脑上的 herdr 界面一样）
 *   #/th                   纯 herdr 终端页（安卓原生端的 WebView 加载）
 *   #/idle                 空白页：安卓端缓存终端 WebView 时停在这里，断开终端连接
 */
export type Route =
  | { kind: "overview" }
  | { kind: "session"; paneId: string }
  | { kind: "project"; projectId: string; tab: string }
  | { kind: "files"; projectId: string; path: string }
  | { kind: "ccswitch"; section: string }
  | { kind: "devices" }
  | { kind: "harness" }
  | { kind: "deepseek" }
  | { kind: "chat" }
  | { kind: "terminal"; paneId: string }
  | { kind: "herdr" }
  | { kind: "herdrTerminal" }
  | { kind: "idle" };

function parse(): Route {
  const t = /^#\/t\/(.+)$/.exec(location.hash);
  if (t) return { kind: "terminal", paneId: decodeURIComponent(t[1]!) };
  const s = /^#\/s\/(.+)$/.exec(location.hash);
  if (s) return { kind: "session", paneId: decodeURIComponent(s[1]!) };
  const p = /^#\/p\/([^/]+)\/?([^/]*)$/.exec(location.hash);
  if (p) return { kind: "project", projectId: decodeURIComponent(p[1]!), tab: p[2] || "overview" };
  const f = /^#\/f\/([^/]+)\/?(.*)$/.exec(location.hash);
  if (f) return { kind: "files", projectId: decodeURIComponent(f[1]!), path: f[2] ? decodeURIComponent(f[2]) : "" };
  const c = /^#\/ccs\/?(.*)$/.exec(location.hash);
  if (c) return { kind: "ccswitch", section: decodeURIComponent(c[1] || "usage") };
  if (location.hash === "#/harness") return { kind: "harness" };
  if (location.hash === "#/ds") return { kind: "deepseek" };
  if (location.hash === "#/devices") return { kind: "devices" };
  if (location.hash === "#/chat") return { kind: "chat" };
  if (location.hash === "#/herdr") return { kind: "herdr" };
  if (location.hash === "#/th") return { kind: "herdrTerminal" };
  if (location.hash === "#/idle") return { kind: "idle" };
  return { kind: "overview" };
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

export function openDeepSeek(): void {
  location.hash = "#/ds";
}

export function openHarness(): void {
  location.hash = "#/harness";
}

export function openSession(paneId: string | null): void {
  location.hash = paneId ? `#/s/${encodeURIComponent(paneId)}` : "#/";
}

export function openProject(projectId: string, tab = "overview"): void {
  location.hash = `#/p/${encodeURIComponent(projectId)}/${encodeURIComponent(tab)}`;
}

export function openFiles(projectId: string, path = ""): void {
  location.hash = `#/f/${encodeURIComponent(projectId)}/${encodeURIComponent(path)}`;
}

export function openChatRoom(): void {
  location.hash = "#/chat";
}

export function openHerdr(): void {
  location.hash = "#/herdr";
}

export function openDevices(): void {
  location.hash = "#/devices";
}

export function openCcSwitch(section = "usage"): void {
  location.hash = `#/ccs/${encodeURIComponent(section)}`;
}
