import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";

import type { SlashCommand } from "@projdeck/shared";

export type { SlashCommand };

const CLAUDE_BUILTIN: [string, string][] = [
  ["clear", "清空对话，开始新的上下文"],
  ["compact", "压缩对话，释放上下文空间"],
  ["context", "查看上下文用量"],
  ["cost", "查看本次会话花费"],
  ["usage", "查看用量和限额"],
  ["model", "切换模型"],
  ["effort", "调整思考强度"],
  ["resume", "恢复之前的对话"],
  ["rewind", "回退到之前的某一步"],
  ["goal", "设定一个要完成的目标，达成前不停止"],
  ["recap", "总结目前的进展"],
  ["init", "为项目生成 CLAUDE.md"],
  ["memory", "编辑记忆文件"],
  ["config", "打开设置"],
  ["permissions", "管理工具权限"],
  ["agents", "管理子智能体"],
  ["mcp", "管理 MCP 服务器"],
  ["hooks", "查看钩子配置"],
  ["status", "查看状态（版本、模型、账号）"],
  ["doctor", "检查安装是否正常"],
  ["review", "审查代码改动"],
  ["export", "导出对话"],
  ["add-dir", "添加工作目录"],
  ["help", "查看帮助"],
];

const CODEX_BUILTIN: [string, string][] = [
  ["new", "开始新对话"],
  ["compact", "压缩对话，释放上下文空间"],
  ["model", "切换模型和推理强度"],
  ["approvals", "切换审批模式"],
  ["status", "查看当前配置和用量"],
  ["diff", "查看 git 差异"],
  ["review", "审查当前改动"],
  ["resume", "恢复之前的对话"],
  ["init", "生成 AGENTS.md"],
  ["mention", "引用文件"],
  ["mcp", "查看 MCP 工具"],
  ["quit", "退出"],
];

/** 取文件开头 --- 之间的 frontmatter 里的某个字段；没有就返回 undefined。 */
function frontmatter(text: string, key: string): string | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return undefined;
  const line = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(m[1]!);
  return line?.[1]?.trim().replace(/^["']|["']$/g, "");
}

function firstLine(text: string): string {
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
  return (body.split("\n").find((l) => l.trim() && !l.startsWith("#")) ?? "").trim();
}

const short = (s: string) => (s.length > 120 ? `${s.slice(0, 118)}…` : s);

function read(file: string): string {
  try {
    return statSync(file).size > 200_000 ? "" : readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

/** commands/ 下的 .md 文件，子目录用冒号分隔（和 Claude Code 一致）。 */
function scanCommands(dir: string, source: SlashCommand["source"], prefix = ""): SlashCommand[] {
  const out: SlashCommand[] = [];
  const walk = (d: string) => {
    for (const f of listDir(d)) {
      const p = join(d, f);
      let isDir = false;
      try {
        isDir = statSync(p).isDirectory();
      } catch {
        continue;
      }
      if (isDir) walk(p);
      else if (f.endsWith(".md")) {
        const name = relative(dir, p).slice(0, -3).split(/[\\/]/).join(":");
        const text = read(p);
        out.push({ name: prefix + name, description: short(frontmatter(text, "description") ?? firstLine(text)), source });
      }
    }
  };
  walk(dir);
  return out;
}

/** skills/<名字>/SKILL.md */
function scanSkills(dir: string, prefix = ""): SlashCommand[] {
  const out: SlashCommand[] = [];
  for (const d of listDir(dir)) {
    const file = join(dir, d, "SKILL.md");
    if (!existsSync(file)) continue;
    const text = read(file);
    out.push({ name: prefix + (frontmatter(text, "name") ?? d), description: short(frontmatter(text, "description") ?? firstLine(text)), source: "技能" });
  }
  return out;
}

/** 已安装的插件目录（installed_plugins.json 有 v1 / v2 两种写法，都兼容）。 */
function pluginDirs(home: string): { name: string; dir: string }[] {
  const file = join(home, ".claude", "plugins", "installed_plugins.json");
  let data: { plugins?: Record<string, unknown> };
  try {
    data = JSON.parse(readFileSync(file, "utf8")) as typeof data;
  } catch {
    return [];
  }
  const out: { name: string; dir: string }[] = [];
  for (const [key, value] of Object.entries(data.plugins ?? {})) {
    const list = Array.isArray(value) ? value : [value];
    for (const v of list) {
      const dir = (v as { installPath?: string } | null)?.installPath;
      if (typeof dir === "string") out.push({ name: key.split("@")[0]!, dir });
    }
  }
  return out;
}

export function listSlashCommands(kind: string, cwd: string | undefined, home = homedir()): SlashCommand[] {
  if (kind === "codex") return CODEX_BUILTIN.map(([name, description]) => ({ name, description, source: "内置" }));
  if (kind !== "claude") return [];
  const all: SlashCommand[] = [];
  if (cwd) {
    all.push(...scanCommands(join(cwd, ".claude", "commands"), "项目"), ...scanSkills(join(cwd, ".claude", "skills")));
  }
  all.push(...scanCommands(join(home, ".claude", "commands"), "自定义"), ...scanSkills(join(home, ".claude", "skills")));
  for (const p of pluginDirs(home)) {
    all.push(...scanCommands(join(p.dir, "commands"), "插件", `${p.name}:`), ...scanSkills(join(p.dir, "skills"), `${p.name}:`));
  }
  all.push(...CLAUDE_BUILTIN.map(([name, description]) => ({ name, description, source: "内置" as const })));
  // 同名取先出现的（项目 > 自定义 > 插件 > 内置）
  const seen = new Set<string>();
  return all.filter((c) => !seen.has(c.name) && seen.add(c.name)).sort((a, b) => a.name.localeCompare(b.name));
}

