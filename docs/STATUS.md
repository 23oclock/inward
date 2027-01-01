# 开发进度

- 已完成 00–11。11 在 `TxEngine` 新增 `affectedNodeIds` 候选集差异计算（`diffNodesSubset`）与 `verifyDiff` 全库对照校验，覆盖单节点编辑/属性/元数据/折叠与 `moveToTarget` 子树移动（含跨页占位子节点与子树 `rootId` 改写），其余命令保留全量路径；同时 `NodeService` 统一透传 `PureCtx`。
- 复测 `npm test` 96 项及 `npm run build` 全部通过。
- 下一项为 [12 增量写入与查询](RELIABILITY_ROADMAP.md)。`stash@{0}` 保持未动。
