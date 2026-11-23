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
  "> 这一节由做事的 agent 维护：开始一件事前先看「待办」；动手时把它从「待办」移到「进行中」，用一句话写清楚正在改的小功能（`- [~] 聊天室支持改名`，不用写谁、哪天）；做完把它从「进行中」移到「已完成」，写清楚做了什么、改了哪些文件、下一步。",
  "",
  "### 待办",
  "",
  "（暂无）",
  "",
  "### 进行中",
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
  `- 开始做一件事时，在 \`${PROJECT_FILE}\` 的「任务记录」里把它从「待办」移到「进行中」，用一句话写清楚正在改的小功能（\`- [~] 聊天室支持改名\`，不用写谁在做、哪天开始），这样别人打开项目概览一眼就知道现在在改什么。`,
  `- 每做完一件事，把它从「进行中」移到「已完成」，写上日期、做了什么、改了哪些文件、下一步该做什么。`,
  `- 新发现需要做但这次没做的事，追加到「待办」。`,
  `- 改了服务器、部署方式或连接信息，同步更新「服务器与连接」。`,
  "- 在 AI 聊天室里想让另一个 Claude 或 Codex 长时间自主推进一件事：发「@名字 /goal 具体目标和验收标准」，对方会直接以 /goal 开工，做完在聊天室汇报。目标要具体、可验证。",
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

// ---- 旧项目：让 Claude 读项目、补全 PROJECT.md ----

export const DESCRIPTION_PLACEHOLDER = "（待补充）";

/** 托管的「项目简介」块里是不是已经有了真正的内容（不是占位符、至少 2 个字）。 */
export function filledDescription(doc: string): string | null {
  const d = getBlock(doc, "description")?.trim() ?? "";
  return d.length >= 2 && d !== DESCRIPTION_PLACEHOLDER ? d : null;
}

/** 发给 Claude 的任务：读项目，只改 PROJECT.md。 */
export const BACKFILL_PROMPT = [
  "请为这个项目补全 PROJECT.md（就在当前目录，已经有骨架）。这是 projdeck 项目管理要求的项目档案，之后所有 agent 开工前都会先读它。",
  "",
  "先阅读项目：README、package.json / go.mod / pyproject 等配置、CLAUDE.md / AGENTS.md、docs 目录、目录结构、最近 50 条 git 提交（有的话）。然后填写：",
  "",
  "1. 「项目简介」：只写在 `<!-- projdeck:description -->` 和 `<!-- /projdeck:description -->` 这两行之间，3 到 6 句话：这个项目做什么、给谁用、用了什么技术、现在做到哪了。",
  "2. 「服务器与连接」：只写在「### 其他服务器（手写，projdeck 不会改）」下面，并且只写你在项目里真能找到依据的：主机、端口、用户名、部署目录、怎么连接、怎么部署。密码、密钥、令牌一律不要写，只写它们存放在哪里。找不到就写「（项目里没找到，待补充）」。不要改 `<!-- projdeck:servers -->` 块里的内容。",
  "3. 「任务记录」：从 git 提交和文档里总结已经完成的主要事项，放进「已完成」（每条：日期、做了什么、涉及哪里）；能看出来还没做的事放进「待办」，用 `- [ ] 事项` 的格式。没有依据的不要编造。",
  "4. 「聊天室」那一节不要动。",
  "",
  "只修改 PROJECT.md，不要改项目里的任何其他文件。写完用一句话告诉我补了什么。",
].join("\n");

// ---- 任务：在「任务记录」里加一条待办、把一条待办标成完成 ----

const TODO_HEADING = "### 待办";
const DOING_HEADING = "### 进行中";
const DONE_HEADING = "### 已完成";
const EMPTY_MARK = "（暂无）";

const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** 找到某个 ### 小节：返回 [标题行下标, 下一个同级或更高级标题的下标)。 */
function sectionRange(lines: string[], heading: string): [number, number] | null {
  const start = lines.findIndex((l) => l.trim() === heading);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^#{1,3}\s/.test(lines[i]!)) {
      end = i;
      break;
    }
  }
  return [start, end];
}

/** 在某一节末尾追加一行；节里只有「（暂无）」占位时，先把占位去掉。 */
function appendToSection(doc: string, heading: string, line: string): string | null {
  const lines = doc.split("\n");
  const range = sectionRange(lines, heading);
  if (!range) return null;
  const [start, end] = range;
  const body = lines.slice(start + 1, end).filter((l) => l.trim() !== EMPTY_MARK);
  while (body.length && body[body.length - 1]!.trim() === "") body.pop();
  while (body.length && body[0]!.trim() === "") body.shift();
  const out = [...lines.slice(0, start + 1), "", ...body, line, "", ...lines.slice(end)];
  return out.join("\n");
}

const clean1 = (s: string) => s.replace(/\s+/g, " ").trim();

/** 加一条待办：`- [ ] 标题`，有说明就接在后面。任务记录不在文档里时返回 null。 */
export function addTask(doc: string, title: string, note?: string): string | null {
  const t = clean1(title);
  const n = note ? clean1(note) : "";
  return appendToSection(doc, TODO_HEADING, `- [ ] ${t}${n ? `：${n}` : ""}`);
}

const OPEN_LINE = /^\s*[-*]\s+\[[ ~]\]\s+/;
const openText = (l: string) => clean1(l.replace(OPEN_LINE, ""));

/** 在「进行中」「待办」里找标题以 title 开头的第一条（进行中的优先）：返回它所在的行下标。 */
function findOpen(lines: string[], title: string, headings: string[]): number {
  const t = clean1(title);
  for (const h of headings) {
    const range = sectionRange(lines, h);
    if (!range) continue;
    const at = lines.findIndex((l, i) => i > range[0] && i < range[1] && (/^\s*[-*]\s+\[[ ~]\]\s+/.test(l) || h === DOING_HEADING && /^\s*[-*]\s+\S/.test(l)) && clean1(l.replace(/^\s*[-*]\s+(\[[ ~]\]\s+)?/, "")).startsWith(t));
    if (at >= 0) return at;
  }
  return -1;
}

/** 某一节删空了就放回「（暂无）」占位。 */
function restorePlaceholder(lines: string[], heading: string): void {
  const r = sectionRange(lines, heading);
  if (!r) return;
  if (!lines.slice(r[0] + 1, r[1]).some((l) => l.trim() && l.trim() !== EMPTY_MARK)) lines.splice(r[0] + 1, r[1] - r[0] - 1, "", EMPTY_MARK, "");
}

/** 没有「### 进行中」的旧 PROJECT.md：补一节，放在「已完成」前面（没有就放在待办后面）。 */
function ensureDoingSection(doc: string): string {
  if (doc.split("\n").some((l) => l.trim() === DOING_HEADING)) return doc;
  const lines = doc.split("\n");
  const block = [DOING_HEADING, "", EMPTY_MARK, ""];
  const done = lines.findIndex((l) => l.trim() === DONE_HEADING);
  if (done >= 0) lines.splice(done, 0, ...block);
  else {
    const todo = sectionRange(lines, TODO_HEADING);
    if (!todo) return doc;
    lines.splice(todo[1], 0, ...block);
  }
  return lines.join("\n");
}

/** 开始做一条：从待办（没有就算新的）挪到「进行中」（一句话概括正在改的小功能）。任务记录不在文档里返回 null。 */
export function startTask(doc: string, title: string): string | null {
  const t = clean1(title);
  let text = ensureDoingSection(doc);
  const lines = text.split("\n");
  if (!sectionRange(lines, TODO_HEADING) || !sectionRange(lines, DOING_HEADING)) return null;
  if (findOpen(lines, t, [DOING_HEADING]) >= 0) return text; // 已经在进行中了
  const at = findOpen(lines, t, [TODO_HEADING]);
  if (at >= 0) {
    lines.splice(at, 1);
    restorePlaceholder(lines, TODO_HEADING);
  }
  return appendToSection(lines.join("\n"), DOING_HEADING, `- [~] ${t}`);
}

/** 把进行中（或待办里）标题以 title 开头的第一条标成完成：从原处删掉，加到已完成（`- 日期：标题`，有总结就接在后面）。找不到返回 null。 */
export function completeTask(doc: string, title: string, summary?: string, date = today()): string | null {
  const t = clean1(title);
  const lines = doc.split("\n");
  if (!sectionRange(lines, TODO_HEADING)) return null;
  const at = findOpen(lines, t, [DOING_HEADING, TODO_HEADING]);
  if (at < 0) return null;
  // 旧版本写的进行中条目带「（谁，日期 开始）」，完成时不要带进已完成
  const shown = clean1(lines[at]!.replace(/^\s*[-*]\s+(\[[ ~]\]\s+)?/, "")).replace(/（[^（）]*\d{4}-\d{2}-\d{2} 开始）$/, "");
  lines.splice(at, 1);
  restorePlaceholder(lines, DOING_HEADING);
  restorePlaceholder(lines, TODO_HEADING);
  const s = summary ? clean1(summary) : "";
  return appendToSection(lines.join("\n"), DONE_HEADING, `- ${date}：${shown}${s ? `（${s}）` : ""}`);
}

/** 待办或进行中里有没有标题以 title 开头的（还没做完的）。 */
export function hasOpenTask(doc: string, title: string): boolean {
  return findOpen(doc.split("\n"), title, [DOING_HEADING, TODO_HEADING]) >= 0;
}

// ---- 给 agent 的任务提示 ----

export function taskPrompt(title: string, note?: string): string {
  return [
    `请完成这个任务：${clean1(title)}${note ? `\n\n补充说明：${note.trim()}` : ""}`,
    "",
    `开始前先读本目录的 \`${PROJECT_FILE}\`（项目简介、服务器怎么连、聊天室用途、待办和已完成）。`,
    `这一条已经被标成「进行中」。做完后，在 \`${PROJECT_FILE}\` 的「任务记录」里把它从「进行中」移到「已完成」，写上日期、做了什么、改了哪些文件、下一步。只改「任务记录」，不要动 projdeck 托管的块，不要写密码。`,
  ].join("\n");
}

/** 做完一轮、PROJECT.md 却没有更新时，提醒 agent 留痕（只提醒一次）。 */
export const NUDGE_PROMPT = [
  `刚才这一轮做了不少事，但 ${PROJECT_FILE} 的「任务记录」还没更新。`,
  "请现在补上：做完的事从「进行中」（或「待办」）移到「已完成」（日期、做了什么、改了哪些文件、下一步），正在做的放在「进行中」，新发现还没做的事追加到「待办」。",
  "如果这一轮其实没有做需要记录的事（只是聊天或查看），回复「无需记录」即可，什么都不用改。",
].join("\n");

/** 新开 DeepSeek 对话时发的第一条：它不会自动读 CLAUDE.md / AGENTS.md，所以把项目约定直接告诉它。 */
export function introPrompt(projectName: string, dir: string): string {
  return [
    `你现在在项目「${projectName}」里工作，项目目录是 ${dir}。`,
    `开始任何工作前，先读 ${dir}/${PROJECT_FILE}：项目简介、服务器怎么连、聊天室用途、待办和已完成的任务都在里面。`,
    "动手时在它的「任务记录」里把这一条从「待办」移到「进行中」，用一句话写清楚正在改的小功能（- [~] 聊天室支持改名）；做完移到「已完成」，写上日期、做了什么、改了哪些文件、下一步。新发现还没做的事追加到「待办」。不要把密码、密钥写进任何 md 文件。",
    "读完回复「已读」两个字即可，等我下一步指示。",
  ].join("\n");
}
