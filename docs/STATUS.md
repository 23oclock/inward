# 开发进度

- 已完成 00–05（337017d）。自建服务新增 `/api/sync/v3`，以空间世代和 revision 拉取增量，兼容旧接口写入；v2 文件升级前保留 `.v2.bak`，回退前停服并备份最新 v3 文件，旧服务不能直接读取新格式。隔离后续改动后 `npm test` 73 项、`npm run build` 通过。
- 已微调计划，在 06 前插入 [05b 修复并发移动与同毫秒合并对账](RELIABILITY_ROADMAP.md)，提前解决双端演练发现的并发移动同一节点偶发父节点和排序不一致问题；同时明确 07 核心状态机直接落入 Kernel `SyncService`、12 补测 IndexedDB 大库写入、14 先补 E2E 冒烟测试。
- 后续未完成改动已存入 Git stash（`Inward after 05 - unfinished sync, storage and UI work`），目前保持原封不动，待按项择优复用。
