# 聊天室界面重做：方案与组件设计

范围：网页（`packages/web`）的 AI 聊天室页面，手机浏览器同一套响应式。手机 App（Flutter）的聊天室页 `chatroom_page.dart` 等网页版定稿后另开一单，照这份文档的组件和规则做。

**不动的东西**：和 agentchattr 通信的那部分（`/ws/chat` 的连接、事件处理、发送、房间增删改名、加 agent 的接口调用）行为一律不变，只是把它们搬进更清晰的文件里。不改 agentd。

## 1. 现在的问题（对着截图和代码说的）

1. **消息是一整面文字墙**：agent 的回复只有 28px 小头像加裸 Markdown，没有气泡，长回复（几十行）撑满屏幕，找不到谁说了哪句。和「对话」页（头像 + 名字 + 气泡 + 工具卡片）风格不一致。
2. **没有结构**：没有日期分隔，系统消息只是一行灰字，`@名字` 在正文里和普通文字一样，看不出在叫谁。
3. **看不出谁在干活**：代码里已经收到 `typing` 事件并存了 `typing` 状态，但界面上没有任何「正在回复…」的提示；在线的 agent 只是输入框上面一排小按钮。
4. **顶部太空也太挤**：标题是笼统的「AI 聊天室 · 开发」，看不到这个聊天室是干什么的（用途已经存在项目档案里），右上角两个带文字的按钮。
5. **没有消息操作**：不能复制一条消息，也不能点一下就 @ 某个 agent。
6. **输入框弱**：输入 `@` 没有候选，只能点上面的小按钮。
7. **空状态一句话**：「还没有消息」，没告诉用户可以干什么。

## 2. 设计原则

- 和「对话」页（`Bubbles.tsx`）同一套视觉语言：头像 28px、助手气泡 `bg-card` + `border`、左上角小圆角（4px，其余 16px）、用户气泡 `bg-secondary` 靠右。**只用现有主题变量和 Tailwind 类，不引入新颜色、新字体、新图标库**（图标用 lucide-react）。
- agent 名字颜色沿用 agentchattr 给的 `color`（现有行为），头像沿用 `AgentIcon`（认得出的 claude / codex / deepseek / agy）和首字母圆点（认不出的）。
- 信息层级：谁（头像、名字）> 说了什么（气泡）> 什么时候（小灰字）。
- 一屏看得到更多聊天：长消息默认折叠，系统消息缩成小药丸。
- 暗色优先（项目现在就是暗色），亮色下也不能难看，不写死颜色。
- 触屏（`@media (hover: none)`）上悬停才出现的东西一直显示。

## 3. 组件树和文件布局

`ChatRoomPage.tsx` 现在 617 行，ws 逻辑和界面混在一起。拆成：

```
packages/web/src/components/chatroom/
  ChatRoomPage.tsx        容器：ws 连接、状态、事件处理（逻辑原样搬，不改行为）。从 ../ChatRoomPage.tsx 移入
  RoomHeader.tsx          顶栏
  MemberList.tsx          成员（头像叠放 + 在线点；点开看详情）
  MessageList.tsx         滚动区：分组、日期分隔、回到底部、未读计数、空状态
  MessageBubble.tsx       AgentMessage / UserMessage / SystemNotice 三种消息
  MentionText.tsx         给正文里的 @名字 加高亮（包在 Markdown 外面处理）
  TypingIndicator.tsx     「xxx 正在回复…」三个点
  Composer.tsx            输入框 + @ 候选 + 在线成员快捷 @ + 发送
  AddAgentDialog.tsx      现有的「加一个 agent」对话框原样搬出来（含上一单做的「项目里的会话」范围）
packages/web/src/lib/chatMessages.ts      纯函数（见第 5 节）
packages/web/src/lib/chatMessages.test.ts 单元测试
```

旧路径 `components/ChatRoomPage.tsx` 要保留一个 `export { ChatRoomPage } from "./chatroom/ChatRoomPage.tsx"`，别处的 import 不用改。`ChatRoomList.tsx`（侧栏房间列表）这一单不动。

### 3.1 RoomHeader

```ts
{ room: string; roomLabel: string; purpose?: string; project?: { id: string; name: string };
  members: Member[]; status: "连接中" | "未连接" | "已连接"; wide: boolean;
  onBack: () => void; onNewAgent: () => void; onAttach: () => void; onOpenMembers: () => void }
```

- 左：返回（有所属项目返回项目的「聊天室」栏，现有行为不变）。
- 中：第一行房间名（`# 开发` 或「大厅」，加粗），第二行用途（`purpose`，一行截断，没写用途不显示这一行）。不再显示笼统的「AI 聊天室」。用途来自现有的 `useRoomPurposes()`。
- 右：`MemberList` 的头像叠放（最多 4 个，多的显示 `+N`，在线的右下角绿点），点它打开成员面板；然后一个「＋」菜单（DropdownMenu）里放「新建 AI」「拉取已有会话」。窄屏只显示图标，不显示文字。
- 连接失败时头部状态用红点加「未连接」，不要只改文字颜色。

### 3.2 MemberList

- 紧凑形式：头像叠放（`-space-x-2`，每个 24px，带 `ring-2 ring-background`）。
- 展开形式（Popover，手机上用底部 Dialog/Sheet，随便用现有的 ui 组件）：每个成员一行：头像、名字（agent 颜色）、状态（在线 / 离线 / 正在回复）、「@ 它」按钮（把 `@名字 ` 插进输入框）。离线的灰掉但仍然列出（历史消息里出现过的都要在）。
- 数据来自现有的 `agents`（在线）和 `known`（出现过的）。

### 3.3 MessageList / MessageBubble

分组规则（纯函数，第 5 节）：同一个人的连续消息、间隔 5 分钟内算一组，只有组的第一条显示头像、名字和时间；后面的消息气泡之间间距缩小（`mt-0.5`）。

三种消息：

- **AgentMessage**：左侧 28px 头像（组首显示，其余留空位）；组首上方一行：名字（agent 颜色，`font-semibold text-[13px]`）+ 时间（`text-[11px] text-muted-foreground`）。气泡：`bg-card border rounded-2xl rounded-tl-md px-3.5 py-2.5`，正文用现有 `Markdown` 组件（代码块自带复制按钮，上上单做的）。气泡右下外侧有悬停操作条：复制这条（`CopyButton`，上一单做的）、「@ 它」。
- **UserMessage**（网页、手机上的你）：右对齐，`bg-secondary rounded-2xl rounded-br-md`，`whitespace-pre-wrap`；时间在气泡下方右侧；悬停有复制。
- **SystemNotice**（`sender === "system"` 或 type 不是 chat/message）：居中的小药丸 `rounded-full bg-muted/60 px-3 py-0.5 text-xs text-muted-foreground`，不要整行灰字。

**长消息折叠**（只对 AgentMessage 和 UserMessage 的正文）：满足 `shouldCollapse(text)`（见第 5 节）时，默认只显示前约 12 行高（`max-h-72 overflow-hidden`），底部渐变遮罩（`bg-gradient-to-t from-card`），下面一个「展开全文」按钮，展开后变「收起」。用户自己展开过的消息，新消息进来重新渲染也别折回去（状态按消息 id 记）。折叠不能影响复制：复制的永远是全文。

**日期分隔**：不同的自然日之间插一条居中的分隔：今天 / 昨天 / `11月21日`（`formatDayLabel`，第 5 节）。注意消息里的 `time` 现在只有 `HH:MM`（`toMsg` 把日期截掉了）。要做日期分隔就得保留完整时间：`toMsg` 里新增一个可选字段 `ts`（完整 ISO 字符串或毫秒，取自服务端的 `time`）。没有日期信息的旧消息就不插分隔。这是 `toMsg` 唯一允许的改动。

**@ 高亮**：`MentionText` 把正文里属于在线或出现过的 agent 的 `@名字` 渲染成带 agent 颜色的小 chip（`rounded px-1 bg-[color]/15`），不是 agent 名字的 `@xxx` 保持原样。注意不要破坏代码块和行内代码里的内容（代码里的 `@` 不处理）。实现方式自己选（处理 Markdown 渲染出来的 HTML 文本节点，或渲染前做安全的占位替换），但必须保证 DOMPurify 的安全清理不被绕过。

**正在回复**：`TypingIndicator` 放在消息列表最后，显示头像加「xxx 正在回复…」和三个跳动的点（`animate-bounce` 错开延迟，尊重 `prefers-reduced-motion`）。数据来自现有的 `typing` 状态（先去读 ws 的 `typing` 和 `status` 事件到底给了什么，没有 agent 名字就显示「有 agent 正在回复…」）。typing 状态能自动清除，别卡在那里。

**回到底部**：保留现有按钮，右上角加未读数（用户滚离底部期间新来的消息数），点了归零。

**空状态**（`MessageList` 里）：居中图标 + 「这个聊天室还没有消息」+ 一行说明 + 在线成员的快捷 chip（点一下把 `@名字 ` 放进输入框）。没有任何 agent 在线时，改成提示「还没有 agent 在线」和「新建 AI」按钮。

### 3.4 Composer

```ts
{ value: string; onChange; onSend; members: Member[]; disabled: boolean; wide: boolean; inputRef }
```

- 输入框保持现有行为：电脑回车发送、Shift+回车换行，手机回车换行，输入法组字中的回车不算（现有代码里有，原样保留）。
- **@ 候选**：光标前输入 `@`（前面是行首或空白）时，在输入框上方弹出候选列表（在线 agent 在前，离线的灰显在后），随输入过滤；`↑↓` 选，`Enter` 或 `Tab` 确认，`Esc` 关闭，点击也行；确认后插入 `@名字 `。候选弹出时 Enter 不能发送消息。`role="listbox"`，选项 `role="option"`，`aria-activedescendant`。
- 候选解析是纯函数（第 5 节 `mentionQuery`），不要把光标逻辑写在组件里。
- 输入框上方原来那一排 `@名字` chip 保留，但只在没有输入 `@` 候选时显示，并且可以横向滚动。
- 发送按钮保持圆形；输入为空时禁用。

## 4. 样式和响应式

- 内容区 `max-w-3xl` 居中不变。窄屏（< 640px）气泡最大宽度占 `calc(100% - 36px)`，宽屏 AgentMessage 气泡最大 `max-w-[85%]`。
- 手机浏览器：触屏常显的操作条用更小的点击区域也要至少 28px；输入框底部要避开安全区（现有的 `env(safe-area-inset-bottom)` 保留）。
- 动画只用 CSS transition，时长不超过 150ms，并尊重 `prefers-reduced-motion`。

## 5. 纯函数（`lib/chatMessages.ts`，必须有单元测试）

```ts
groupMessages(msgs: Msg[], opts?: { gapMs?: number }): Group[]     // 同一发送者、间隔 ≤ 5 分钟、同类型 → 同组；system 单独成项
shouldCollapse(text: string): boolean                              // 超过 14 行，或超过 700 个字符（取并集）
formatDayLabel(ts: number, now?: number): string                   // 今天 / 昨天 / 11月21日 / 2025年12月3日（跨年带年）
dayKey(ts: number): string                                          // 用于判断两条消息是不是同一天（用本地时区）
mentionQuery(text: string, caret: number): { query: string; start: number } | null   // 光标前紧挨着的 @xxx；@ 前必须是行首或空白
applyMention(text: string, caret: number, name: string): { text: string; caret: number } // 把 @xxx 替换成 @name 加一个空格，光标移到空格后
filterMembers(members: Member[], query: string): Member[]          // 前缀匹配优先，在线优先，离线靠后；query 为空返回全部
splitMentions(text: string, names: string[]): Array<{ kind: "text" | "mention"; value: string }>  // 不处理代码块、行内代码里的 @
```

测试至少覆盖：分组的时间边界和发送者变化、system 消息不并组、折叠阈值的两个条件、日期标签（今天、昨天、同年、跨年、午夜边界）、`mentionQuery` 的各种光标位置（行首、空白后、单词中间的 @ 不触发、邮件地址 `a@b.com` 不触发）、中文名字、`applyMention` 的光标位置、`splitMentions` 跳过代码。

## 6. 验收

**命令**（都要真跑出来贴输出）
- `pnpm typecheck` 通过（看真实退出码，不要接 `| head`）。
- `pnpm test` 只允许已知的 `dsh 0.2` 失败；`chatMessages.test.ts` 的用例要被跑到。
- `pnpm e2e` 通过（任务 1 铺好的浏览器测试），并新增聊天室用例（见下）。

**聊天室的浏览器测试**：agentd 的 `PROJDECK_CHATROOM_URL` 可以指到一个测试用的假聊天服务。在 `packages/e2e` 里写一个假的 agentchattr（HTTP + `/ws`，按真实协议发 `history`、`settings`、`message`、`typing`、`status` 事件，协议先读 `ChatRoomPage.tsx` 的事件处理和 agentd 的 `ChatRoomRelay`），用例用它造：长消息、连续消息、跨天消息、system 消息、@ 提及。用例要断言：
1. 组首有名字和时间，组内后续消息没有；日期分隔出现在跨天处。
2. 超长消息默认折叠，点「展开全文」后完整，再点「收起」；复制按钮复制的是全文。
3. 正文里的 `@在线agent` 是 chip，代码块里的 `@xxx` 不是。
4. 输入 `@` 出候选，`↓` `Enter` 选中后输入框内容正确，且这次 Enter 没有发送消息。
5. `typing` 事件到来出现「正在回复」，事件结束消失。
6. 空聊天室显示空状态和快捷 chip。
7. 窄屏（420 宽）和宽屏（1400 宽）都跑，且页面没有横向滚动条、没有脚本错误。

**截图**：假数据下，宽屏 1400×900、平板 800×900、手机 420×860 各一张聊天室截图（有长消息、有 @、有 typing），发到交付报告里（给出文件路径）。我会亲自看图验收视觉，不是只看测试通过。

**不能退步**：房间切换、新建、改名、删除、加 agent（含「项目里的会话」范围）、暂停提示和「继续」、未读数、回到底部、发送，行为和现在一样。能自动测的写进 e2e，不能的在报告里写「未验证」。

## 7. 边界

不改 `packages/agentd`、`packages/mobile`、`ChatRoomList.tsx`、remote-ops；不新增依赖；不 push；不重启 `projdeck-agentd`；不读写 `~/.config/projdeck`；不改 agentchattr（`~/projects/agentchattr` 是用户自己的分支）。需要后端新增字段才能做的事，写进报告，别自己改后端。

## 8. 分三批交付，每批我验收后再做下一批

- **A 批：拆文件 + 纯函数。** 目录拆好，`ChatRoomPage` 行为不变（e2e 证明），`chatMessages.ts` 和测试写完。界面几乎没变化。
- **B 批：消息区。** `MessageList`、`MessageBubble`、折叠、日期分隔、@ 高亮、`TypingIndicator`、空状态、未读数。
- **C 批：顶栏和输入。** `RoomHeader`、`MemberList`、`Composer`（@ 候选）、「＋」菜单。最后做三种宽度的截图。

每批交付报告格式：改了哪些文件｜做了什么｜怎么测的（命令加输出）｜没验证的｜有疑问或风险的。做完在 #开发 @ 我，并在 PROJECT.md「任务记录」里留痕。
