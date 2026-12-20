# Inward

对标 Logseq DB / Tana 的**数据库优先 + 统一节点图谱 + Markdown 双向导入导出**大纲双链笔记软件，采用「共享纯 TypeScript 核心引擎 + Tauri v2 原生桌面/移动客户端（SQLite）+ 自建/WebDAV 多端增量同步」架构。

## 核心特性

- **一切皆节点（Everything is a Node）**：页面、日记、大纲块、任务与标签（Supertag）统一存储在 `db.nodes` 中；任意节点可挂载自定义属性、一键提升为独立页面、Zoom 聚焦、钉选到右侧分屏对照，并支持统一软删除与回收站恢复。
- **统一视图与多维表格聚合**：
  - 「**任务**」「**所有页面**」与任意自定义视图统一由同一套多维表格引擎驱动，支持星标收藏到左侧栏、多条件筛选、多级排序、分组折叠、列显隐、单元格原位编辑以及任务子大纲原位展开；
  - **标签即节点（Supertag）**：为任意顶层节点配置模板属性后，所有带 `#该标签` 的页面与日记节点自动继承属性槽位并在标签页内自动生成聚合表格；重命名标签同步改写全库 `[[链接]]` 与 `#标签`。
- **零跳动实时预览与 LaTeX Suite**：CodeMirror 6 Live Preview 支持 Markdown 六级标题、行内样式、双链与 KaTeX 公式悬浮上方预览、160+ 命令 `Tab` 补全与智能跳出，完整适配中文输入法（`￥￥`/`￥￥￥`、`【【`、`、`）。
- **多端增量同步**：
  - 基于 LWW（Last-Write-Wins）+ 树父子列表对账的无冲突合并引擎（`@inward/core/src/sync.ts`）；
  - 内置零外部依赖的自建同步服务端（`apps/sync-server`）与标准 **WebDAV**（坚果云 / Nextcloud / NAS）双同步通道，支持自动防抖/定时/切回窗口增量同步。
- **原生桌面端 + 移动端 + PWA**：
  - Tauri v2 工程（`apps/client/src-tauri`）支持 Windows/macOS 桌面端与 Android/iOS 移动端，原生环境自动切换为增量 **SQLite** 存储并支持一键镜像导出本地 Markdown 文件夹；
  - 浏览器访问同时支持 PWA 离线缓存与「添加到主屏幕」。

## 项目结构

- `packages/core`（`@inward/core`）：纯 TypeScript 核心引擎（无 UI 依赖），包含统一节点模型、大纲树、多维表格查询、LWW 增量同步、语法解析、Markdown 双向转换与存储抽象。
- `apps/client`（`@inward/client`）：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Zustand + CodeMirror 6 + KaTeX + Tauri v2（`src-tauri/`）。
- `apps/sync-server`（`@inward/sync-server`）：轻量级多空间自建增量同步服务端（Bearer Token 鉴权 + 原子持久化）。
- `AGENTS.md`：项目开发规范与产品/交互设计红线。
- `docs/HANDOFF.md`：架构全景、模块地图与打包/同步部署指南。

## 常用命令

```bash
npm install                   # 安装依赖
npm run dev                   # 启动 Web 开发服务器（http://localhost:5173）
npm run sync-server           # 启动自建多端同步服务端（默认端口 8787）
npm test                      # 运行 @inward/core 与 @inward/sync-server 全量测试
npm run build                 # 全量 TypeScript 检查 + Vite 生产构建
npm run tauri:dev             # 启动 Tauri v2 桌面端开发模式
npm run tauri:build           # 编译打包桌面端原生安装包（Windows/macOS/Linux）
npm run tauri:android:init    # 初始化 Android 原生工程
npm run tauri:android:build   # 编译打包 Android APK / AAB
```
