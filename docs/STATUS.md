# 开发进度

- 已完成 00–10。10 将跨节点移动子树（`moveToTarget` 返回焦点信息）、子树粘贴（`pasteSubtrees`）、混合批量删除（`trash.batchDelete`，单事务跳过受保护根节点）与回收站恢复（`trash.restoreNode` 返回 `isRoot`）收拢进 Kernel 服务，Zustand `documentActionsSlice.ts` 与 `selectionSlice.ts` 仅负责焦点、选区与提示；同步修复 `buildTxOptions` 默认 `triggerSync: true`。
- 复测 `npm test` 95 项及 `npm run build` 全部通过。
- 下一项为 [11 缩小差异计算范围](RELIABILITY_ROADMAP.md)。`stash@{0}` 保持未动。
