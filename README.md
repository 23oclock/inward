# Inward

对标 Logseq 的**数据库优先 + Markdown 双向导入导出**大纲双链笔记软件，采用「共享纯 TypeScript 核心引擎 + 桌面端/移动端分端 UI/UX 适配」架构。

## 核心特性

- **大纲与双向链接**：块级树形编辑、拖拽排序、聚焦视图（Zoom）、右侧边栏对照分屏、前进/后退导航栈、Degrande 风格 Bullet Threading 节点连线；统一 `[[页面名]]` / `[[块ID]]` 与 `[[目标|别名]]` 语法，实时反向链接。
- **零跳动实时预览（CodeMirror 6 Live Preview）**：支持 Markdown 六级标题（`#` ~ `######`）、粗体/斜体/删除线/行内代码、双链、标签与块引用，预览态与编辑态严格像素级对齐。
- **LaTeX 数学公式与 LaTeX Suite 体验**：行内 `$...$` 与块级 `$$...$$` 公式渲染（KaTeX）、悬浮上方实时预览、160+ 常用命令 `Tab` 补全与括号/环境智能跳出，完整适配中文输入法（`￥￥`/`￥￥￥` 进数学、`【【` 双链、`、` 斜杠菜单）。
- **标准 GTD 任务工作流**：六态流转（`TODO / DOING / WAITING / SOMEDAY / DONE / CANCELED`）、6 分类任务视图、计划/截止日期与优先级、父子任务温和级联与原位子树展开。
- **桌面与移动端分端适配**：桌面端全键盘流与 `Ctrl+P/N` 候选导航；移动端两段式点击（防误弹键盘）、缩进深度封顶、滑动手势与贴合软键盘的触控工具栏。
- **数据主权**：默认 IndexedDB 本地存储（存储层已抽象，预留 Tauri SQLite），支持 Logseq 兼容 Markdown 导入导出与全量 JSON 备份还原。

## 项目结构

- `packages/core`（`@inward/core`）：纯 TypeScript 核心引擎（无 UI 依赖），包含数据模型、大纲树操作、语法解析、Markdown 转换、存储抽象与单元测试。
- `apps/client`（`@inward/client`）：React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + Zustand + CodeMirror 6 + KaTeX。
- `AGENTS.md`：项目开发规范与产品/交互设计红线（供 AI 编程助手自动加载）。
- `docs/HANDOFF.md`：完整功能盘点、模块地图与后续演进路线图。

## 本地运行与验证

```bash
npm install
npm run dev     # 启动开发服务器（http://localhost:5173）
npm test        # 运行核心引擎单元测试
npm run build   # 类型检查与生产构建
```
