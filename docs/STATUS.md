# 开发进度

- 已完成 00–14。14 从 `App.tsx`、`BlockNode.tsx`、`LiveBlockEditor.tsx` 抽出 6 个高频交互纯逻辑模块（`blockClipboardEvents`、`blockNodeClipboard`、`blockNodeDrag`、`blockNodeGestures`、`blockNodeInteractionLogic`、`liveBlockEditorCompletion`）及对应 18 项单元测试并纳入 `npm test`（含 LaTeX 补全、拖拽阈值、移动端双点击/滑动与剪贴板拦截回归）。
- 复测 `npm test` 117 项及 `npm run build`（`check:arch` 103 文件）全部通过。未验证项：真实浏览器 E2E/Playwright 视觉回归与 IME 实机交互。
- 下一项为 [15 固化边界](RELIABILITY_ROADMAP.md)。`stash@{0}` 保持未动。
