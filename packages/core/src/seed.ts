import type { InwardDB } from './types.ts';
import {
  createEmptyDB,
  createId,
  ensureJournalNode,
  ensureRootNode,
  getTodayDateString,
  updateNodeTaskMeta,
} from './engine.ts';
import {
  addNodeTag,
  createPropertyDef,
  createViewNode,
  ensureSystemViewNodes,
  setNodeProperty,
  setNodeSchemaProperties,
} from './database.ts';
import { importMarkdownIntoRoot } from './markdown.ts';

function getOffsetDateString(daysOffset: number): string {
  const dt = new Date();
  dt.setDate(dt.getDate() + daysOffset);
  return getTodayDateString(dt);
}

export function createSeedDB(): InwardDB {
  let db = createEmptyDB();
  const today = getTodayDateString();
  const yesterday = getOffsetDateString(-1);

  // 0. Define clean starter properties
  const typePropRes = createPropertyDef(db, {
    id: 'prop_category',
    name: '分类',
    type: 'select',
    options: [
      { id: 'opt_project', label: '项目', color: 'amber' },
      { id: 'opt_guide', label: '指南', color: 'sky' },
      { id: 'opt_book', label: '书单', color: 'emerald' },
      { id: 'opt_note', label: '思考', color: 'violet' },
    ],
  });
  db = typePropRes.db;

  const statusPropRes = createPropertyDef(db, {
    id: 'prop_stage',
    name: '进度',
    type: 'select',
    options: [
      { id: 'opt_active', label: '进行中', color: 'amber' },
      { id: 'opt_done', label: '已完成', color: 'emerald' },
      { id: 'opt_plan', label: '规划中', color: 'stone' },
    ],
  });
  db = statusPropRes.db;

  const ratingPropRes = createPropertyDef(db, {
    id: 'prop_rating',
    name: '评分',
    type: 'number',
  });
  db = ratingPropRes.db;

  const authorPropRes = createPropertyDef(db, {
    id: 'prop_author',
    name: '作者',
    type: 'text',
  });
  db = authorPropRes.db;

  // 1. Supertag Node: 读书 (Tag IS a Node!)
  const readingTagRes = ensureRootNode(db, '读书');
  db = setNodeSchemaProperties(readingTagRes.db, readingTagRes.node.id, [
    authorPropRes.propertyDef.id,
    statusPropRes.propertyDef.id,
    ratingPropRes.propertyDef.id,
  ]);
  db = importMarkdownIntoRoot(
    db,
    readingTagRes.node.id,
    [
      '- `读书` 节点同时作为 **Supertag（标签模板）**：给任意页面或日记节点加上 `#读书`，会自动继承「作者 / 进度 / 评分」属性并聚合到下方多维表格中',
    ].join('\n'),
    createId,
  );

  // 2. Supertag Node: 项目
  const projectTagRes = ensureRootNode(db, '项目');
  db = setNodeSchemaProperties(projectTagRes.db, projectTagRes.node.id, [
    statusPropRes.propertyDef.id,
    typePropRes.propertyDef.id,
  ]);
  db = importMarkdownIntoRoot(
    db,
    projectTagRes.node.id,
    ['- 所有带 `#项目` 标签的页面和节点都会自动汇总在这里'].join('\n'),
    createId,
  );

  // 3. Guide page
  const guideRes = ensureRootNode(db, 'Inward 使用指南');
  db = importMarkdownIntoRoot(
    guideRes.db,
    guideRes.node.id,
    [
      '- **一切皆节点（Everything is a Node）**',
      '  - 页面、日记、大纲块、任务、标签全部基于同一套节点模型，任意节点都可以挂载属性并进入多维表格聚合',
      '  - 右键节点圆点可聚焦、添加属性、删除，或将任意节点**一键提升为独立页面**',
      '- **核心快捷键（桌面端）**',
      '  - `Enter` / `Tab` / `Shift+Tab` / `Alt+↑↓`：拆分、缩进、升级、上下移动',
      '  - `Ctrl+K` 搜索 · `Ctrl+Z` 撤销 · `Ctrl+Shift+Backspace` 删除节点',
      '- **双链、Supertag 与多维表格**',
      '  - 输入 `[[页面名]]` 建立双链，输入 `#标签` 自动归类并继承该标签节点的属性模板',
      '  - 打开「所有页面」或「任务」体验筛选、排序、分组与单元格原位编辑',
    ].join('\n'),
    createId,
  );
  db = setNodeProperty(db, guideRes.node.id, typePropRes.propertyDef.id, '指南');
  db = setNodeProperty(db, guideRes.node.id, statusPropRes.propertyDef.id, '已完成');

  // 4. Roadmap page (#项目)
  const planRes = ensureRootNode(db, '产品规划');
  db = importMarkdownIntoRoot(
    planRes.db,
    planRes.node.id,
    [
      '- **已完成核心能力**',
      '  - DONE 统一节点图谱引擎（`@inward/core` v2）与多维表格聚合',
      '  - DONE 零跳动 CM6 实时预览、LaTeX Suite 与微信输入法适配',
      '  - DONE 标准 GTD 任务工作流与回收站',
      '- **下一阶段规划**',
      '  - TODO 接入 Tauri v2 + 原生 SQLite 打包桌面端与手机端',
      '    - TODO 评估 SQLite 增量持久化方案',
      '    - 保留 Logseq 兼容 Markdown 双向导出',
      '  - DOING 完善多维表格视图与 Supertag 模板体验',
      '  - SOMEDAY 探索多端加密增量同步与剪贴板贴图',
    ].join('\n'),
    createId,
  );
  db = addNodeTag(db, planRes.node.id, '项目');
  db = setNodeProperty(db, planRes.node.id, typePropRes.propertyDef.id, '项目');
  db = setNodeProperty(db, planRes.node.id, statusPropRes.propertyDef.id, '进行中');

  // 5. Book page (#读书)
  const bookRes = ensureRootNode(db, '思考，快与慢');
  db = importMarkdownIntoRoot(
    bookRes.db,
    bookRes.node.id,
    [
      '- 核心概念：系统 1（快思考，直觉）与系统 2（慢思考，理性）',
      '  - 锚定效应与可得性启发是日常决策最常见的偏差',
    ].join('\n'),
    createId,
  );
  db = addNodeTag(db, bookRes.node.id, '读书');
  db = setNodeProperty(db, bookRes.node.id, typePropRes.propertyDef.id, '书单');
  db = setNodeProperty(db, bookRes.node.id, authorPropRes.propertyDef.id, '丹尼尔·卡尼曼');
  db = setNodeProperty(db, bookRes.node.id, statusPropRes.propertyDef.id, '已完成');
  db = setNodeProperty(db, bookRes.node.id, ratingPropRes.propertyDef.id, 5);

  // 6. Today's Journal (with a #读书 child node AND scheduled GTD task!)
  const todayRes = ensureJournalNode(db, today);
  db = importMarkdownIntoRoot(
    todayRes.db,
    todayRes.node.id,
    [
      '- 欢迎来到 **Inward v2**！页面、大纲块、任务与标签现在全部统一为节点',
      '  - 点击任意圆点（•）**Zoom 聚焦**；右键圆点可添加属性、提升为页面或删除',
      '  - 点击左侧「所有页面」或「任务」，体验同一套多维表格引擎的筛选、排序与分组',
      '- DOING 阅读 [[Inward 使用指南]] 并体验多维表格原位编辑',
      '- 精读《设计心理学》第一章：示能与反馈',
      '- TODO 整理本周 [[产品规划]] 的优先级与时间安排',
    ].join('\n'),
    createId,
  );

  // Attach task schedule, structured tags & custom node properties to today's journal child nodes
  const todayChildren = db.nodes[todayRes.node.id].children;
  const doingTaskId = todayChildren[1];
  const bookBlockId = todayChildren[2];
  const planTaskId = todayChildren[3];
  if (doingTaskId) {
    db = addNodeTag(db, doingTaskId, '入门');
    db = updateNodeTaskMeta(db, doingTaskId, { scheduled: today, priority: 'high' });
  }
  if (bookBlockId) {
    db = addNodeTag(db, bookBlockId, '读书');
    db = setNodeProperty(db, bookBlockId, authorPropRes.propertyDef.id, '唐·诺曼');
    db = setNodeProperty(db, bookBlockId, statusPropRes.propertyDef.id, '进行中');
    db = setNodeProperty(db, bookBlockId, ratingPropRes.propertyDef.id, 4.5);
  }
  if (planTaskId) {
    db = addNodeTag(db, planTaskId, '项目');
  }

  // 7. Yesterday's Journal
  const yestRes = ensureJournalNode(db, yesterday);
  db = importMarkdownIntoRoot(
    yestRes.db,
    yestRes.node.id,
    [
      '- DONE 敲定 Inward v2 统一节点图谱 + Supertag + 多维表格架构',
      '- 决定把页面、大纲块和标签统一到同一张 `nodes` 表，记录在 [[产品规划]] 中',
    ].join('\n'),
    createId,
  );

  // 8. Ensure built-in system view nodes (任务 & 所有页面) and sample custom view node (读书清单)
  db = ensureSystemViewNodes(db);

  const readingViewRes = createViewNode(db, {
    name: '读书清单',
    scope: 'all',
    layout: 'table',
    favorited: false,
    filters: [
      {
        id: 'flt_reading_tag',
        field: '$tags',
        operator: 'contains',
        value: '读书',
      },
    ],
    sorts: [{ field: ratingPropRes.propertyDef.id, direction: 'desc' }],
    groupBy: null,
    columns: [
      { field: '$title', visible: true },
      { field: authorPropRes.propertyDef.id, visible: true },
      { field: statusPropRes.propertyDef.id, visible: true },
      { field: ratingPropRes.propertyDef.id, visible: true },
      { field: '$root', visible: true },
    ],
  });
  db = readingViewRes.db;

  return db;
}
