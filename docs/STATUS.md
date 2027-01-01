# 开发进度

- 已完成 00–08。08 新增 `scripts/sync-rollout.test.mjs` 并纳入 `npm test`，演练双 Kernel + 自建服务端全流程：离线编辑/删除、v2/v3 混用、并发移动、备份恢复更换世代全量收敛、幂等再同步与暂停 v3 回退保留待发队列（`revision` 保持小整数不转时间戳）。说明：WebDAV 同步仍采用整文件 LWW 合并，不直接套用自建服务端 v3 的 revision 保证。
- 复测 `npm test` 89 项及 `npm run build` 全部通过。
- 下一项为 [09 统一同步调度](RELIABILITY_ROADMAP.md)。`stash@{0}` 保持未动。
