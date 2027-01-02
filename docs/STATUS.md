# 开发进度

- [RELIABILITY_ROADMAP.md](RELIABILITY_ROADMAP.md) **00–15（含 05b）已全部完成并勾选**。15 强化 `scripts/check-arch-boundaries.mjs`（禁止 core/kernel 引入 Node I/O 模块，并纳入 `apps/sync-server/src` 边界检查），同步更新 [AGENTS.md](../AGENTS.md)、[HANDOFF.md](HANDOFF.md) 与 [ARCHITECTURE_V3.md](ARCHITECTURE_V3.md)。
- 最终验证：`npm test` 119 项与 `npm run build`（`check:arch` 104 文件）全部通过；此前 06 已通过 `cargo test --locked` 原生 SQLite 事务回滚测试。未验证项：真实桌面/Android Tauri 安装包重启与浏览器视觉/IME 实操。
- 已完成 `v0.4.1` 版本升级与打包发布准备。
- Git stash `stash@{0}`（`Inward after 05 - unfinished sync, storage and UI work`）保持原封不动，确认无误后可由用户自行清理。
