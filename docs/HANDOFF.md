# Inward 项目阶段性交接文档与演进路线图

> 最后更新：2026-12-20  
> 项目路径：`C:\Users\chuan\.gemini\antigravity\scratch\inward`

## 1. 已完成功能全景

### 1.1 核心引擎（`packages/core`，`@inward/core`）
- **数据模型**（`src/types.ts`）：UUID 块模型、软删除（`deletedAt`）、双向引用索引（`refs` / `blockRefs` / `tags`）、任务元数据（`scheduled` / `deadline` / `priority` / `completedAt`）、统一行内 Token 模型（含 `rawStart` / `contentStart` / `rawEnd` 精确偏移映射）。
- **大纲树与图谱引擎**（`src/engine.ts`）：
  - 节点拆分、向前合并、缩进、反缩进（收编下方同级节点 + 保护 Zoom 根直接子节点）、上下移、拖拽排序（`before`/`after`/`inside`，含防成环与跨页移动）、折叠/展开、删除、新增子节点。
  - 页面重命名（全局自动重写所有块中的 `[[旧标题]]` 与 `[[旧标题|别名]]`）。
  - 反向链接查询（含祖先路径）、块引用查询、全局搜索、GTD 分桶与子任务进度统计、父子任务温和级联。
- **语法解析器**（`src/parser.ts`）：
  - 统一 `[[页面名]]` / `[[uuid]]` 及 `[[目标|别名]]` 解析。
  - Markdown 六级标题 `parseHeadingPrefix`（`# ` ~ `###### `，不误伤 `#标签`）。
  - 行内与块级公式（`$...$` / `$$...$$`，安全忽略货币如 `\$100`）、粗体、斜体、删除线、行内代码、`#标签`。
  - GTD 六态前缀解析与状态流转（`TODO` / `DOING` / `WAITING` / `SOMEDAY` / `DONE` / `CANCELED`）。
- **Markdown 与持久化**（`src/markdown.ts`, `src/storage.ts`, `src/seed.ts`）：
  - Logseq 兼容 Markdown 双向导入导出（支持 `id::`、`SCHEDULED:`、`DEADLINE:`、`priority::`）。
  - `StorageAdapter` 接口 + `IndexedDBStorageAdapter`（降级 `localStorage`）。
  - 完整单元测试套件（`src/engine.test.ts`，12/12 通过）。

### 1.2 客户端应用（`apps/client`，`@inward/client`）
| 模块 | 文件路径 | 核心职责 |
| --- | --- | --- |
| 应用壳层与导航 | `src/App.tsx` | 桌面折叠左侧栏 + 顶栏（前进/后退导航栈、主页、右侧栏开关、`•••`）、移动端 4-Tab 底部导航、全局快捷键（`Ctrl+K` / `Ctrl+Z` / `Alt+←→` / `Esc`）、空白处点击取消聚焦 |
| 状态中心 | `src/store/useInwardStore.ts` | Zustand 状态管理、800ms IndexedDB 防抖持久化、1s 合并撤销/重做栈、浏览导航栈、`activeAncestorIds` 连线追踪、右键/拖拽状态、JSON 恢复 |
| 页面与聚焦视图 | `src/components/PageEditorView.tsx` | 极简平铺日记流、可编辑页面主标题、Zoom 聚焦视图（面包屑 + 正文样式根节点）、所有页面列表、任务视图路由 |
| 大纲节点 | `src/components/BlockNode.tsx` | `React.memo` 细粒度渲染、Degrande 圆角 L 型 Bullet Threading、桌面拖拽排序、标题与圆点对齐、`[[`/`【【` 与 `/`/`／`/`、` 补全、移动端两段式点击与手势缩进 |
| 实时预览编辑器 | `src/components/LiveBlockEditor.tsx` | 按需挂载 CodeMirror 6 Live Preview、悬浮上方 KaTeX 预览、LaTeX Suite 补全与 Tab 跳转、微信输入法 `￥￥`/`￥￥￥` 数学触发、`\{` 自动配对、Markdown 标题实时预览 |
| 公共富文本渲染 | `src/components/RichInlineContent.tsx` | React 组件 + HTML 字符串双模式渲染器，覆盖块引用、反链、面包屑、页面标题、侧边栏、任务标题、搜索结果、双链内嵌公式 |
| LaTeX 引擎 | `src/utils/latexSuite.ts`, `src/utils/katexRender.ts` | 160+ LaTeX 常用命令目录、带缓存的 KaTeX 渲染器、公式区间识别、Tab 缩写展开与智能跳出 |
| GTD 任务系统 | `src/components/TasksView.tsx`, `src/components/TaskMetaPopover.tsx` | 6 Tab 标准 GTD 工作流、今日/后续分割、底部快速收集栏、紧凑元数据浮层、原位展开子任务树与进度徽章 |
| 反向链接 | `src/components/LinkedReferences.tsx` | 紧凑缩进式反链分组、可交互复选框与双链、全富文本祖先面包屑与来源标题 |
| 右侧对照边栏 | `src/components/RightSidebar.tsx` | 桌面全高分屏对照 / 移动端抽屉、Shift+点击双链或圆点钉选 |
| 移动端工具栏 | `src/components/MobileToolbar.tsx` | 贴合软键盘的 44×44 纯图标触控操作条 |
| 搜索/导出/设置 | `SearchModal.tsx`, `ExportModal.tsx`, `SettingsMenu.tsx` | 全局检索与建页、Markdown 导出/导入 + JSON 全量备份还原、低频设置收纳 |

## 2. 环境与联调备忘

- **本地开发与手机局域网调试**：
  - 电脑运行 `npm run dev` 后，PC 访问 `http://localhost:5173/`，同 WiFi 下手机访问 `http://<本机LAN_IP>:5173/`。
  - Windows 防火墙需放行 5173 端口入站（已配置 `Inward Vite 5173` 规则）；若手机偶发无法连接，先从电脑 `ping <手机IP>` 刷新局域网 ARP 表。

## 3. 后续推荐演进路线图（Next Milestones）

1. **桌面端 + 移动端原生打包（Tauri v2）**
   - 用 Tauri v2 将 `apps/client` 打包为 Windows/macOS 桌面应用及 Android/iOS 移动端应用。
   - 新增基于 SQLite 的 `StorageAdapter` 实现，无缝替换当前的 IndexedDB（核心引擎零改动）。
2. **本地文件系统镜像 & 多端同步**
   - 利用 `@inward/core` 的 UUID + `updatedAt` + `deletedAt` 软删除设计，实现增量同步（WebDAV / S3 / Git / 自建 Sync Server）或本地 Markdown 文件夹双向实时同步。
3. **多媒体与富内容扩展**
   - 剪贴板粘贴图片 / 附件存储、代码块（语法高亮 + 语言选择）、引用块（`> `）、表格、属性键值对（Logseq 风格 `key:: value`）与简单查询视图。
4. **检索与图谱增强**
   - 全文索引优化（支持中文分词 / 拼音首字母检索）、局部关系图谱视图、快捷键自定义与深色主题切换。
