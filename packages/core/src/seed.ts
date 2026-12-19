import type { InwardDB } from './types.ts';
import {
  createEmptyDB,
  createId,
  ensureJournalPage,
  ensurePage,
  getTodayDateString,
} from './engine.ts';
import { importMarkdownIntoPage } from './markdown.ts';

function getOffsetDateString(daysOffset: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysOffset);
  return getTodayDateString(dt);
}

export function createSeedDB(): InwardDB {
  let db = createEmptyDB();
  const today = getTodayDateString();
  const yesterday = getOffsetDateString(-1);

  // 1. Today's Journal
  const todayRes = ensureJournalPage(db, today);
  db = importMarkdownIntoPage(
    todayRes.db,
    todayRes.page.id,
    [
      '- 欢迎来到 **Inward**！这是一个数据库优先、支持 Markdown 导出的大纲双链笔记',
      '  - 点击任意圆点（•）可以 **Zoom 聚焦** 到该分支',
      '  - 桌面端支持 `Enter` / `Tab` / `Shift+Tab` / `Alt+↑↓` / `Ctrl+K` 键盘流',
      '  - 移动端选中块后，底部会自动弹出**触控快捷栏**（缩进、移动、双链、TODO）',
      '- TODO 阅读 [[Inward 使用指南]] 了解核心快捷键与双链用法 #入门',
      '- 今天关于 [[产品规划]] 的新想法',
      '  - 底层 `@inward/core` 与界面解耦，未来接入 Tauri v2 即可打包桌面与手机 App',
      '  - 点击右上角「导出 MD」随时备份为 Logseq 兼容的 Markdown 文件',
    ].join('\n'),
    createId,
  );

  // 2. Yesterday's Journal
  const yestRes = ensureJournalPage(db, yesterday);
  db = importMarkdownIntoPage(
    yestRes.db,
    yestRes.page.id,
    [
      '- DONE 确定笔记软件名称为 **Inward**',
      '- 决定采用「数据库优先 + Markdown 双向导入导出」架构，记录在 [[产品规划]] 中',
    ].join('\n'),
    createId,
  );

  // 3. Guide page
  const guideRes = ensurePage(db, 'Inward 使用指南');
  db = importMarkdownIntoPage(
    guideRes.db,
    guideRes.page.id,
    [
      '- **核心操作（桌面端）**',
      '  - `Enter`：在当前块下方新建块（若当前块有展开的子节点，则新建为第一个子节点）',
      '  - `Tab` / `Shift+Tab`：缩进 / 升级当前块',
      '  - `Alt + ↑ / ↓`：上下移动当前块',
      '  - `↑ / ↓`：在不同大纲块之间顺滑移动光标',
      '  - `Ctrl / Cmd + K`：全局快速搜索页面与块',
      '  - `Ctrl / Cmd + Z`：撤销上一步操作',
      '- **双链与任务**',
      '  - 输入 `[[页面名]]` 自动建立双向链接，页面底部会实时聚合「反向链接」',
      '  - 输入 `#标签` 自动归类并支持点击跳转',
      '  - 行首输入 `TODO ` 或点击工具栏复选框，快速切换待办状态',
    ].join('\n'),
    createId,
  );

  // 4. Roadmap page
  const planRes = ensurePage(db, '产品规划');
  db = importMarkdownIntoPage(
    planRes.db,
    planRes.page.id,
    [
      '- **V1（当前原型）**',
      '  - DONE 独立 `@inward/core` 大纲引擎与 IndexedDB 数据库存储',
      '  - DONE 日记流（Journals）+ `[[双链]]` + 反向链接 + Zoom 聚焦',
      '  - DONE 桌面端键盘流 & 移动端触控快捷栏双模式适配',
      '  - DONE Logseq 兼容 Markdown 导出 / 导入',
      '- **V2（下一步）**',
      '  - TODO 接入 Tauri v2 + 原生 SQLite 打包桌面端与手机端',
      '  - TODO 增加块引用 `((block-id))` 与右侧边栏分屏',
      '  - TODO 多端加密增量同步',
    ].join('\n'),
    createId,
  );

  return db;
}
