# 开发进度

- 已完成 00–06。06 在 `packages/core/src/storage.ts` 扩展 `LocalSyncState` 与 `StorageAdapter`，在 `TxEngine` 复用 `TxRecord` 补丁维护带 `localVersion` 的本地待发队列与版本校验确认（`takeOutboxBatch`/`ackOutbox`），覆盖撤销/重做/可同步插件写入及硬删墓碑，并在 SQLite（`sync_state` 表 + Rust 单事务）与 IndexedDB（单事务写入 `primary_v2` + `sync_state_v1`）原子落盘。
- 复测 `npm test` 83 项、`npm run build`（`check:arch` 97 文件）及 `cargo test --locked`（Rust SQLite 事务回滚与重开）全部通过。未验证项：Tauri 桌面/Android 真机重启。
- 下一项为 [07 接入新协议](RELIABILITY_ROADMAP.md)。`stash@{0}`（`Inward after 05 - unfinished sync, storage and UI work`）保持未动，待按项择优复用。
