# Inward v2 架构全景、模块地图与原生打包/同步指南

> 最后更新：2026-12-20  
> 项目路径：`c:\Users\chuan\Desktop\inward`

## 1. 核心架构全景（v2）

### 1.1 核心引擎（`packages/core`，`@inward/core`）
- **统一节点数据模型**（`src/types.ts`）：`InwardDB v2` 仅保留 3 张表：`nodes`（页面、日记、标签 Supertag、大纲块、任务统一为 `InwardNode`）、`propertyDefs`、`views`。
- **树图谱、GTD 与回收站**（`src/engine.ts`）：节点拆分/合并/缩进/反缩进/上下移/跨页拖拽、一键提升节点为独立页面（`promoteNodeToRoot`）、重命名同步重写 `[[链接]]` 与 `#标签`、GTD 六态与父子温和级联、统一软删除/恢复/彻底清理/清空回收站（保护今日日记）。
- **多维表格与 Supertag 引擎**（`src/database.ts`）：7 种属性类型 CRUD、标签节点 `schemaPropertyIds` 模板继承、`getAllViews` / `getFavoritedViews`、统一 `queryTableRows`（`roots`/`nodes`/`tasks`/`all` 作用域、多条件 Filter、多级 Sort、Group）及新建行自动继承筛选属性。
- **多端增量同步引擎**（`src/sync.ts`）：`mergeInwardDB`（节点/属性/视图 LWW 合并 + 父子 `children` 列表对账）、`computeDeltaSince`、`applySyncDelta`。
- **Logseq 兼容 Markdown**（`src/markdown.ts`）：页首 `tags::` / `key:: value` 与块下缩进 `key:: value`、`SCHEDULED:`、`DEADLINE:`、`priority::`、`id::` 双向导入导出。

### 1.2 自建同步服务端（`apps/sync-server`，`@inward/sync-server`）
- 零外部依赖 Node.js HTTP 服务（`src/server.ts`）：
  - `GET /api/health`：健康检查与鉴权探测；
  - `POST /api/sync`：支持多空间（`spaceId`）、可选 Bearer Token（`INWARD_SYNC_TOKEN`）、LWW 合并、原子写盘（`apps/sync-server/data/<spaceId>.json`）并返回增量 Delta。
- 环境变量：`INWARD_SYNC_PORT`（默认 `8787`）、`INWARD_SYNC_HOST`（默认 `0.0.0.0`）、`INWARD_SYNC_TOKEN`（可选密钥）。

### 1.3 客户端与原生壳（`apps/client`，`@inward/client`）
| 模块 | 路径 | 核心职责 |
| --- | --- | --- |
| 应用壳层与侧栏 | `src/App.tsx` | 左侧栏（搜索/日记/视图 + 收藏视图 + 最近页面）、顶栏导航栈、自动同步调度、移动端 4-Tab |
| 状态中心 | `src/store/useInwardStore.ts` | Zustand 状态、自适应存储（Tauri SQLite / Web IndexedDB）、撤销重做、同步触发与状态 |
| 统一视图工作区 | `src/components/AllPagesView.tsx` | 「视图」总览（新建/星标收藏/删除）+ 统一多维视图页（「任务」「所有页面」及自定义视图共用） |
| 通用表格引擎 UI | `ViewToolbar.tsx`, `DataTableView.tsx`, `PropertyCell.tsx` | 筛选/排序/分组/列管理、暖纸张多维表格、Portal 防裁切原位编辑、任务复选框与子大纲原位展开、移动端自动卡片 |
| 单页与属性 | `PageEditorView.tsx`, `NodePropertiesBar.tsx`, `TagAggregationSection.tsx`, `LinkedReferences.tsx` | 标题左侧悬停属性开关 + 暖纸张属性卡片、标签页自动聚合多维表、底部悬停浮现反向链接 |
| 大纲编辑器 | `BlockNode.tsx`, `LiveBlockEditor.tsx`, `RichInlineContent.tsx`, `MobileToolbar.tsx` | CM6 Live Preview 零跳动、LaTeX Suite、中文 IME、右键菜单（添加属性/提升为页面/删除）、块内轻属性胶囊 |
| 同步/回收站/导出 | `SyncModal.tsx`, `TrashModal.tsx`, `ExportModal.tsx`, `SettingsMenu.tsx` | Inward 同步服 + WebDAV 配置与测试、回收站恢复与清理、Markdown/JSON 导出及 Tauri 本地目录镜像 |
| 原生存储与同步 | `src/utils/nativeStorage.ts`, `src/utils/syncClient.ts` | Tauri 增量 SQLite 适配器、本地文件夹 Markdown 镜像、Tauri 原生 HTTP 防 CORS |
| Tauri v2 原生工程 | `src-tauri/` | Windows/macOS 桌面端与 Android/iOS 移动端原生壳（`sql`, `http`, `fs`, `dialog` 插件） |
| PWA 离线化 | `public/manifest.webmanifest`, `public/sw.js`, `public/icon.svg` | 手机/桌面浏览器「添加到主屏幕」与离线缓存 |

## 2. 运行、同步与打包速查

1. **Web + 局域网手机调试**：
   - `npm run dev` → PC `http://localhost:5173/`，手机 `http://<本机LAN_IP>:5173/`（支持添加到主屏幕 PWA）。
2. **启动多端同步服务**：
   - `INWARD_SYNC_TOKEN=你的密钥 npm run sync-server`（默认监听 `0.0.0.0:8787`），在客户端 `•••` → `多端同步` 填入 `http://<本机LAN_IP>:8787` 与密钥即可实现电脑与手机自动增量同步；也可直接配置坚果云 / Nextcloud WebDAV。
3. **打包原生桌面端（Windows / macOS / Linux）**：
   - `npm run tauri:build` → 生成可执行程序与安装包（`apps/client/src-tauri/target/release/bundle/`）。
4. **打包原生手机端（Android）**：
   - 首次初始化：`npm run tauri:android:init`（需 `ANDROID_HOME` 与 `NDK_HOME`）；
   - 构建 APK：`npm run tauri:android:build`（输出位于 `apps/client/src-tauri/gen/android/app/build/outputs/apk/`）。
