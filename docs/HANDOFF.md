# Inward v2 架构全景、模块地图与原生打包/同步指南

> 最后更新：2026-12-31（当前版本：`v0.3.2`）  
> 项目路径：`c:\Users\chuan\Desktop\inward`

## 1. 核心架构全景（v2）

### 1.1 核心引擎（`packages/core`，`@inward/core`）
- **统一节点数据模型**（`src/types.ts`）：`InwardDB v2` 收敛为 2 张表：`nodes`（页面、日记、标签 Supertag、独立/内嵌视图、大纲块、任务统一为 `InwardNode`）与 `propertyDefs`。
- **树图谱、GTD 与计时**（`src/engine.ts`）：节点拆分/合并/缩进/反缩进/上下移/跨页拖拽、一键提升节点为独立页面并保留原处引用（`promoteNodeToRoot`）、重命名同步重写 `[[链接]]` 与 `#标签`、GTD 六态与父子温和级联、统一软删除/恢复/彻底清理/清空回收站（保护今日日记）、空历史日记自动清理（`pruneEmptyPastJournals`，不污染回收站）、**分钟级计划与提醒计算（`computeReminderTimestamp`，需显式 `HH:mm`）**、**独立任务计时器与分段明细（`startNodeTimer` / `pauseNodeTimer` / `deleteNodeTimeLog` / `getNodeTimeBounds`）**。
- **多维表格与 Supertag 引擎**（`src/database.ts`）：7 种属性类型 CRUD、标签节点 `schemaPropertyIds` 模板继承与多重继承、统一 `queryTableRows`（Filter/Sort/Group）、任务内置字段（`$status` / `$priority` / `$scheduled` / `$deadline` / `$duration` / `$startedAt` / `$endedAt`）。
- **多端增量同步引擎**（`src/sync.ts`）：`mergeInwardDB`（节点/属性 LWW 合并 + 父子 `children` 列表对账）、`computeDeltaSince`、`applySyncDelta`，以及 `journal_init_*` 非空首节点跨端防丢失保护。
- **Logseq 兼容 Markdown**（`src/markdown.ts`）：页首与块下 `key:: value`、`SCHEDULED: <YYYY-MM-DD HH:mm>`、`DEADLINE:`、`priority::`、`reminder::`、`duration::`、`time-logs::`、`tags::`、`view-query::`、`id::` 双向导入导出。

### 1.2 自建同步服务端（`apps/sync-server`，`@inward/sync-server`）
- 零外部依赖 Node.js HTTP 服务（`src/server.ts`）：
  - `GET /api/health`：健康检查与鉴权探测；
  - `POST /api/sync`：支持多空间（`spaceId`）、可选 Bearer Token（`INWARD_SYNC_TOKEN`）、LWW 合并、原子写盘（`apps/sync-server/data/<spaceId>.json`）并返回增量 Delta。
- 环境变量：`INWARD_SYNC_PORT`（默认 `8787`）、`INWARD_SYNC_HOST`（默认 `0.0.0.0`）、`INWARD_SYNC_TOKEN`（可选密钥）。

### 1.3 客户端与原生壳（`apps/client`，`@inward/client`）
| 模块 | 路径 | 核心职责 |
| --- | --- | --- |
| 应用壳层与侧栏 | `src/App.tsx` | 左侧栏（搜索/日记 + 通用收藏 + 最近）、顶栏导航栈、自动同步调度、提醒轮询与 Android 闹钟同步 |
| 状态中心 | `src/store/useInwardStore.ts` | Zustand 状态、自适应存储（Tauri SQLite / Web IndexedDB）、撤销重做、任务计时与同步调度 |
| 通用表格引擎 UI | `ViewToolbar.tsx`, `DataTableView.tsx`, `PropertyCell.tsx`, `NodeViewSection.tsx`, `TagAggregationSection.tsx` | 筛选/排序/分组/列管理、暖纸张多维表格、独立列宽拖拽、Portal 防裁切原位编辑、`$duration`/`$startedAt`/`$endedAt` 实时显示 |
| 大纲与任务交互 | `BlockNode.tsx`, `LiveBlockEditor.tsx`, `RichInlineContent.tsx`, `TaskMetaPopover.tsx`, `TaskTimerBadge.tsx`, `ReminderBanner.tsx` | CM6 Live Preview 零跳动、LaTeX Suite 悬浮预览、中文 IME、组合式日期时间选框、单任务专注计时胶囊与分段明细、系统级/应用内提醒横幅 |
| 同步/回收站/更新 | `SyncModal.tsx`, `TrashModal.tsx`, `ExportModal.tsx`, `UpdateModal.tsx`, `SettingsMenu.tsx`, `DesktopWindowControls.tsx` | Inward 同步服 + WebDAV、回收站、Markdown/JSON 导出、GitHub + 局域网直连应用内更新、桌面无边框窗口控制与关闭进托盘 |
| 原生工具与通知 | `src/utils/nativeStorage.ts`, `src/utils/syncClient.ts`, `src/utils/taskReminders.ts`, `src/utils/appUpdater.ts` | Tauri 增量 SQLite、本地文件夹镜像、Tauri 原生 HTTP、跨端系统级通知（Windows Toast / Android AlarmManager） |
| Tauri v2 原生工程 | `src-tauri/` | 桌面端 `tauri-plugin-notification` + 系统托盘（`tray-icon`）；Android 端通过 `patch-android.mjs` 注入 `InwardAndroidBridge`、`QuickCaptureActivity` 与 `TaskReminderReceiver` |
| PWA 离线化 | `public/manifest.webmanifest`, `public/sw.js`, `public/icon.svg` | 手机/桌面浏览器「添加到主屏幕」与离线缓存 |

## 2. 运行、同步与打包速查

1. **Web + 局域网手机调试**：
   - `npm run dev` → PC `http://localhost:5173/`，手机 `http://<本机LAN_IP>:5173/`（支持添加到主屏幕 PWA）。
2. **启动多端同步服务**：
   - `INWARD_SYNC_TOKEN=你的密钥 npm run sync-server`（默认监听 `0.0.0.0:8787`），在客户端 `•••` → `多端同步` 填入 `http://<本机LAN_IP>:8787` 与密钥即可实现电脑与手机自动增量同步；也可配置坚果云 / Nextcloud WebDAV。
3. **打包 Windows 桌面端原生安装包（`vcvars64.bat`）**：
   - 先关闭正在运行的 `inward-client.exe`（避免占用导致 `os error 5`），再执行：
     `cmd /c 'call "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat" && npm run tauri:build'`
   - 产物：`apps/client/src-tauri/target/release/bundle/nsis/Inward_<version>_x64-setup.exe` 与 `bundle/msi/*.msi`。
4. **打包并正式签名 Android ARM64 APK（`inward-release.jks`）**：
   - 构建：`cmd /c 'call "C:\Program Files\Microsoft Visual Studio\2022\Community\VC\Auxiliary\Build\vcvars64.bat" && set "NDK_HOME=C:\Users\chuan\Android\Sdk\ndk\29.0.14206865" && npm run tauri:android:build --workspace=@inward/client -- --target aarch64'`
   - 对齐与签名：使用 Android SDK `build-tools` 中的 `zipalign -f -p 4` 与 `apksigner sign`（`C:\Users\chuan\.android\inward-release.jks`，alias `inward-release`，校验 SHA-256 指纹 `24af0a6dc738c17ff978a173fa01538290949cfde590cf9f9e99f2ba622a9b85`）输出至 `apps/client/src-tauri/gen/android/app/build/outputs/apk/universal/release/Inward-android-arm64.apk`。
   - **重要顺序**：`node apps/client/src-tauri/publish-lan-apk.mjs` **必须在所有 `npm run build` / `tauri:build` / `tauri:android:build` 完成后再执行**（因为 Vite 构建会清空 `apps/client/dist/`），最终生成 `apps/client/dist/inward-lan.apk` 供局域网 `5173` 预览服务直连更新。

## 3. 近期演进与已完成工作记录（`v0.2.6` → `v0.3.1`）

### `v0.2.6` – `v0.2.9`（移动端体验、桌面端打磨与更新通道）
- **桌面端交互打磨**：Vim 键盘模式自动隐藏鼠标光标且取消悬浮行圆点高亮；设置菜单新增快捷键展示与录制；全站统一宽屏显示开关；节点提升为独立页面后在原处保留 `[[页面]]` 引用；多维表格列宽独立拖拽互不影响；修复公式输入候选框光标跟随定位。
- **移动端重构与快捷记录**：可调对称页面边距与单行设置菜单；单击行折叠/展开、双击编辑、标题行 `org-cycle` 全局三态折叠；首页按日期卡片折叠与纵览、底部撤销删除提示条、吸顶返回顶部；Android 长按应用图标「快捷记录（`QuickCaptureActivity`）」直接弹窗录入并在回前台时自动入库。
- **应用内更新体系**：接入 GitHub Releases 自动检查更新（`UpdateModal.tsx`）+ 固定签名密钥 `inward-release.jks` + 局域网直连 APK 更新（`publish-lan-apk.mjs` + Android release 允许明文 HTTP 局域网通信）。
- **同步稳定性**：修复同步后今日日记多出空节点、`journal_init_*` 占位符被空墓碑覆盖或复活问题。

### `v0.3.0`（分钟级日程、提醒、空日期清理与首节点保护）
- **分钟级任务计划**：计划日期支持精确到分钟（`<YYYY-MM-DD HH:mm>`），逾期判断在存在具体时间时精确到分钟。
- **跨端任务提醒**：支持 `关 / 准时 / 5分 / 15分 / 30分 / 1时` 提前量（`reminder::`），桌面端与 Web 端 15 秒轮询 + `ReminderBanner` 横幅（查看 / 10分钟后 / 完成），Android 端接入 `AlarmManager` + `TaskReminderReceiver`。
- **自动清理空历史日期**：`pruneEmptyPastJournals` 在初始化与同步后静默清理无内容、无收藏、无反链的过去空日记（不进入回收站，今日日记受保护）。
- **手机首节点同步防丢**：非空 `journal_init_*` 节点在 LWW 合并中强制胜过空墓碑；新增子节点不再复用 `journal_init_*` ID。

### `v0.3.1`（任务计时器、分段明细、系统级原生通知与桌面托盘）
- **任务设置弹窗与显式时间规则**：弹窗加宽至 `284px` 消除提醒按钮换行；日期与时间合并为统一外框组合选框（左日期、右可选分钟）；无具体时间不触发隐式提醒，开启提醒时自动显式补全 `09:00` 并显示在时间框中。
- **独立任务计时器与分段明细**：新增独立的 `▶ 开始 / ⏸ 暂停` 计时开关（不新增任务状态，开始计时自动将活跃任务推进至 `DOING`「下一步」并自动暂停上一个计时中的任务，完成/取消时自动停表累加）；悬停未设日期的任务保持 `📅` 在左、`▶` 在右且常驻胶囊无前导空白；记录分段 `timeLogs`（支持在弹窗展开 `N段` 明细与单段删除，及 Markdown `duration::` / `time-logs::` 双向同步）；多维表格支持 `$duration`（耗时）、`$startedAt`（开始时间，精确到秒）、`$endedAt`（结束时间，计时中显示「进行中」）三列筛选/排序/显示。
- **系统级原生通知**：Windows 桌面端接入 `@tauri-apps/plugin-notification`（`tauri-plugin-notification` + `capabilities/desktop.json`）弹出原生 Windows Toast 通知；Android 端补充 `USE_EXACT_ALARM` / `SCHEDULE_EXACT_ALARM` / `RECEIVE_BOOT_COMPLETED`（重启自动恢复闹钟）与统一 `TaskReminderReceiver.showNotification` 高优先级系统通知。
- **桌面端系统托盘**：启用 Tauri `tray-icon`，点击右上角 `×`（或 `Alt+F4`）隐藏窗口到系统托盘保持后台提醒运行，左键托盘恢复窗口，右键托盘菜单提供「打开 Inward / 退出」。

### `v0.3.2`（Android 闹钟级提醒与一键电池白名单）
- **闹钟级唤醒**：Android 提醒从 `setExactAndAllowWhileIdle` 升级为系统最高优先级的 `AlarmManager.setAlarmClock`，通知渠道升级为 `inward_task_alarms_v2`（`USAGE_ALARM` 闹钟铃声通道 + `CATEGORY_ALARM` + 震动 + 勿扰穿透）。
- **一键后台保活**：申请 `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` 权限并在手机端 `•••` 菜单新增「后台提醒与保活」（实时显示 `已允许 / 去开启` 状态，点击直达电池优化白名单或应用详情页）。

## 4. v3 架构与可靠性演进（00–15 摘要）

### 4.1 Kernel 职责边界（`@inward/kernel`）
- **单写队列与增量补丁**（`txEngine.ts`）：统一串行化定时落盘（800ms）、`flushPersist` 与 `dispose` 关闭流程，防抖窗口内合并待写补丁并仅在首次写入后向存储层传递增量 `StorageChanges`；对正文编辑、属性/元数据更新及 `moveToTarget` 启用 `affectedNodeIds` 候选集 diff（支持 `verifyDiff` 全库对照）。
- **版本化同步与统一调度**（`services.ts`）：`SyncService` 持有 `/api/sync/v3` 完整状态机（按服务地址/空间/世代隔离游标、响应与最新本地状态合并并与待发确认原子落盘、并发请求合并、切换空间拒旧响应、世代重置双向全量对账）、3 秒防抖自动同步、指数退避重试与 `setPostSyncHook` 同步后清理。
- **跨节点命令与增量索引**（`services.ts`、`indexes.ts`）：`moveToTarget`、`pasteSubtrees`、`batchDelete`、`restoreNode` 收拢为单事务原子命令；`DerivedIndexes` 增量维护反链、标签、日记与分词索引并驱动 `getLinkedReferences`、`LinkedReferences.tsx`。

### 4.2 存储恢复与回滚流程
- **原生 SQLite**（`nativeStorage.ts` + `storage.rs`）：`commit_snapshot` 在单 SQLite 事务内原子提交 `nodes`、`property_defs`、`inward_meta ('initialized')` 与 `sync_state ('local')`，失败自动回滚并保留旧 `lastSaved` 与 `syncState`；首次迁移保留 IndexedDB 原件。
- **Web IndexedDB**（`indexedDbStorage.ts`）：单次 `readwrite` 事务原子写入 `primary_v2` 与 `sync_state_v1`，仅在 `tx.oncomplete` 后更新内存状态。
- **自建同步服务端**（`apps/sync-server/src/server.ts`）：按空间串行化锁、唯一临时文件 `fsync` + `rename` 原子替换、失败保留缓存与原文件；v2 升级前保留 `.v2.bak`。

### 4.3 同步协议兼容矩阵
| 客户端 / 服务端 | 协议路径 | 增量依据 | 游标与并发保护 | 备注 |
| --- | --- | --- | --- | --- |
| v3 客户端 ↔ v3 服务端 | `POST /api/sync/v3` | `LocalSyncState` 本地版本待发队列 + 服务端单调 `revision` | 空间 `generation` + `revision` 隔离；字段级 LWW + 对称全序平局裁决 | 推荐路径，支持服务端备份换代自动全量收敛 |
| 旧 v2 客户端 ↔ v3 服务端 | `POST /api/sync` | `since` 时间戳窗口 | 旧写入同样推进服务端 `revision`，兼容混用 | 仍受旧客户端墙钟时间窗口限制 |
| WebDAV 客户端 | `GET / PUT` 整文件 | 整库 `mergeInwardDB` | 无服务端锁/revision，独立按文件 LWW | 不套用自建服务端 v3 保证 |

### 4.4 性能复测结论（1 万 / 10 万节点）
- 详见 [RELIABILITY_BASELINE.md](RELIABILITY_BASELINE.md)：10 万节点下 SQLite 单节点保存 P95 从 138.65 ms 降至 **8.78 ms**（仅扫描 2 条），普通编辑 P50 从 166.12 ms 降至 **69.50 ms**（其中 52.32 ms / 75.3% 为 V8 10 万键字典浅复制）。1 万节点内编辑与 IndexedDB（序列化 P95 15.74 ms）均流畅；数万节点以上重度库优先推荐原生 SQLite。
