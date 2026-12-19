# Inward — Agent Working Guide (`AGENTS.md`)

> 本文件供新对话或外部 AI 编程工具在接手 **Inward** 项目时自动加载。它记录了项目架构、已敲定的产品与交互规范（红线），以及关键工程约定。完整功能清单与后续路线图见 `docs/HANDOFF.md`。

## 1. 项目定位与技术栈

- **定位**：对标 Logseq 的**数据库优先 + Markdown 双向导入导出**大纲双链笔记软件，采用「共享纯 TS 核心引擎 + 桌面端/移动端分端 UI/UX 适配」架构。
- **Monorepo（npm workspaces）**：
  - `packages/core`（`@inward/core`）：纯 TypeScript 核心引擎，**严禁引入任何 UI/React/DOM 依赖**。负责数据模型、大纲树操作、行内/标题/任务语法解析、Markdown 双向转换、存储抽象层（当前 IndexedDB，预留 Tauri SQLite）。
  - `apps/client`（`@inward/client`）：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Zustand + CodeMirror 6 + KaTeX + Lucide。

## 2. 常用命令

```bash
npm run dev     # 启动开发服务器（端口 5173，支持局域网访问）
npm test        # 运行 @inward/core 单元测试（node --test，当前 12/12）
npm run build   # 全量 TypeScript 检查 + Vite 生产构建
```

## 3. 核心产品规范与设计红线（请勿随意推翻）

### 3.1 审美与界面极简原则
- **暖纸张极简风格**：主画布 `#fbfaf8`，左右侧边栏 `#f6f4f0` / `#f8f7f4`，滚动条默认透明静默、悬停时才柔和浮现（`scrollbar-gutter: stable`）。
- **无多余装饰与按钮**：
  - 选中行**不加**黄色外框；聚焦视图（Zoom）根节点样式与正文一致（不用大号字体，不加下划线）；块引用胶囊不加下划线。
  - 右侧边栏顶栏不放重复关闭按钮（由顶栏图标统一开关）。
  - 低频操作（撤销/重做、导入导出/备份、桌面/移动模拟切换、重置示例数据）统一收纳在右上角 `•••`（`SettingsMenu.tsx`）中；顶栏左侧为「侧栏开关 + 前进/后退导航栈」，右侧为「回日记主页 + 右侧栏开关 + `•••`」。
- **对齐与 Bullet Threading**：
  - 桌面端折叠箭头挂在左侧外边距（`-left-[18px]`），使节点圆点与页面标题严格左对齐（`Δx = 0px`）。
  - 缩进竖线对齐在圆点正下方，采用 Logseq Degrande 风格圆角 L 型连线（`rounded-bl-[9px]`）高亮「当前聚焦节点 → 所有祖先节点」路径；按 `Esc` 或点击页面空白区域时退出编辑/聚焦并取消高亮连线。

### 3.2 单一操作一致性与零跳动（Zero-Jump）
- **任何单一操作只产生预期内的单一变化**，严禁引发意外副作用或布局抖动：
  - 预览态 DOM（`BlockNode.tsx`）与编辑态（`LiveBlockEditor.tsx` 的 CodeMirror 6）必须**共用同一套 `.inward-*` CSS 类**（`index.css`），切换编辑态垂直跳动必须为 `0px`，且点击位置与落入光标位置完全一致。
  - 缩进/反缩进/上下移动/切换 TODO 时**保持光标相对位置不变**。
  - 反缩进（`outdentBlock`）当下方存在同级节点时，当前节点收编下方同级节点为自己的子节点；聚焦视图（Zoom）下的直接子节点**禁止反缩进**。
  - 折叠/展开节点不得引起无关元素抖动；编辑态仅光标重叠的语法 token 展开源码，其余 token 保持实时预览渲染。

### 3.3 统一语法与全站富文本渲染
- **统一 `[[...]]` 双链语法**：页面引用 `[[页面名]]` 与块引用 `[[uuid]]` 统一使用方括号（**不再使用或兼容 `((...))`**），均支持管道符别名 `[[目标|别名]]`。
- **Markdown 标题**：支持 `# ` 至 `###### ` 六级标题（`parseHeadingPrefix`），预览态与 CM6 编辑态共用 `.inward-h1` ~ `.inward-h6`；光标移至行首时浅灰显现 `# `，移开后自动隐藏；一至三级标题按行高同步微调圆点、折叠箭头及连线垂直居中。
- **全站富文本渲染**：正文、块引用预览、反向链接（来源页标题 + 正文 + 祖先面包屑）、聚焦视图面包屑、页面标题、左侧「最近」列表、右侧边栏标题、搜索结果、任务列表、`[[` 候选列表均通过 `RichInlineContent.tsx` 统一渲染 KaTeX 公式、Markdown 行内语法、标题去前缀与双链。

### 3.4 中文输入法（微信输入法 / WeType）优先体验
- 斜杠命令：支持 `/`、`／`、`、`（中文顿号）触发。
- 双链补全：支持 `[[` 与中文 `【【` 触发。
- 数学环境：支持英文 `$`（`$|$`、`$$|$$`）以及中文全角 `￥￥` → `$|$`、`￥￥￥` → `$$|$$`。
- **所有候选弹窗**（`[[` 引用、`/` 命令、`\` LaTeX 补全、`Ctrl+K` 搜索）均支持 `↑/↓` 以及 `Ctrl+P` / `Ctrl+N` 上下切换候选项。

### 3.5 LaTeX 数学公式与 LaTeX Suite 交互
- **悬浮预览**：编辑公式时 KaTeX 预览框悬浮在**当前编辑行上方**（`bottom-full mb-1.5`），暖纸张风格融入界面，不引起 `0px` 以上布局跳动。
- **命令补全与换行防冲突**：
  - 仅在单个非转义 `\` 后输入至少 1 个字母时弹出补全（`\\` 换行绝不误触发）。
  - LaTeX 补全**仅用 `Tab` 确认**，严禁用 `Enter` 劫持确认；块级公式 `$$...$$` 内按 `Enter` 插入换行而非拆分块。
- **Tab 跳转与自动补全**：支持 `Tab` 展开短缩写及跳出括号/花括号/环境/`$`，`Shift+Tab` 反向跳转；自动配对 `{}`、`()`、`[]` 与 `\{...\}`（**不要**为 `\[` / `\(` 自动配对）。

### 3.6 标准 GTD 任务工作流
- **六态流转**：`TODO`（收集箱）→ `DOING`（下一步）→ `WAITING`（等待中）→ `SOMEDAY`（将来也许）→ `DONE`（已完成），另有 `CANCELED`（已取消，保留 `CANCELED ` 前缀）。
- **任务视图（`TasksView.tsx`）6 个分类**：`收集箱 · 下一步 · 等待中 · 将来也许 · 已完成 · 已取消`（无独立「今日」或「日程」Tab）。
  - `下一步` 内部顶部显示「今日/逾期」，横线分割下方显示「后续」（未来计划 + 其他 `DOING`，去重）。
  - 为任务指定计划日期时，默认自动将 `TODO`/`SOMEDAY`/普通块流转为 `DOING`。
  - 快捷新建输入框固定在视图**底部**；点击任务文字进入该节点的**聚焦视图**；有子节点的任务支持原位展开子树（`<BlockNode>`）并显示进度徽章。
  - 任务状态/日期面板（`TaskMetaPopover.tsx`）保持紧凑（`228px`），节点视图与任务视图采用一致的行内紧跟触发方式，复选框与文字使用 SVG + `translateY(-2px)` 精确垂直居中对齐。
- **父子温和级联**：父任务标记 `DONE` 或 `CANCELED` 时，仅同步级联给仍处于活跃态的子任务，不破坏普通备注节点和已完成的子任务。

### 3.7 移动端交互适配
- 点击节点采取「两段式」：轻触先选中（不弹出软键盘），再次点击已选中节点进入编辑。
- 缩进在深度 `4` 处封顶并显示 `L5` 等层级徽章，支持左右滑动快捷缩进/反缩进。
- 底部触控工具栏（`MobileToolbar.tsx`）监听 `window.visualViewport`，贴合软键盘上方悬浮。

## 4. 关键工程备忘

- **性能约束**：`BlockNode` 使用 `React.memo` + 细粒度 Zustand selector（只订阅 `s.db.blocks[blockId]`）；更新块内容时保持 `db.pages` 引用不变，撤销快照 1s 合并，IndexedDB 写入 800ms 防抖。
- **CM6 与中文 IME 陷阱**：微信输入法提交 `￥` 走 `compositionend`，绕过 CM6 `inputHandler` 且可能先触发 `docChanged`（此时 `composing === true`）再触发无 `docChanged` 的 `compositionend`；因此转换逻辑同时挂在 `updateListener`（`!view.composing`）与 `compositionend` 事件中。
- **CM6 装饰优先级**：`inwardTheme` 不得在 `.cm-line` 上写死覆盖标题行高的 `lineHeight`，且 `buildLivePreviewDecorations` 排序必须包含 `a.deco.startSide - b.deco.startSide` 以保证 `Decoration.line` 位于同偏移行内装饰之前。
- **测试要求**：核心逻辑改动需在 `packages/core/src/engine.test.ts` 补测并通过 `npm test` 与 `npm run build`；涉及排版、光标或输入法交互改动需在真实浏览器中实测验证。
