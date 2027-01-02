# Inward 开发约定

## 按需读取

- 接续开发先读 [进度](docs/STATUS.md)，按编号在 [计划](docs/RELIABILITY_ROADMAP.md) 查本项和验收条件。明确的临时请求直接处理。
- 用 [模块索引](docs/MODULES.md) 和 rg 定位符号，局部读取。改动前必读 [规范](docs/PRODUCT_RULES.md) 相关节（3.1 界面、3.2 节点与编辑、3.3 输入、3.4 同步存储、3.5 移动、4 工程）。
- 架构决策查 [V3](docs/ARCHITECTURE_V3.md)，打包部署查 [交接](docs/HANDOFF.md)，性能基线与复测决策见 [基线](docs/RELIABILITY_BASELINE.md)。避免重复加载整份文档或无关日志。

## 红线

- 统一节点图谱，保留 Markdown 双向转换。Core 纯 TS，禁止 UI、React、DOM 依赖。Kernel 管事务与历史，客户端负责平台适配。
- 同步走 Core sync.ts 的 LWW 与父子对账，禁止整库覆盖。原生 SQLite，Web IndexedDB。
- 保持暖纸极简、零跳动、细粒度订阅、中文输入法和移动端交互。

## 执行与交接

- 默认一次一项，改动限于任务范围。核心逻辑改动在 packages/core/src/engine.test.ts 和 apps/sync-server/src/server.test.ts 补测。代码任务运行 npm test（含边界检查、core、kernel、sync-server、客户端集成、UI 交互与灰度演练）和 npm run build，原生改动另验原生路径。
- 成功只报摘要，失败定位相关日志。验收通过再勾选计划，同步更新 STATUS.md（500 字内），入口变化更新模块索引。简报结果、未验证项与下一步，不重复贴代码。
