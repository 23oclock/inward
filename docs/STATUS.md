# 开发进度

- 已完成 00–13。13 在 `scripts/reliability-baseline.mjs` 补充 `shallowCopy` 与 `idbSerialize` 并复测 1 万/10 万节点：10 万节点下 SQLite 单节点保存 P95 由 138.65 ms 降至 8.78 ms（仅扫描 2 条），普通编辑 P50 由 166.12 ms 降至 69.50 ms（其中 52.32 ms / 75.3% 来自 V8 10 万键字典浅复制）；无 >10% 回退。决策：1 万节点内编辑与 IndexedDB 均流畅，暂不引入分片/持久化数据结构；数万节点以上重度库优先推荐原生 SQLite。
- 复测 `npm test` 99 项及 `npm run build` 全部通过。
- 下一项为 [14 拆分高频交互](RELIABILITY_ROADMAP.md)。`stash@{0}` 保持未动。
