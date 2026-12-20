# Inward — Agent Working Guide (`AGENTS.md`)

> 本文件供新对话或外部 AI 编程工具在接手 **Inward** 项目时自动加载。它记录了 Inward v2 架构、已敲定的产品与交互规范（红线），以及关键工程约定。完整模块地图与原生打包/同步指南见 `docs/HANDOFF.md`。

## 1. 项目定位与技术栈

- **定位**：对标 Logseq DB / Tana 的**数据库优先 + 统一节点图谱 + Markdown 双向导入导出**大纲双链笔记软件，采用「共享纯 TS 核心引擎 + 桌面端/移动端分端 UI/UX 适配 + Tauri v2 原生（SQLite）+ 多端增量同步」架构。
- **Monorepo（npm workspaces）**：
  - `packages/core`（`@inward/core`）：纯 TypeScript 核心引擎，**严禁引入任何 UI/React/DOM 依赖**。负责统一 `InwardNode` 数据模型、大纲树操作、多维表格查询与 Supertag 继承（`database.ts`）、LWW 多端增量同步合并（`sync.ts`）、语法解析（`parser.ts`）、Logseq 兼容 Markdown 双向转换（`markdown.ts`）与存储抽象。
  - `apps/client`（`@inward/client`）：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Zustand + CodeMirror 6 + KaTeX + Lucide + Tauri v2（`src-tauri/`，含增量 SQLite 与本地目录导出）+ PWA。
  - `apps/sync-server`（`@inward/sync-server`）：零外部依赖的 Node.js 多空间增量同步服务端（Bearer Token 鉴权、CORS、原子落盘）。

## 2. 常用命令

```bash
npm run dev                   # 启动开发服务器（端口 5173，支持局域网访问）
npm run sync-server           # 启动自建多端同步服务端（默认端口 8787）
npm test                      # 运行 @inward/core (15/15) + @inward/sync-server 单元测试
npm run build                 # 全量 TypeScript 检查 + Vite 生产构建
npm run tauri:build           # 构建 Tauri v2 桌面端原生应用
npm run tauri:android:build   # 构建 Tauri v2 Android APK
```

## 3. 核心产品规范与设计红线（请勿随意推翻）

### 3.1 审美与界面极简原则
- **暖纸张极简风格**：主画布 `#fbfaf8`，左右侧边栏 `#f6f4f0` / `#f8f7f4`，滚动条默认透明静默、悬停时才柔和浮现（`scrollbar-gutter: stable`）。
- **静默画布与按需浮现**：
  - 选中行**不加**黄色外框；聚焦视图（Zoom）根节点样式与正文一致；块引用胶囊不加下划线；右侧边栏顶栏不放重复关闭按钮。
  - 页面/聚焦节点属性默认完全隐藏（零占位），鼠标悬浮在标题（或聚焦根节点）上时在左侧外边距浮现属性开关，点击才展开暖纸张属性卡片；属性与多维表格的标签胶囊**不带 `#` 前缀**。
  - 反向链接默认折叠，桌面端静默隐形，鼠标悬浮至页面下方区域才柔和浮现。
  - 低频操作（撤销/重做、导入导出/本地镜像、多端同步、回收站、视图切换、重置示例）统一收纳在右上角 `•••`（`SettingsMenu.tsx`）。
- **对齐与 Bullet Threading**：
  - 桌面端折叠箭头挂在左侧外边距（`-left-[18px]`），节点圆点与页面标题严格左对齐（`Δx = 0px`）。
  - 缩进竖线对齐在圆点正下方，采用 Logseq Degrande 风格圆角 L 型连线（`rounded-bl-[9px]`）高亮聚焦路径；按 `Esc` 或点击页面空白区域退出编辑/聚焦并取消高亮连线。

### 3.2 统一节点图谱、视图节点与零跳动
- **一切皆节点（`db.nodes`）**：页面、日记、标签、**视图**均为 `InwardNode`（`InwardDB` 收敛为 `nodes` + `propertyDefs` 两张表），通过正交特征位区分（`journalDate` = 日记、`viewConfig` = 顶层独立视图或大纲内嵌实时视图、`schemaPropertyIds` = Supertag、`favorited` = 任意节点收藏）。重命名顶层节点同步改写全库 `[[旧标题]]`、`[[旧标题|别名]]` 与 `#旧标题`。
- **极简导航与通用收藏**：左侧栏主导航仅为「搜索 · 日记」，取消独立「视图」汇总页；下方「收藏」区支持星标收藏**任意类型的节点**（视图、页面、日记、标签、大纲子节点），与「最近」区同为无特殊图标的极简纯文字列表，默认收藏系统内置视图节点「任务」（筛选 `标签 包含 任务`，按状态分组）与「所有页面」（筛选 `标签 包含 页面`）。
- **三原子统一模型（节点 · 标签 · 属性）**：移除独立「数据源」行与 `$kind` 字段，系统内置标签（`任务 / 页面 / 节点 / 日记 / 视图 / 标签`）与用户自定义标签统一归入 `$tags` 筛选（正文与表格标签列保持静默不显示系统标签）；所有节点默认统一 `max-w-3xl` 宽度，并在右上角 `•••` 平等提供「宽屏显示」与可逆「视图表格」开关；表格列按筛选命中的 Supertag 模板与结果集相关性分组展示，避免多属性列爆炸，并提供可选「其他属性（`$props`）」汇总列。
- **零跳动与单操作一致性**：
  - 预览态（`BlockNode.tsx`）与编辑态（`LiveBlockEditor.tsx`）共用 `.inward-*` 样式，切换编辑态垂直跳动 `0px`；无自定义属性的普通块零额外 DOM。
  - 反缩进收编下方同级节点，聚焦视图直接子节点禁止反缩进；`mergeNodeWithPrev` 合并行不污染回收站；今日日记受保护不可删，历史日记与普通页面可删除并在回收站恢复。

### 3.3 统一语法、中文输入法与 LaTeX Suite
- 统一 `[[页面名]]` / `[[节点UUID]]` 与 `[[目标|别名]]`（不兼容 `((...))`）；支持 `# ` ~ `###### ` 六级标题；全站通过 `RichInlineContent.tsx` 统一渲染 KaTeX 与行内语法。
- 中文输入法（微信输入法）：`/`、`／`、`、` 触发斜杠命令；`[[`、`【【` 触发双链；`￥￥` → `$|$`、`￥￥￥` → `$$|$$`；所有候选弹窗支持 `↑/↓` 与 `Ctrl+P` / `Ctrl+N`。
- LaTeX 悬浮预览位于当前行上方；命令补全仅 `Tab` 确认，不劫持 `Enter`；自动配对 `{}`、`()`、`[]`、`\{...\}`（不配对 `\[` / `\(`）。

### 3.4 多端同步与原生存储
- 所有同步必须走 `@inward/core/src/sync.ts` 的 LWW 合并与父子列表对账，严禁整库粗暴覆盖。
- 原生 Tauri 环境自动启用增量 SQLite（`TauriSqliteStorageAdapter`）与原生 HTTP（绕过 WebDAV CORS），Web 环境自动使用 IndexedDB + PWA 离线缓存。

### 3.5 移动端适配
- 两段式点击（先选中不弹键盘，再点进入编辑）、缩进深度封顶（4 级显示 `L5`）、左右滑动缩进、`MobileToolbar` 贴合 `visualViewport`；多维表格在移动端自动降级为紧凑属性卡片/列表。

## 4. 工程备忘

- **性能约束**：`BlockNode` 使用 `React.memo` + 细粒度订阅 `s.db.nodes[blockId]`；撤销快照 1s 合并，持久化 800ms 防抖，自动同步 3s 防抖。
- **表格浮层防裁切**：`PropertyCell` 与 `TaskMetaPopover`（在表格中）通过 `createPortal(..., document.body)` + 视口坐标定位，避免被表格横向滚动容器裁切。
- **测试要求**：核心逻辑改动需在 `packages/core/src/engine.test.ts` 与 `apps/sync-server/src/server.test.ts` 补测并通过 `npm test` 与 `npm run build`。
