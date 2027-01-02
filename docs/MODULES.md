# Inward 模块索引

路径相对各节所列目录。用 rg -n "符号" 结合目录查调用点。开发用 npm run dev，同步服务用 npm run sync-server。

## Core · packages/core/src

| 功能 | 入口 |
|---|---|
| 模型与存储接口 | types.ts、storage.ts 的 StorageAdapter / LocalSyncState / OutboxEntry / StorageChanges |
| 正文与大纲 | domains/node/root.ts 的 updateNodeContent、domains/tree/outline.ts |
| 引用、搜索、回收站 | domains/graph/ 下的 refs.ts、search.ts、trash.ts |
| 属性、标签、视图 | domains/schema/properties.ts、domains/schema/tags.ts、domains/query/viewEngine.ts |
| 任务与计时 | domains/task/gtd.ts、domains/task/timer.ts |
| 语法与导入导出 | parser.ts、markdown.ts |
| 同步 | sync.ts 的 computeDeltaSince、applySyncDelta、mergeInwardDB |

## Kernel · packages/kernel/src

| 功能 | 入口 |
|---|---|
| 初始化与服务 | kernel.ts 的 createInwardKernel、services.ts（含 TreeService.pasteSubtrees / TrashService.batchDelete 及 SyncService） |
| 事务、撤销、保存 | txEngine.ts 的 schedulePersist、flushPersist → writeSnapshot → StorageAdapter.save（含 LocalSyncState 待发队列），客户端 useInwardStore.ts 的 flushLocalChanges 处理重试，监听 persist:error、persist:saved |
| 变更与索引 | types.ts 的 TxRecord → indexes.ts 的 DerivedIndexes.applyPatches |
| 命令与插件 | commands.ts、plugins.ts、extensions.ts、eventBus.ts |
| 时钟与迁移 | hlc.ts、migrations.ts |

## 客户端 · apps/client/src

| 功能 | 入口 |
|---|---|
| 启动与订阅 | App.tsx、kernel/clientKernel.ts、store/useInwardStore.ts |
| 编辑、选择、导航 | store/slices/ 下的 documentActionsSlice.ts、selectionSlice.ts、navigationSlice.ts |
| 同步 | store/slices/syncSlice.ts 的 syncNow（薄转发）→ kernel/clientKernel.ts 的 createClientSyncTransport → utils/syncClient.ts 的 exchangeSync（v3）与 executeSync（WebDAV） |
| 存储 | utils/nativeStorage.ts 的 TauriSqliteStorageAdapter（增量 StorageChanges）→ ../src-tauri/src/storage.rs 的 commit_snapshot（含 sync_state）；adapters/indexedDbStorage.ts 的 readSnapshot 用于首次迁移与 sync_state_v1 |
| 页面与块 | components/ 下的 PageEditorView.tsx、BlockNode.tsx（及 blockNodeDrag / blockNodeGestures / blockNodeClipboard / blockNodeInteractionLogic）、LiveBlockEditor.tsx（及 liveBlockEditorCompletion）、blockClipboardEvents.ts、RichInlineContent.tsx |
| 数学输入 | utils/latexSuite.ts、plugins/builtin/latexSuitePlugin.ts |
| 视图与属性 | components/ 下的 DataTableView.tsx、ViewToolbar.tsx、PropertyCell.tsx、TaskMetaPopover.tsx |
| 移动与设置 | components/ 下的 MobileToolbar.tsx、MobileChatComposer.tsx、SettingsMenu.tsx |

## 服务端与测试 · 仓库根目录

- 性能复测用 `node scripts/reliability-baseline.mjs`，口径和结果见 [01 基线](RELIABILITY_BASELINE.md)。

- apps/sync-server/src/server.ts 的 createSyncServer 处理 /api/sync，调用 Core 合并与增量计算。
- 测试入口包括 packages/core/src/engine.test.ts、packages/core/src/sync.test.ts、packages/kernel/src/kernel.test.ts、apps/sync-server/src/server.test.ts、apps/client/src/kernel/clientIntegration.test.ts。
- 边界检查用 npm run check:arch。桌面及安卓打包分别用 npm run tauri:build 和 npm run tauri:android:build。
