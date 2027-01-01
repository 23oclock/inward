# 开发进度

- 已完成 00–12。12 在 `storage.ts` 扩展 `StorageChanges`，`TxEngine` 在防抖窗口内合并待写补丁（保留首次 `before` 与最终 `after`，首次写入仍走全量），`TauriSqliteStorageAdapter` 在非冷启动时仅消费变更 ID；`QueryService.getLinkedReferences` 与 `LinkedReferences.tsx` 接入 `DerivedIndexes` 反向链接索引，120 步随机操作验证增量索引与全量重建一致。
- 复测 `npm test` 99 项及 `npm run build` 全部通过。
- 下一项为 [13 复测与决策](RELIABILITY_ROADMAP.md)。`stash@{0}` 保持未动。
