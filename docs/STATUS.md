# 开发进度

- 已完成 00–05 及 [05b 修复并发移动与同毫秒合并对账](RELIABILITY_ROADMAP.md)。`packages/core/src/sync.ts` 已实现与参数顺序无关的对称全序平局裁决（忽略本地 `collapsed`）、字段级 LWW 全同步字段差异检测、确定性父子追加排序、存活子树 `rootId` 对齐与成环防护，并发移动同一节点偶发父节点和排序不一致问题已解决。
- 复测 `npm test` 79 项（架构边界 6、core 40、kernel 17、sync-server 7、clientIntegration 9）及 `npm run build` 全部通过。
- 下一项为 [06 本地待发队列](RELIABILITY_ROADMAP.md)。后续未完成改动仍在 Git stash（`Inward after 05 - unfinished sync, storage and UI work`），目前保持原封不动，待按项择优复用。
