# Inward v3 架构设计蓝图：纯函数式无头微内核 + 插件化生态

近期实施顺序、验收条件与回退方案见 [可靠性与性能实施计划](RELIABILITY_ROADMAP.md)。

> **文档版本**：v3.1（已纳入对现有代码的设计评审结论）
> **范式**：「纯函数式内核 + 命令式外壳（Functional Core, Imperative Shell）」
> **中枢**：100% 零 UI 依赖的无头微内核 `@inward/kernel`；官方默认 UI、移动端 UI、功能插件及未来 AI 自动优化/重塑的界面，全部通过标准接口接入。

---

## 0. 现状诊断（重构动因与已识别问题）

以下问题均基于对现有代码的核查，是本次架构设计要解决的具体目标。每条问题在 §8 的问题清单中有编号（`P-xx` / `O-xx`），并对应到具体阶段。

### 0.1 结构性问题（高内聚、低耦合不达标）

| 编号 | 问题 | 证据 |
| :--- | :--- | :--- |
| P-01 | 巨石文件，职责过载 | `useInwardStore.ts` ~111 KB / 3426 行；`BlockNode.tsx` ~103 KB；`engine.ts` ~89 KB；`database.ts` ~75 KB；`App.tsx` ~65 KB |
| P-02 | core 平铺导出 136 个符号，领域边界模糊 | `engine.ts` + `database.ts` 混合了大纲、GTD、计时、回收站、Supertag、视图查询等 6+ 个领域 |
| P-03 | UI 组件绕过 store 接口直接读写状态 | 组件与 `App.tsx` 中共 **44 处** `useInwardStore.getState()` / `setState` 直接调用 |
| P-04 | 功能扩展全靠硬编码 | 斜杠命令、视图类型、属性类型、块微件、设置菜单均写死在组件中，无注册机制 |

### 0.2 正确性问题

| 编号 | 问题 | 证据 |
| :--- | :--- | :--- |
| P-05 | **快照式撤销与 LWW 同步语义冲突** | `commit()` 把整个 `db` 快照压入 `past`（`MAX_HISTORY = 60`），`undo()` 直接 `set({ db: prev })`；同步合并结果直接 `set({ db })` 不经过撤销栈 |
| P-06 | LWW 依赖设备墙钟 | `sync.ts` 以 `updatedAt`（`Date.now()`）比较新旧，设备时间偏差会导致新修改被旧修改覆盖 |
| P-07 | 节点级 LWW 粒度过粗 | 两台设备分别修改同一节点的不同字段（正文 / 排期），后同步方整节点覆盖另一方 |

**P-05 的两种后果**（根据代码路径推断，Phase 2 动工前先写测试确认）：
1. **撤销会抹掉同步进来的修改**：快照中没有其他设备同步来的内容，撤销后本地丢失这部分。
2. **撤销被同步静默覆盖**：撤销恢复的节点带旧时间戳，下次同步时服务器上的新版本胜出，撤销无声失效。

### 0.3 纯净性与工程护栏问题

| 编号 | 问题 | 证据 |
| :--- | :--- | :--- |
| P-08 | core 含 DOM 依赖，违反 `AGENTS.md` | `storage.ts` 中 `IndexedDBStorageAdapter` 直接使用 `indexedDB` / `localStorage` |
| P-09 | 编译器不拦截浏览器 API 误用 | `packages/core/tsconfig.json` 的 `lib` 为 `["ES2022", "DOM"]` |
| P-10 | core 存在隐式副作用，非纯函数 | 约 **54 处** `Date.now()` / `new Date()` / 随机数（engine 36、database 14、sync 2、markdown 1、seed 1） |
| P-11 | "今天"依赖运行环境 | `getTodayDateString()` 依赖本地时区与当前时间，影响今日日记保护与空日记清理 |
| P-12 | 无分层依赖约束 | 任何包可 import 任何模块，client 可直接调用 core 写操作 |
| P-13 | 客户端零自动化测试 | `apps/client` 无任何 `*.test.ts(x)`，`npm test` 仅覆盖 core 与 sync-server |
| P-14 | 数据格式版本硬编码 | `InwardDB.version` 固定为 `2`，无迁移管线 |

### 0.4 性能与扩展性隐患

| 编号 | 问题 |
| :--- | :--- |
| P-15 | 若按全量比对 `nodes` 引用来通知订阅者，10 万节点时每次按键为 O(n) |
| P-16 | 反向链接、标签索引、视图查询（`queryTableRows`）按需全量扫描，无增量索引 |

---

## 1. 核心设计原则

1. **纯函数式核心**
   * `@inward/core` 100% 引用透明：给定相同的 `(db, args, ctx)`，永远产出相同的 `nextDb`。
   * 时间、"今天"、ID 全部通过 `PureCtx` 显式注入，消除隐式副作用（解决 P-10、P-11）。
   * 坚持**结构共享**（只浅拷贝被修改的路径），保障 React `memo` 与细粒度订阅性能，禁止整库深拷贝。
   * 可失败操作返回 `OpResult`，不依赖 `throw`。
2. **薄命令式外壳**
   * `@inward/kernel` 是全系统唯一持有可变状态、执行副作用（落盘、同步、计时器、插件生命周期）的层。
   * 不在 TS 中引入重型 Monad（如 `fp-ts`），保持接口直观，对插件开发者与 AI 友好。
3. **护栏由编译器保证，而非靠自觉**
   * core 与 kernel 的 `tsconfig` 去掉 `DOM`；依赖方向由 lint 规则强制（解决 P-09、P-12）。
4. **状态归属判定原则**
   * **会同步到其他设备的状态 → kernel**（节点、属性定义、视图配置）。
   * **只属于当前窗口的状态 → client**（选区、光标、聚焦、弹窗、侧边栏、导航历史）。
5. **TS 做逻辑微内核，Rust 做原生底座**
   * 逻辑内核用 TypeScript，复用现有资产，避免 Web 端跨 WASM 边界的序列化开销，降低插件门槛。
   * Tauri Rust 层专注增量 SQLite、本地目录镜像、原生 HTTP，以及未来大规模全文索引（SQLite FTS5 / Tantivy）。
6. **UI 全外置且可编程**
   * kernel 零 React/DOM 依赖；官方暖纸张 UI 是"一等公民消费端"。
   * 通过 Theme Tokens、布局控制命令、强类型 UI 插槽与 Command-First 命令系统，支持插件/AI 自动修改与优化界面。
7. **守住产品红线**
   * 严格保留 `AGENTS.md` 的暖纸张审美、`0px` 垂直跳动、统一 `InwardNode` 图谱、LWW 增量同步、中文输入法与 LaTeX Suite、移动端两段式交互。
   * 不破坏 `InwardDB` v2 数据与现有同步服务端协议（格式升级必须走迁移管线）。

---

## 2. 目标架构分层

```mermaid
flowchart TB
    subgraph Consumers["消费端与插件层 (可替换 / 可扩展)"]
        DefaultUI["官方默认 UI (暖纸张大纲 / 多维表格 / 移动端)"]
        ExtPlugins["内置与第三方插件 (LaTeX Suite / Vim / GTD 计时 / Markdown IO)"]
        AIOrCLI["未来扩展端 (AI 生成式视图 / CLI / MCP Server)"]
    end

    subgraph ClientAdapters["客户端适配层 (@inward/client)"]
        Bridge["React 桥接 Hooks (useKernelNode / useSlot)"]
        UIState["UI 状态切片 (navigation / selection / ui)"]
        Adapters["平台适配器 (IndexedDBStorageAdapter / TauriSqliteStorageAdapter)"]
    end

    subgraph Kernel["无头微内核 (@inward/kernel) — 命令式外壳, lib 无 DOM"]
        Tx["TxEngine (Patch 事务 / 逆向补丁撤销 / 落盘与同步调度)"]
        Clock["HLC 混合逻辑时钟 + PureCtx 工厂"]
        Sub["订阅引擎 (按 patches 精确通知)"]
        Index["增量派生索引 (refs / tags / journals)"]
        Services["领域服务 (nodes / tree / schema / query / sync / trash)"]
        Cmd["CommandRegistry (Schema + when 条件)"]
        Ext["PluginHost & ExtensionRegistry (强类型插槽 / 权限 / Safe Mode)"]
        Mig["数据迁移管线 (migrations)"]
        Bus["Typed EventBus"]
    end

    subgraph Core["纯函数式核心 (@inward/core) — 100% 纯函数, lib 无 DOM"]
        D1["domains/node & tree"]
        D2["domains/schema & query"]
        D3["domains/graph & task"]
        D4["sync / markdown / parser / StorageAdapter 接口"]
    end

    DefaultUI --> Bridge
    Bridge --> Kernel
    UIState -->|"订阅 tx:applied / tx:undone"| Bus
    ExtPlugins -->|"activate(ctx)"| Ext
    AIOrCLI -->|"headless"| Kernel
    Adapters -->|"实现 StorageAdapter"| Tx
    Kernel --> Core
```

**依赖方向（由 lint 强制）**：`client → kernel → core`。client 只能从 core 导入**类型与只读纯函数**，禁止直接导入写操作函数；core 与 kernel 禁止导入任何 UI / DOM / 平台模块。

---

## 3. `@inward/core` 纯函数式核心设计

### 3.1 目录结构

```text
packages/core/src/
├── types.ts                  # InwardNode, PropertyDef, InwardDB 等核心模型
├── fp.ts                     # PureCtx, OpResult, DbTransform, pipeDb, defaultCtx
├── domains/
│   ├── node/
│   │   ├── predicates.ts     # isRootNode, isJournalNode, isViewNode, isTaskNode...
│   │   └── root.ts           # 页面/日记创建、重命名与全库双链改写
│   ├── tree/
│   │   └── outline.ts        # split, merge, indent, outdent, move, collapse, orgCycle
│   ├── graph/
│   │   ├── refs.ts           # 反向链接、引用图谱
│   │   ├── search.ts         # 全文检索、引用搜索
│   │   └── trash.ts          # 软删除、回收站恢复、子树剪贴板序列化
│   ├── schema/
│   │   ├── tags.ts           # Supertag 继承与循环检测
│   │   └── properties.ts     # PropertyDef 与节点属性读写
│   ├── query/
│   │   └── viewEngine.ts     # 多维视图配置、FilterRule 匹配、行构建
│   └── task/
│       ├── gtd.ts            # 任务状态流转、排期与子任务进度
│       └── timer.ts          # 时间块日志与提醒计算
├── parser.ts                 # 行内语法与双链解析
├── markdown.ts               # Logseq 兼容 Markdown 双向转换
├── sync.ts                   # LWW 增量合并与父子列表对账（纯函数，接收 ctx）
├── storage.ts                # 仅保留 StorageAdapter 接口 + MemoryStorageAdapter
└── seed.ts                   # 默认引导数据
```

> `IndexedDBStorageAdapter` 迁出至 `apps/client/src/adapters/indexedDbStorage.ts`（解决 P-08）。

### 3.2 纯函数式契约（`fp.ts`）

```ts
/** 显式注入的副作用来源，保证核心函数 100% 确定性 */
export interface PureCtx {
  /** 时间戳。由 kernel 的 HLC 生成，保证单调且跨设备可比 */
  readonly now: number;
  /** 本地时区下的 YYYY-MM-DD，用于今日日记保护与空日记清理 */
  readonly today: string;
  /** ID 生成器。测试中可替换为确定性序列 */
  readonly nextId: () => string;
}

/** 显式错误返回 */
export type OpResult<T = InwardDB> =
  | { ok: true; db: T }
  | { ok: false; code: string; message: string };

/** 可组合的状态变换 */
export type DbTransform = (db: InwardDB, ctx: PureCtx) => InwardDB;

export function pipeDb(initial: InwardDB, ctx: PureCtx, ...fns: DbTransform[]): InwardDB {
  return fns.reduce((acc, fn) => fn(acc, ctx), initial);
}

/** 过渡期默认上下文（取真实时钟），迁移完成后删除 */
export function defaultCtx(): PureCtx { /* Date.now() / getTodayDateString() / createId */ }
```

### 3.3 渐进纯化策略（避免一次性大改）

约 54 处隐式副作用分三步迁移，每步都保持测试全绿：

1. **加可选参数**：写操作函数签名增加末尾可选参数 `ctx: PureCtx = defaultCtx()`，内部用 `ctx.now` / `ctx.today` / `ctx.nextId()` 替换直接调用。现有调用方零改动。
2. **调用方显式传入**：测试使用固定时钟与固定 ID 序列；kernel 统一传入 HLC 生成的 ctx。
3. **改为必填并删除 `defaultCtx`**：全部调用方迁移完成后收紧签名。届时 `grep "Date.now\|new Date()\|Math.random" packages/core/src` 应只剩 `fp.ts` 之外零结果（测试文件除外）。

### 3.4 编译期护栏

```diff
// packages/core/tsconfig.json（packages/kernel 同理）
-    "lib": ["ES2022", "DOM"]
+    "lib": ["ES2022"]
```

另在根目录加入依赖边界检查（`dependency-cruiser` 或 ESLint `no-restricted-imports`），纳入 `npm run build`：
- `packages/core/**` 不得导入 `packages/kernel`、`apps/**`、`react`、`@tauri-apps/*`；
- `packages/kernel/**` 不得导入 `apps/**`、`react`、`@tauri-apps/*`；
- `apps/client/**` 只能从 `@inward/core` 导入类型与只读纯函数（白名单维护）。

---

## 4. `@inward/kernel` 无头微内核设计

新建 workspace 包 `packages/kernel`，把 `useInwardStore.ts` 中**会被同步的数据状态**及其调度（事务、撤销、落盘、同步）与插件宿主抽离至此。

### 4.1 核心接口

```ts
// packages/kernel/src/types.ts

export interface KernelInitOptions {
  storage: StorageAdapter;
  syncTransport?: SyncTransport;
  deviceId: string;             // HLC 使用
  plugins?: KernelPlugin[];
  safeMode?: boolean;           // 跳过所有非内置插件
  clock?: () => number;         // 测试注入
}

export interface InwardKernel {
  /** 生命周期 */
  init(options: KernelInitOptions): Promise<void>;
  dispose(): Promise<void>;

  /** 只读快照与订阅 */
  getDB(): InwardDB;
  getNode(id: string): InwardNode | undefined;
  subscribe(listener: (db: InwardDB, tx: TxRecord | null) => void): Unsubscribe;
  subscribeNode(nodeId: string, listener: (node: InwardNode | undefined) => void): Unsubscribe;

  /** 事务与撤销 */
  tx(
    label: string,
    fn: (db: InwardDB, ctx: PureCtx) => InwardDB | OpResult,
    options?: TxOptions,
  ): OpResult;
  undo(): UndoResult;
  redo(): UndoResult;
  canUndo(): boolean;
  canRedo(): boolean;

  /** 领域服务（内部封装 pure core + tx） */
  readonly nodes: NodeService;
  readonly tree: TreeService;
  readonly schema: SchemaService;
  readonly query: QueryService;   // 基于增量派生索引
  readonly sync: SyncService;
  readonly trash: TrashService;

  /** 事件、命令与插件 */
  readonly events: TypedEventBus<KernelEvents>;
  readonly commands: CommandRegistry;
  readonly extensions: ExtensionRegistry;
  readonly plugins: PluginManager;
}

export interface TxOptions {
  source?: 'user' | 'plugin' | 'ai' | 'sync';
  /** 同一 batchId 的事务合并为一条撤销记录（插件/AI 批量操作一键整批撤销） */
  batchId?: string;
  /** 是否进入撤销栈，默认 source !== 'sync' */
  recordHistory?: boolean;
  /** 是否触发自动同步，默认 true */
  triggerSync?: boolean;
  /** UI 的不透明元数据（如选区/光标），撤销重做时原样交还 */
  meta?: { before?: unknown; after?: unknown };
}
```

### 4.2 TxEngine：基于 Patch 的事务与撤销（解决 P-05）

**数据结构**：

```ts
export interface NodePatch {
  nodeId: string;
  before: InwardNode | undefined;   // 结构共享引用，非深拷贝
  after: InwardNode | undefined;
}

export interface TxRecord {
  id: string;
  label: string;
  source: TxOptions['source'];
  batchId?: string;
  timestamp: number;                // HLC
  patches: NodePatch[];
  propertyDefPatches: Array<{ id: string; before?: PropertyDef; after?: PropertyDef }>;
  meta?: TxOptions['meta'];
}
```

**执行流程**：

```mermaid
sequenceDiagram
    participant UI as 调用方 (UI / 插件 / AI)
    participant K as TxEngine
    participant C as @inward/core (纯函数)
    participant S as 存储 / 同步

    UI->>K: tx(label, fn, options)
    K->>K: ctx = { now: hlc.tick(), today, nextId }
    K->>C: fn(db, ctx)
    C-->>K: nextDb | OpResult
    K->>K: 对比 db.nodes 与 nextDb.nodes 中被替换的引用 → patches
    K->>K: 推入撤销栈（1s 内同节点连续输入合并）
    K->>K: 增量更新派生索引
    K-->>UI: 按 patches 精确通知 subscribeNode / 发出 tx:applied
    K->>S: 800ms 防抖落盘；3s 防抖自动同步
```

> patches 的计算：core 函数遵守结构共享，被修改的节点必然是新引用。kernel 只需比对**本次事务涉及的 `nodes` 对象键**（`nextDb.nodes !== db.nodes` 时遍历差异），并可由 core 函数可选返回 `touchedIds` 提示进一步降到 O(改动量)。

**撤销语义（关键修订）**：

- 撤销 **不是** 恢复整库快照，而是**以新事务提交逆向补丁**：
  1. 对 `TxRecord.patches` 中的每个节点，取**当前值**；
  2. 若当前值仍等于 `after`（未被他人修改）→ 恢复为 `before`，并赋予**新的 HLC 时间戳**；
  3. 若当前值已被同步进来的修改改变 → 跳过该节点，并在 `UndoResult` 中报告冲突，由 UI 提示"部分内容已被其他设备修改"。
- 结果：只回滚自己改过的节点，不抹掉他人修改；回滚结果带最新时间戳，能正确同步到其他设备。
- `source: 'sync'` 的事务默认不进入撤销栈。
- 撤销栈上限沿用 60 条；由于 patches 只引用被修改节点，内存开销约等于改动量。

```ts
export interface UndoResult {
  applied: boolean;
  tx?: TxRecord;            // 生成的逆向事务
  conflicts: string[];      // 因已被远端修改而跳过的 nodeId
  meta?: unknown;           // 交还给 UI 的选区/光标元数据
}
```

### 4.3 HLC 混合逻辑时钟（解决 P-06）

- `updatedAt` 由 HLC 生成：`max(本地物理时钟, 已见过的最大时间戳) + 逻辑计数`，编码为单个 `number`（物理毫秒 × 1000 + 计数）或保持毫秒精度并在冲突时 +1。
- 同步收到远端数据时，`hlc.receive(remoteMaxUpdatedAt)` 推进本地时钟，保证后续本地修改的时间戳一定大于已见过的任何修改。
- 数据仍为数字，**兼容现有 `InwardDB` v2 与 sync-server**；编码方案在 Phase 2 实施前用测试确认与现有数据可比。
- 平局按 `deviceId` 字典序确定性裁决。

### 4.4 订阅引擎与增量派生索引（解决 P-15、P-16）

- `subscribeNode(id)`：按 `TxRecord.patches` 中的 `nodeId` 精确通知，复杂度 O(改动量)，与库大小无关。
- 派生索引由 patches 驱动增量维护：
  - `refIndex`：`targetId/title → Set<sourceNodeId>`（反向链接）；
  - `tagIndex`：`tagName → Set<nodeId>`（Supertag 聚合、视图筛选）；
  - `journalIndex`：`date → nodeId`。
- `kernel.query.*` 优先使用索引；索引为纯数据结构，Phase 5 可整体迁入 Web Worker 或由 Tauri SQLite FTS5 替代，接口不变。

### 4.5 数据迁移管线（解决 P-14）

```ts
export interface Migration {
  from: number;
  to: number;
  migrate: (raw: unknown, ctx: PureCtx) => unknown;   // 纯函数
}
// kernel.init 时：load → 按 version 依次执行 migrations → normalizeInwardDB → 就绪
```

现有 `version: 2` 作为基线；后续字段级 LWW 等格式变化必须新增 Migration，并同步升级 sync-server 的版本协商。

### 4.6 Command-First 自描述命令系统

```ts
export interface CommandDefinition<TArgs = unknown> {
  id: string;                      // 'node.toggleTodo', 'ui.toggleFullWidth'
  title: string;
  description?: string;
  category?: string;
  /** JSON Schema：供命令面板校验，也供 AI Agent 枚举与调用 */
  argsSchema?: Record<string, unknown>;
  defaultShortcut?: string;
  /** 可用性条件：斜杠菜单 / 命令面板 / 快捷键统一据此过滤 */
  when?: (ctx: CommandContext) => boolean;
  run: (ctx: CommandContext, args: TArgs) => void | Promise<void>;
}

export interface CommandContext {
  kernel: InwardKernel;
  /** UI 提供的上下文键值（如 editingBlockId、activePageId、isMobile），内核不解读 */
  ui: Readonly<Record<string, unknown>>;
}
```

- 斜杠菜单、`Cmd+K` 命令面板、自定义快捷键、宏录制共用同一张命令表。
- UI 布局类命令（`ui.*`）由 client 注册，kernel 不感知其实现。

### 4.7 插件契约

**清单（Manifest）**：

```ts
export interface PluginManifest {
  id: string;                         // 反向域名风格，如 'inward.gtd-tasks'
  name: string;
  version: string;
  /** 依赖的 kernel API 版本范围，防止不兼容加载 */
  engine: string;                     // 如 '^3.0.0'
  /** 能力声明：内置插件不受限；第三方插件按声明授权（Phase 4 先留字段） */
  capabilities?: Array<'nodes:read' | 'nodes:write' | 'ui:slots' | 'commands' | 'network' | 'storage'>;
  /** 插件数据格式版本 */
  dataVersion?: number;
}

export interface KernelPlugin {
  readonly manifest: PluginManifest;
  activate(ctx: PluginContext): void | Promise<void>;
  deactivate?(): void | Promise<void>;
  /** 插件自有数据迁移 */
  migrateData?(fromVersion: number, ctx: PluginContext): void | Promise<void>;
}
```

**上下文**：

```ts
export interface PluginContext {
  readonly kernel: InwardKernel;
  /** 按插件 ID 隔离的本机 KV（不同步） */
  readonly storage: PluginLocalStorage;
  track(disposable: Disposable): void;
  registerCommand<TArgs>(cmd: CommandDefinition<TArgs>): Disposable;
  registerExtension<K extends keyof ExtensionSlots>(slot: K, contribution: ExtensionSlots[K]): Disposable;
  on<K extends keyof KernelEvents>(event: K, handler: (payload: KernelEvents[K]) => void): Disposable;
}
```

**强类型扩展点（kernel 保持零 React 依赖）**：

```ts
// packages/kernel：只声明空接口
export interface ExtensionSlots {}
export interface KernelEvents {
  'tx:applied': { tx: TxRecord };
  'tx:undone': { tx: TxRecord; conflicts: string[] };
  'sync:completed': { mergedCount: number };
  'app:ready': {};
}

// apps/client：通过声明合并补充具体类型（React 类型只存在于 client）
declare module '@inward/kernel' {
  interface ExtensionSlots {
    'block.leading': BlockWidgetContribution;
    'block.trailing': BlockWidgetContribution;
    'block.below': BlockWidgetContribution;
    'editor.extensions': EditorExtensionContribution;
    'view.renderer': ViewRendererContribution;
    'property.renderer': PropertyRendererContribution;
    'menu.settings': MenuContribution;
    'sidebar.panel': SidebarPanelContribution;
  }
}
```

插槽名拼错、传错组件类型都会在编译期报错。

**插件数据存放规则**：

| 数据类型 | 存放位置 | 是否同步 |
| :--- | :--- | :--- |
| 需要跨设备的业务数据 | 节点 / 属性（`PropertyDef` 名以 `pluginId:` 为命名空间前缀） | 是（走 LWW） |
| 本机偏好、缓存 | `ctx.storage`（按插件 ID 隔离） | 否 |

卸载插件**不删除**用户数据；重新安装后通过 `dataVersion` + `migrateData` 恢复。

**稳定性保险**：
1. **自动资源回收**：插件卸载/热重载时，`PluginManager` 释放其名下所有 `Disposable`。
2. **错误隔离与 Safe Mode**：`activate` 抛错只禁用该插件；UI 对所有插槽包裹 `ErrorBoundary`；`safeMode: true` 时只加载内置插件。
3. **耗时监控**：记录插件回调与渲染耗时，超阈值告警。
4. **事务归因**：插件发起的事务自动标记 `source: 'plugin'` 与插件 ID，便于审计与整批撤销。

---

## 5. 客户端设计（`@inward/client`）

### 5.1 状态拆分

`useInwardStore.ts` 拆分后，client 只保留**窗口本地状态**：

| 切片 | 职责 |
| :--- | :--- |
| `navigationSlice` | `viewMode`、`activePageId`、`zoomedBlockId`、前进/后退历史、右侧边栏 |
| `selectionSlice` | 多块选中、`activeBlockId`、`isEditingBlock`、`cursorRequest`、`activeAncestorIds` |
| `uiSlice` | 弹窗开关、Toast、宽屏/字号/Vim 等偏好 |

数据状态（`db`、撤销栈、落盘与同步调度）全部移交 kernel。

### 5.2 撤销后的 UI 状态恢复

现 `undo()` 中约 30 行"页面/聚焦块已被删除则回退"的逻辑迁移为事件订阅：

```ts
kernel.events.on('tx:undone', ({ tx, conflicts }) => {
  navigationSlice.reconcile(kernel.getDB());   // 当前页面被删 → 回到日记
  selectionSlice.reconcile(kernel.getDB());    // 聚焦块被删 → 清空聚焦
  selectionSlice.restoreFromMeta(tx.meta?.before); // 恢复撤销前的光标
  if (conflicts.length) uiSlice.showToast('部分内容已被其他设备修改，未撤销');
});
```

### 5.3 React 桥接层

- `useKernelNode(nodeId)`：`useSyncExternalStore` + `kernel.subscribeNode`，`BlockNode` 仅在自身节点变化时重渲染，保持 `React.memo` 性能。
- `useKernelQuery(selector)`：带记忆化的派生查询订阅。
- `useSlot(slotId)`：订阅 `ExtensionRegistry` 中的贡献项。
- 44 处 `useInwardStore.getState()` 直接调用逐步替换为 `kernel.commands.execute(...)` 或领域服务调用（解决 P-03）。

### 5.4 UI 可编程接口

1. **Theme Tokens**：暖纸张色板、字号、行高、缩进距离、Bullet Threading 线色收拢为语义化 CSS 变量，插件可覆写。
2. **布局控制命令**：`ui.setFullWidth`、`ui.toggleLeftSidebar`、`ui.openRightSidebar`、`ui.showToast` 等注册为命令。
3. **强类型插槽**：见 §4.7；`block.*` 插槽实现须保证不破坏 `0px` 跳动与表格 Portal 浮层。
4. **平台适配器**：`IndexedDBStorageAdapter`、`TauriSqliteStorageAdapter`、原生 HTTP 同步传输均位于 `apps/client/src/adapters/`。

---

## 6. 分阶段实施路线图

| 阶段 | 目标 | 关键交付物 | 解决问题 | 验收标准 |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 0** | 护栏先行 | core 的 `lib` 去 `DOM`；`IndexedDBStorageAdapter` 迁出 core；依赖边界 lint 接入 build；core 测试固定时钟工具 | P-08、P-09、P-12 | 违反分层的 import 在 `npm run build` 报错；`npm test` 全绿 |
| **Phase 1** | core 领域拆分与渐进纯化 | `domains/*`、`fp.ts`（含 `PureCtx.today`）、兼容 `index.ts`；写操作加可选 `ctx` 参数 | P-02、P-10、P-11 | 零行为变更；core 测试全部使用固定时钟与 ID |
| **Phase 2** | 新建 `@inward/kernel` | Patch 事务与逆向补丁撤销、HLC、精确订阅、`EventBus`、`CommandRegistry`（含 `when`）、`PluginManager`（manifest / 强类型插槽 / Safe Mode）、迁移管线 | P-05、P-06、P-14、P-15 | 无头单元测试全覆盖；「撤销 × 同步交错」测试通过；旧 store 与 kernel 行为对照测试一致 |
| **Phase 2.5** | 客户端安全网 | Playwright 冒烟测试 5~8 条（新建块/缩进/双链/撤销/表格筛选/中文输入法触发/同步），纳入 `npm test` | P-13 | 冒烟测试在当前代码上全绿，作为 Phase 3 基线 |
| **Phase 3** | client 接入 kernel | 状态切片拆分；桥接 Hooks；44 处 `getState()` 迁移；撤销 UI 恢复改为事件订阅 | P-01、P-03 | 冒烟测试全绿；人工回归红线全通过 |
| **Phase 4** | 插件化试点 | `latex-suite`、`vim-mode`、`gtd-tasks` 剥离为标准插件；Theme Tokens 与插槽落地；插件数据命名空间规则 | P-04 | 插件可独立启停/卸载且不残留；Safe Mode 可用 |
| **Phase 5** | 极致能力（按需） | 字段级 LWW（含数据迁移与 sync-server 升级）；派生索引迁入 Web Worker / SQLite FTS5；AI 生成式视图插件 | P-07、P-16 | 10 万节点下输入无掉帧、检索流畅；并发改不同字段不丢失 |

---

## 7. 验证策略

### 7.1 自动化测试

每个阶段结束后在根目录执行：

```bash
npm test        # @inward/core + @inward/kernel（新增）+ @inward/sync-server + 客户端冒烟测试（Phase 2.5 起）
npm run build   # 全量 tsc 类型检查 + 依赖边界检查（Phase 0 起）+ Vite 生产构建
```

重点新增用例：
- **确定性**：相同 `(db, args, ctx)` 两次调用结果深度相等。
- **撤销 × 同步**：本地编辑 → 合并远端修改 → 撤销，断言远端修改保留、撤销结果时间戳最新且可被同步推送。
- **HLC**：模拟设备时钟偏慢 5 分钟，断言其新修改仍胜过已见过的旧修改。
- **订阅精确性**：修改 1 个节点，只有该节点的订阅者被通知。
- **插件生命周期**：卸载后命令、插槽、事件监听全部释放；`activate` 抛错不影响其他插件。
- **迁移**：v2 数据经迁移管线后与原数据语义等价。

### 7.2 人工回归

1. 桌面端大纲编辑 `0px` 垂直跳动与 Bullet Threading 连线高亮。
2. 中文输入法下 `/`、`[[`、`￥￥` 触发与候选框 `↑/↓`、`Ctrl+P/N`。
3. 表格内 Portal 浮层不裁切；GTD 任务计时与提醒；多端增量同步。
4. 移动端两段式点击、左右滑动缩进与 `MobileToolbar` 贴合。
5. 撤销后的页面/聚焦恢复，以及"部分内容已被其他设备修改"提示。

---

## 8. 问题与优化清单（追踪表）

### 8.1 已识别问题

| 编号 | 优先级 | 问题 | 设计章节 | 阶段 | 状态 |
| :--- | :--- | :--- | :--- | :--- | :--- |
| P-05 | 🔴 P0 | 快照撤销与 LWW 同步冲突 | §4.2、§5.2 | Phase 2 | ✅ 已解决（`TxEngine` 逆向补丁 + 冲突检测 + HLC） |
| P-08 | 🔴 P0 | core 含 DOM 依赖 | §3.1、§5.4 | Phase 0 | ✅ 已解决（`IndexedDBStorageAdapter` 已迁出） |
| P-09 | 🔴 P0 | 编译器不拦截浏览器 API | §3.4 | Phase 0 | ✅ 已解决（core/kernel `lib: ["ES2022"]`） |
| P-13 | 🟠 P1 | 客户端零自动化测试 | §7.1 | Phase 2.5 | 🟡 部分解决（`clientIntegration.test.ts` 与 6 组 UI 高频交互单测及 `sync-rollout.test.mjs` 已接入 `npm test`；⏳ Playwright 真实浏览器 E2E 冒烟测试按需补齐） |
| P-06 | 🟠 P1 | LWW 依赖设备墙钟 | §4.3 | Phase 2 | ✅ 已解决（`HybridLogicalClock` 单调时钟） |
| P-03 | 🟠 P1 | 组件 44 处直接读写全局状态 | §5.3 | Phase 3 | ✅ 已解决（已迁至 `clientKernel` 与切片） |
| P-01 | 🟠 P1 | 巨石文件 | §3.1、§5.1 | Phase 1 / 3 | ✅ 已解决（core 领域拆分 + `useInwardStore.ts` 瘦身至 255 行并拆分为 `store/slices/*`） |
| P-12 | 🟠 P1 | 无分层依赖约束 | §3.4 | Phase 0 / 3 | ✅ 已解决（`check-arch-boundaries.mjs` 已启用 Phase 3 客户端禁直调 `@inward/core` 写函数规则并纳入 `build`） |
| P-10 | 🟡 P2 | core 约 54 处隐式副作用 | §3.2、§3.3 | Phase 1 | 🟡 部分解决（领域函数与 `sync.ts` 已接入可选 `PureCtx`；⏳ 显式必填阶段按需推进） |
| P-11 | 🟡 P2 | "今天"依赖运行环境 | §3.2 | Phase 1 | ✅ 已解决（`PureCtx.today` 显式注入，默认兼容回退运行环境） |
| P-02 | 🟡 P2 | core 领域边界模糊 | §3.1 | Phase 1 | ✅ 已解决（`domains/*` DAG 模块化拆分） |
| P-04 | 🟡 P2 | 扩展全靠硬编码 | §4.6、§4.7 | Phase 4 | ✅ 已解决（内置插件、`CommandRegistry` 与可实时启停的强类型 UI 插槽已接入） |
| P-14 | 🟡 P2 | 数据版本无迁移管线 | §4.5 | Phase 2 | ✅ 已解决（`runMigrations` 管线） |
| P-15 | 🟡 P2 | 订阅通知可能为 O(n) | §4.4 | Phase 2 | ✅ 已解决（`subscribeNode` 按 `NodePatch` 精确通知，11 已实现候选集 `diffNodesSubset` 消除编辑全库 diff） |
| P-16 | 🟡 P3 | 派生数据全量扫描 | §4.4 | Phase 5 | 🟡 部分解决（`DerivedIndexes` 增量索引已接入 `QueryService.getLinkedReferences` 与 `LinkedReferences.tsx`，10 万节点反链/标签查询 P95 < 0.35ms；⏳ Web Worker / SQLite FTS5 按需演进） |
| P-07 | 🟡 P3 | 节点级 LWW 粒度过粗 | §6 Phase 5 | Phase 5 | ✅ 已解决（`fieldUpdatedAt` 字段级 LWW 合并） |

### 8.2 优化点

| 编号 | 优化 | 设计章节 | 阶段 | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| O-01 | Patch 事务同时作为撤销记录与精确变更集，一举两得 | §4.2、§4.4 | Phase 2 | ✅ 已落地 |
| O-02 | `batchId` 整批撤销，支撑插件/AI 批量修改的一键回滚与 Diff 预览 | §4.1、§4.2 | Phase 2 | ✅ 已落地 |
| O-03 | 撤销冲突检测与提示，替代静默覆盖 | §4.2、§5.2 | Phase 2 | ✅ 已落地 |
| O-04 | 强类型扩展点（声明合并），kernel 保持零 React 依赖 | §4.7 | Phase 2 / 4 | ✅ 已落地（`block.*`、`editor.extensions`、`view.renderer`、`property.renderer`、`menu.settings`、`sidebar.panel` 支持实时启停与清理） |
| O-05 | 命令 `when` 可用性条件，统一过滤斜杠菜单/命令面板/快捷键 | §4.6 | Phase 2 | ✅ 已落地 |
| O-06 | 命令 `argsSchema`，让 AI Agent 可枚举并调用全部能力 | §4.6 | Phase 2 | ✅ 已落地（⏳ AI 生成式视图插件本身为 Phase 5 按需演进） |
| O-07 | 插件 manifest：`engine` 版本约束 + `capabilities` 权限声明 | §4.7 | Phase 2 / 4 | ✅ 已落地 |
| O-08 | 插件数据存放规则（同步数据入节点、本机数据入隔离 KV）+ `dataVersion` 迁移 | §4.7 | Phase 4 | ✅ 已落地 |
| O-09 | 状态归属原则：可同步 → kernel，窗口本地 → client | §1、§5.1 | Phase 3 | ✅ 已落地 |
| O-10 | 撤销后 UI 恢复改为事件订阅，并通过 `meta` 恢复光标 | §5.2 | Phase 3 | ✅ 已落地 |
| O-11 | 渐进纯化（可选 ctx → 显式传入 → 必填），全程测试全绿 | §3.3 | Phase 1 | 🟡 部分解决（可选 `PureCtx` 阶段完成；⏳ 显式必填阶段按需推进） |
| O-12 | 旧 store 与 kernel 行为对照测试，保障迁移零行为变更 | §6、§7.1 | Phase 2 | ✅ 已落地 |
| O-13 | 增量派生索引可迁入 Web Worker / SQLite FTS5，接口不变 | §4.4 | Phase 5 | ⏳ 按需演进（13 复测 10 万节点反链/标签 P95 < 0.35ms，暂无需迁入 Web Worker / FTS5） |
| O-14 | 字段级 LWW，并发修改同一节点不同字段不丢失 | §6 | Phase 5 | ✅ 已落地 |
| O-15 | 插件事务归因（`source` + 插件 ID），便于审计 | §4.7 | Phase 2 | ✅ 已落地 |
