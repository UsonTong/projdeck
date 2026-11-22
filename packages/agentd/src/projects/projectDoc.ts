import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * 项目文件夹里的 PROJECT.md：项目简介、服务器与连接方式、聊天室用途、任务记录。
 * projdeck 只维护用标记围起来的「托管块」，标记之外的内容（你自己写的、agent 写的任务记录）一律不动。
 * 不写任何密码或密钥：只写「怎么连、密钥存在哪」。
 */

export const PROJECT_FILE = "PROJECT.md";

/** 托管块的名字。每个块在文件里是 <!-- projdeck:name --> … <!-- /projdeck:name -->。 */
export type Block = "description" | "servers" | "rooms";

const begin = (b: string) => `<!-- projdeck:${b} -->`;
const end = (b: string) => `<!-- /projdeck:${b} -->`;

/** 用新内容替换托管块；块不存在就追加在 anchor 之后（没有 anchor 就追加到文件末尾）。 */
export function setBlock(doc: string, name: string, content: string, anchor?: string): string {
  const block = `${begin(name)}\n${content.trim()}\n${end(name)}`;
  const re = new RegExp(`${escapeRe(begin(name))}[\\s\\S]*?${escapeRe(end(name))}`);
  if (re.test(doc)) return doc.replace(re, () => block);
  if (anchor && doc.includes(anchor)) return doc.replace(anchor, () => `${anchor}\n\n${block}`);
  return `${doc.replace(/\s+$/, "")}\n\n${block}\n`;
}

export function getBlock(doc: string, name: string): string | null {
  const m = new RegExp(`${escapeRe(begin(name))}\\n([\\s\\S]*?)\\n${escapeRe(end(name))}`).exec(doc);
  return m ? m[1]! : null;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export interface DocInput {
  name: string;
  description: string;
  /** 「服务器与连接」块的内容（Markdown）；没有就写占位说明。 */
  servers?: string;
  /** 「聊天室」块的内容（Markdown）。 */
  rooms?: string;
}

export const SERVERS_PLACEHOLDER = "（还没有绑定客户机器。在 projdeck 的项目页「远程」栏里绑定后，会自动列在这里。）";

/** 「服务器与连接」块下面、不由 projdeck 维护的手写区：其他服务器的连接方式写这里。 */
export const SERVERS_MANUAL = [
  "### 其他服务器（手写，projdeck 不会改）",
  "",
  "- 例：生产服务器 `ssh root@1.2.3.4`，部署目录 `/opt/app`，密钥在 `~/.ssh/prod`（不要把密码写进这个文件）",
].join("\n");

export const ROOMS_PLACEHOLDER = "（这个项目还没有聊天室。）";

const TASK_LOG_TEMPLATE = [
  "## 任务记录",
  "",
  "> 这一节由做事的 agent 维护：开始一件事前先看「待办」；做完一件事，把它从「待办」移到「已完成」，写清楚做了什么、改了哪些文件、下一步。",
  "",
  "### 待办",
  "",
  "（暂无）",
  "",
  "### 已完成",
  "",
  "（暂无）",
].join("\n");

/** 新建 PROJECT.md 的完整内容。 */
export function renderProjectDoc(input: DocInput): string {
  let doc = `# ${input.name}\n\n## 项目简介\n`;
  doc = setBlock(doc, "description", input.description || "（待补充）");
  doc += `\n\n## 服务器与连接\n`;
  doc = setBlock(doc, "servers", input.servers ?? SERVERS_PLACEHOLDER);
  doc += `\n\n${SERVERS_MANUAL}`;
  doc += `\n\n## 聊天室\n`;
  doc = setBlock(doc, "rooms", input.rooms ?? ROOMS_PLACEHOLDER);
  doc += `\n\n${TASK_LOG_TEMPLATE}\n`;
  return doc;
}

/** 已有 PROJECT.md：只更新托管块，其余原样保留；缺的块补在对应标题后面。 */
export function syncProjectDoc(existing: string, input: DocInput): string {
  let doc = existing;
  doc = setBlock(doc, "description", input.description || "（待补充）", "## 项目简介");
  if (input.servers !== undefined) doc = setBlock(doc, "servers", input.servers, "## 服务器与连接");
  if (input.rooms !== undefined) doc = setBlock(doc, "rooms", input.rooms, "## 聊天室");
  return doc;
}

// ---- 给 agent 的规矩：放进 CLAUDE.md / AGENTS.md 的一小块 ----

const RULES_BLOCK = "agent-rules";

export const AGENT_RULES = [
  "## 项目约定（由 projdeck 维护，请遵守）",
  "",
  `- 开始工作前先读本目录的 \`${PROJECT_FILE}\`：项目简介、服务器怎么连、聊天室各自的用途、待办和已完成的任务都在里面。`,
  `- 每做完一件事，在 \`${PROJECT_FILE}\` 的「任务记录」里留痕：把它从「待办」移到「已完成」，写上日期、做了什么、改了哪些文件、下一步该做什么。`,
  `- 新发现需要做但这次没做的事，追加到「待办」。`,
  `- 改了服务器、部署方式或连接信息，同步更新「服务器与连接」。`,
  "- 不要把密码、密钥、令牌写进任何 md 文件；只写它们存放在哪里。",
].join("\n");

/** 在 CLAUDE.md / AGENTS.md 内容里放入（或更新）规矩块；其他内容不动。 */
export function withAgentRules(doc: string): string {
  return setBlock(doc, RULES_BLOCK, AGENT_RULES);
}

/**
 * 在项目文件夹里准备好文档：PROJECT.md（新建或同步托管块）、CLAUDE.md 和 AGENTS.md（放规矩块）。
 * 返回实际写了哪些文件。
 */
export function ensureProjectDocs(dir: string, input: DocInput): string[] {
  const written: string[] = [];
  const write = (file: string, content: string) => {
    const path = join(dir, file);
    const old = existsSync(path) ? readFileSync(path, "utf8") : null;
    if (old === content) return;
    writeFileSync(path, content);
    written.push(file);
  };
  const projectPath = join(dir, PROJECT_FILE);
  write(PROJECT_FILE, existsSync(projectPath) ? syncProjectDoc(readFileSync(projectPath, "utf8"), input) : renderProjectDoc(input));
  for (const f of ["CLAUDE.md", "AGENTS.md"]) {
    const p = join(dir, f);
    write(f, withAgentRules(existsSync(p) ? readFileSync(p, "utf8") : `# ${input.name}\n`));
  }
  return written;
}

// ---- 托管块的内容 ----

export interface MachineInfo {
  name: string;
  os?: string;
  rustdeskId?: string;
}

/** 「服务器与连接」块：绑定的客户机器和怎么连。不含任何密码。 */
export function renderServersBlock(machines: MachineInfo[]): string {
  if (machines.length === 0) return SERVERS_PLACEHOLDER;
  const lines = machines.map((m) => {
    const ids = [m.os, m.rustdeskId ? `RustDesk 编号 ${m.rustdeskId}` : ""].filter(Boolean).join("，");
    return `- **${m.name}**${ids ? `（${ids}）` : ""}`;
  });
  return [
    "客户机器（在 projdeck 里绑定到本项目）：",
    "",
    ...lines,
    "",
    "怎么连：用 remote-ops 的工具，`machine` 参数填上面的机器名（或 RustDesk 编号）；`run_command` 在机器上执行命令，`remote_screenshot` 等工具看画面和操作。机器的无人值守密码由 remote-ops 保管，不在这里。",
  ].join("\n");
}

export interface RoomInfo {
  name: string;
  purpose?: string;
}

/** 「聊天室」块：每个聊天室一行，写它是干什么的。 */
export function renderRoomsBlock(rooms: RoomInfo[]): string {
  if (rooms.length === 0) return ROOMS_PLACEHOLDER;
  return rooms.map((r) => `- **${r.name === "general" ? "大厅" : `#${r.name}`}**：${r.purpose?.trim() || "（还没写用途）"}`).join("\n");
}
