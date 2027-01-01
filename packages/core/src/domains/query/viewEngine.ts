import type {
  DatabaseView,
  DatabaseViewScope,
  FilterOperator,
  InwardDB,
  InwardNode,
  NodeViewConfig,
  PropertyDef,
  PropertyValue,
  SystemTag,
  TableGroup,
  TableRow,
  TaskPriority,
  TodoStatus,
  ViewColumnConfig,
  ViewFilterRule,
  ViewSortRule,
} from '../../types.ts';
import {
  extractPageRefs,
  normalizeTitle,
  parseTodoPrefix,
  stripInlineTagsFromContent,
} from '../../parser.ts';
import { resolveCtx, type PureCtx } from '../../fp.ts';
import {
  DEFAULT_ALL_PAGES_VIEW_ID,
  DEFAULT_TASKS_VIEW_ID,
  SYSTEM_TAG_NODE_IDS,
  findTagNodeByName,
  getNodeDisplayTitle,
  getNodeKinds,
  isJournalNode,
  isSystemTag,
  isUserTagNode,
  makeChildNode,
} from '../node/predicates.ts';
import { getSubtaskProgress, isScheduleOverdue } from '../task/gtd.ts';
import { getNodeTimeBounds, getNodeTrackedMs } from '../task/timer.ts';
import { PRIORITY_LABELS, STATUS_LABELS, isTaskBuiltInField } from '../schema/properties.ts';
import {
  getEffectiveSchemaForTagNode,
  getSchemaPropertyIdsForFilters,
  getTagAncestorIds,
} from '../schema/tags.ts';

const PRIORITY_RANK: Record<TaskPriority, number> = {
  high: 3,
  medium: 2,
  low: 1,
};

const STATUS_RANK: Record<TodoStatus, number> = {
  DOING: 1,
  TODO: 2,
  WAITING: 3,
  SOMEDAY: 4,
  DONE: 5,
  CANCELED: 6,
};

function legacyScopeToTagFilter(scope?: DatabaseViewScope): ViewFilterRule | null {
  switch (scope) {
    case 'roots':
      return { id: 'flt_tag_pages', field: '$tags', operator: 'contains', value: '页面' };
    case 'tasks':
      return { id: 'flt_tag_tasks', field: '$tags', operator: 'contains', value: '任务' };
    case 'nodes':
      return { id: 'flt_tag_nodes', field: '$tags', operator: 'contains', value: '节点' };
    case 'views':
      return { id: 'flt_tag_views', field: '$tags', operator: 'contains', value: '视图' };
    default:
      return null;
  }
}

function normalizeViewConfigFilters(cfg: NodeViewConfig): NodeViewConfig {
  const rawFilters = Array.isArray(cfg?.filters)
    ? cfg.filters.filter((f): f is ViewFilterRule => Boolean(f && typeof f === 'object' && f.field))
    : [];
  const migratedFilters: ViewFilterRule[] = rawFilters.map((f) =>
    f.field === '$kind'
      ? {
          ...f,
          field: '$tags',
          operator: f.operator === 'eq' ? 'contains' : f.operator,
        }
      : f,
  );

  const hasSystemTagFilter = migratedFilters.some(
    (f) =>
      f.field === '$tags' &&
      typeof f.value === 'string' &&
      isSystemTag(f.value.trim()),
  );
  let filters = migratedFilters;
  if (!hasSystemTagFilter && cfg?.scope && cfg.scope !== 'all') {
    const injected = legacyScopeToTagFilter(cfg.scope);
    if (injected) {
      filters = [injected, ...migratedFilters];
    }
  }

  const columns = (Array.isArray(cfg?.columns) ? cfg.columns : []).filter(
    (c): c is ViewColumnConfig =>
      Boolean(c && typeof c === 'object' && c.field && c.field !== '$kind' && c.field !== '$props'),
  );
  const sorts = (Array.isArray(cfg?.sorts) ? cfg.sorts : []).filter(
    (s): s is ViewSortRule =>
      Boolean(s && typeof s === 'object' && s.field && s.field !== '$kind' && s.field !== '$props'),
  );
  const groupBy =
    cfg?.groupBy === '$kind' ? '$tags' : cfg?.groupBy === '$props' ? null : cfg?.groupBy ?? null;

  return {
    ...cfg,
    layout: cfg?.layout === 'list' ? 'list' : 'table',
    scope: 'all',
    filters,
    columns,
    sorts,
    groupBy,
  };
}

/**
 * Partition custom PropertyDefs & system task fields for a view strictly by template schema:
 * - relevantIds: template properties of the view node / filtered #Supertags (own + inherited),
 *   plus properties explicitly visible or referenced in filters / sorts / groupBy.
 *   Unrelated tags' template properties on matching rows are NOT leaked into this view.
 * - otherIds: remaining properties not belonging to this view's schema.
 * - taskFieldsRelevant: whether `#任务` built-in fields ($status/$priority/$scheduled/$deadline)
 *   belong to this view's tag/inheritance scope.
 */
export function getRelevantPropertyIdsForView(
  db: InwardDB,
  view: DatabaseView,
  _rows: TableRow[] = [],
): { relevantIds: string[]; otherIds: string[]; taskFieldsRelevant: boolean } {
  const relevantSet = new Set<string>();
  const relevantOrdered: string[] = [];

  const add = (pid: string) => {
    if (db.propertyDefs[pid] && !relevantSet.has(pid)) {
      relevantSet.add(pid);
      relevantOrdered.push(pid);
    }
  };

  // 1. Template properties (own + inherited) of the view node itself (if it's a root tag/view node)
  const viewNode = db.nodes[view.id];
  if (viewNode && !viewNode.deletedAt && viewNode.parentId === null) {
    for (const pid of getEffectiveSchemaForTagNode(db, viewNode.id).allPropertyIds) {
      add(pid);
    }
  }

  // 2. Template properties (own + inherited) of filtered #Supertags
  for (const pid of getSchemaPropertyIdsForFilters(db, view.filters)) {
    add(pid);
  }

  // 3. Properties explicitly visible or referenced in filters / sorts / groupBy
  for (const c of view.columns) {
    if (c.visible) add(c.field);
  }
  for (const f of view.filters) add(f.field);
  for (const s of view.sorts) add(s.field);
  if (view.groupBy) add(view.groupBy);

  const otherIds = Object.values(db.propertyDefs)
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((p) => p.id)
    .filter((pid) => !relevantSet.has(pid));

  const taskFieldsRelevant =
    (viewNode &&
      !viewNode.deletedAt &&
      (viewNode.id === DEFAULT_TASKS_VIEW_ID ||
        getTagAncestorIds(db, viewNode.id).includes(DEFAULT_TASKS_VIEW_ID))) ||
    view.filters.some((f) => {
      if (isTaskBuiltInField(f.field)) return true;
      if (
        f.field === '$tags' &&
        (f.operator === 'eq' || f.operator === 'contains') &&
        typeof f.value === 'string'
      ) {
        const tagName = f.value.trim().replace(/^#/, '');
        if (tagName === '任务') return true;
        const tagNode = findTagNodeByName(db, tagName);
        if (tagNode && getTagAncestorIds(db, tagNode.id).includes(DEFAULT_TASKS_VIEW_ID)) {
          return true;
        }
      }
      return false;
    }) ||
    view.columns.some((c) => c.visible && isTaskBuiltInField(c.field));

  return { relevantIds: relevantOrdered, otherIds, taskFieldsRelevant };
}

export function buildDefaultViewConfig(
  db: InwardDB,
  preset: DatabaseViewScope = 'all',
  overrides?: Partial<NodeViewConfig>,
): NodeViewConfig {
  const baseFilters = overrides?.filters ?? [];
  const hasSystemTag = baseFilters.some(
    (f) =>
      f.field === '$tags' &&
      typeof f.value === 'string' &&
      isSystemTag(f.value.trim()),
  );
  const injectedTag = !hasSystemTag ? legacyScopeToTagFilter(preset) : null;
  const finalFilters = injectedTag ? [injectedTag, ...baseFilters] : baseFilters;
  const schemaPropIds = getSchemaPropertyIdsForFilters(db, finalFilters);

  const defaultCols: ViewColumnConfig[] =
    preset === 'tasks'
      ? [
          { field: '$title', visible: true },
          { field: '$status', visible: true },
          { field: '$priority', visible: true },
          { field: '$scheduled', visible: true },
          { field: '$duration', visible: true },
          { field: '$startedAt', visible: false },
          { field: '$endedAt', visible: false },
          { field: '$deadline', visible: false },
          { field: '$tags', visible: false },
          { field: '$root', visible: true },
        ]
      : preset === 'roots'
        ? [
            { field: '$title', visible: true },
            { field: '$tags', visible: true },
            { field: '$backlinks', visible: true },
            { field: '$updatedAt', visible: true },
            { field: '$children', visible: false },
          ]
        : preset === 'views'
          ? [
              { field: '$title', visible: true },
              { field: '$root', visible: true },
              { field: '$updatedAt', visible: true },
            ]
          : schemaPropIds.length > 0
            ? [
                { field: '$title', visible: true },
                ...schemaPropIds.slice(0, 4).map((pid) => ({ field: pid, visible: true })),
                { field: '$root', visible: true },
                { field: '$updatedAt', visible: false },
              ]
            : [
                { field: '$title', visible: true },
                { field: '$tags', visible: true },
                { field: '$root', visible: true },
                { field: '$updatedAt', visible: true },
              ];

  const defaultSorts: ViewSortRule[] =
    preset === 'tasks'
      ? [
          { field: '$priority', direction: 'desc' },
          { field: '$scheduled', direction: 'asc' },
        ]
      : [{ field: '$updatedAt', direction: 'desc' }];

  return normalizeViewConfigFilters({
    scope: 'all',
    layout: overrides?.layout ?? 'table',
    filters: finalFilters,
    sorts: overrides?.sorts ?? defaultSorts,
    groupBy:
      overrides?.groupBy !== undefined
        ? overrides.groupBy
        : preset === 'tasks'
          ? '$status'
          : null,
    columns: overrides?.columns ?? defaultCols,
  });
}

/**
 * Ensure all 6 canonical system tag nodes (`任务`, `所有页面`, `节点`, `日记`, `视图`, `标签`)
 * exist as real top-level InwardNodes. Only `任务` and `所有页面` are favorited by default.
 */
export function ensureSystemViewNodes(db: InwardDB): InwardDB {
  let nextNodes = db.nodes;
  let changed = false;

  const ensureOne = (
    id: string,
    title: string,
    systemTag: SystemTag,
    preset: DatabaseViewScope,
    defaultFavorited: boolean,
    createdAt: number,
  ) => {
    const existing = nextNodes[id];
    if (existing && !existing.deletedAt && existing.viewConfig) {
      const needsTitleMigration =
        id === DEFAULT_ALL_PAGES_VIEW_ID && existing.content === '所有页面';
      if (
        !existing.isSystem ||
        existing.systemTag !== systemTag ||
        needsTitleMigration
      ) {
        if (!changed) {
          nextNodes = { ...nextNodes };
          changed = true;
        }
        nextNodes[id] = {
          ...existing,
          isSystem: true,
          systemTag,
          ...(needsTitleMigration
            ? { content: title, normalizedTitle: normalizeTitle(title) }
            : {}),
        };
      }
      return;
    }
    if (!changed) {
      nextNodes = { ...nextNodes };
      changed = true;
    }
    const defaultFilter: ViewFilterRule = {
      id: `flt_sys_${systemTag}`,
      field: '$tags',
      operator: 'contains',
      value: systemTag,
    };
    const viewConfig =
      preset === 'tasks' || preset === 'roots' || preset === 'views'
        ? buildDefaultViewConfig(db, preset)
        : systemTag === '标签'
          ? buildDefaultViewConfig(db, 'all', {
              filters: [defaultFilter],
              columns: [
                { field: '$title', visible: true },
                { field: '$tags', visible: true },
                { field: '$backlinks', visible: true },
                { field: '$updatedAt', visible: true },
              ],
            })
          : buildDefaultViewConfig(db, 'all', {
              filters: [defaultFilter],
            });

    nextNodes[id] = {
      id,
      parentId: null,
      rootId: id,
      children: existing?.children ?? [],
      content: existing?.content || title,
      normalizedTitle: normalizeTitle(existing?.content || title),
      isJournal: false,
      favorited: existing?.favorited ?? defaultFavorited,
      isSystem: true,
      systemTag,
      viewConfig,
      collapsed: false,
      refs: [],
      nodeRefs: [],
      tags: existing?.tags ?? [],
      properties: existing?.properties ?? {},
      schemaPropertyIds: existing?.schemaPropertyIds,
      extendsTagIds: existing?.extendsTagIds,
      createdAt,
      updatedAt: existing?.updatedAt ?? createdAt,
      deletedAt: null,
    };
  };

  ensureOne(DEFAULT_TASKS_VIEW_ID, '任务', '任务', 'tasks', true, 1);
  ensureOne(DEFAULT_ALL_PAGES_VIEW_ID, '页面', '页面', 'roots', true, 2);
  ensureOne(SYSTEM_TAG_NODE_IDS['节点'], '节点', '节点', 'nodes', false, 3);
  ensureOne(SYSTEM_TAG_NODE_IDS['日记'], '日记', '日记', 'all', false, 4);
  ensureOne(SYSTEM_TAG_NODE_IDS['视图'], '视图', '视图', 'views', false, 5);
  ensureOne(SYSTEM_TAG_NODE_IDS['标签'], '标签', '标签', 'all', false, 6);

  return changed ? { ...db, nodes: nextNodes } : db;
}

/**
 * Normalize raw persisted/imported DB snapshots and seamlessly migrate any legacy `views` table
 * into unified view nodes inside `db.nodes`.
 */
export function normalizeInwardDB(
  raw: unknown,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const { now } = resolveCtx(ctx);
  const input = (raw && typeof raw === 'object' ? raw : {}) as {
    nodes?: Record<string, InwardNode>;
    propertyDefs?: Record<string, PropertyDef>;
    views?: Record<string, DatabaseView>;
  };

  const nextNodes: Record<string, InwardNode> = { ...(input.nodes ?? {}) };
  const propertyDefs: Record<string, PropertyDef> = { ...(input.propertyDefs ?? {}) };

  // Migrate legacy db.views entries into db.nodes (idempotent)
  if (input.views && typeof input.views === 'object') {
    for (const [vid, legacyView] of Object.entries(input.views)) {
      if (!legacyView) continue;
      if (vid.startsWith('__tag_view_')) {
        const tagNodeId = vid.slice('__tag_view_'.length);
        const tagNode = nextNodes[tagNodeId];
        if (tagNode && !tagNode.tagViewConfig) {
          nextNodes[tagNodeId] = {
            ...tagNode,
            tagViewConfig: {
              scope: legacyView.scope,
              layout: legacyView.layout,
              filters: legacyView.filters ?? [],
              sorts: legacyView.sorts ?? [],
              groupBy: legacyView.groupBy ?? null,
              columns: legacyView.columns ?? [],
            },
          };
        }
        continue;
      }

      if (!nextNodes[vid]) {
        const isSys =
          vid === DEFAULT_TASKS_VIEW_ID || vid === DEFAULT_ALL_PAGES_VIEW_ID;
        const title =
          legacyView.name ||
          (vid === DEFAULT_TASKS_VIEW_ID
            ? '任务'
            : vid === DEFAULT_ALL_PAGES_VIEW_ID
              ? '页面'
              : '未命名视图');
        nextNodes[vid] = {
          id: vid,
          parentId: null,
          rootId: vid,
          children: [],
          content: title,
          normalizedTitle: normalizeTitle(title),
          isJournal: false,
          favorited: legacyView.favorited ?? isSys,
          isSystem: isSys,
          viewConfig: {
            scope: legacyView.scope,
            layout: legacyView.layout ?? 'table',
            filters: legacyView.filters ?? [],
            sorts: legacyView.sorts ?? [],
            groupBy: legacyView.groupBy ?? null,
            columns: legacyView.columns ?? [],
          },
          collapsed: false,
          refs: [],
          nodeRefs: [],
          tags: [],
          properties: {},
          createdAt: legacyView.createdAt ?? now,
          updatedAt: legacyView.updatedAt ?? now,
          deletedAt: null,
        };
      }
    }
  }

  // Sanitize node fields and normalize any existing viewConfig / tagViewConfig
  for (const [id, n] of Object.entries(nextNodes)) {
    if (!n || typeof n !== 'object') {
      delete nextNodes[id];
      continue;
    }
    let nextNode = n;
    const needsFieldFix =
      typeof n.id !== 'string' ||
      typeof n.content !== 'string' ||
      !Array.isArray(n.children) ||
      !Array.isArray(n.refs) ||
      !Array.isArray(n.nodeRefs) ||
      !Array.isArray(n.tags) ||
      !n.properties ||
      typeof n.properties !== 'object' ||
      typeof n.rootId !== 'string';
    if (needsFieldFix) {
      const nodeId = typeof n.id === 'string' && n.id ? n.id : id;
      nextNode = {
        ...nextNode,
        id: nodeId,
        parentId: n.parentId ?? null,
        rootId: typeof n.rootId === 'string' && n.rootId ? n.rootId : n.parentId ?? nodeId,
        content: typeof n.content === 'string' ? n.content : '',
        children: Array.isArray(n.children) ? n.children : [],
        refs: Array.isArray(n.refs) ? n.refs : [],
        nodeRefs: Array.isArray(n.nodeRefs) ? n.nodeRefs : [],
        tags: Array.isArray(n.tags) ? n.tags : [],
        properties: n.properties && typeof n.properties === 'object' ? n.properties : {},
        collapsed: Boolean(n.collapsed),
        createdAt: typeof n.createdAt === 'number' ? n.createdAt : now,
        updatedAt: typeof n.updatedAt === 'number' ? n.updatedAt : now,
      };
    }
    // Migrate legacy inline `#tag` tokens out of child node content into structured `node.tags`
    // so editing child nodes stays free of inline `#tag` syntax noise
    if (nextNode.parentId !== null && !nextNode.deletedAt && nextNode.content.includes('#')) {
      const { cleaned, tags: inlineTags } = stripInlineTagsFromContent(nextNode.content);
      if (inlineTags.length > 0 && cleaned !== nextNode.content) {
        const mergedTags = Array.from(new Set([...nextNode.tags, ...inlineTags]));
        nextNode = {
          ...nextNode,
          content: cleaned,
          tags: mergedTags,
          refs: Array.from(new Set([...extractPageRefs(cleaned), ...mergedTags])),
        };
      }
    }
    if (nextNode.viewConfig) {
      nextNode = {
        ...nextNode,
        viewConfig: normalizeViewConfigFilters(nextNode.viewConfig),
      };
    }
    if (nextNode.tagViewConfig) {
      nextNode = {
        ...nextNode,
        tagViewConfig: normalizeViewConfigFilters(nextNode.tagViewConfig),
      };
    }
    if (nextNode !== n) nextNodes[id] = nextNode;
  }

  return ensureSystemViewNodes({
    version: 2,
    nodes: nextNodes,
    propertyDefs,
  });
}

/**
 * Project a view InwardNode into a clean DatabaseView without bloating columns with unrelated global properties.
 */
export function nodeToDatabaseView(
  _db: InwardDB,
  node: InwardNode | undefined | null,
): DatabaseView | null {
  if (!node || !node.viewConfig) return null;
  const cfg = normalizeViewConfigFilters(node.viewConfig);
  return {
    id: node.id,
    name: node.content || '未命名视图',
    favorited: Boolean(node.favorited),
    scope: cfg.scope,
    layout: cfg.layout,
    filters: cfg.filters,
    sorts: cfg.sorts,
    groupBy: cfg.groupBy,
    columns: cfg.columns,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
  };
}

export function getDefaultAllPagesView(db: InwardDB): DatabaseView {
  const existing = db.nodes[DEFAULT_ALL_PAGES_VIEW_ID];
  const projected = nodeToDatabaseView(db, existing);
  if (projected) return projected;
  const cfg = buildDefaultViewConfig(db, 'roots');
  return {
    id: DEFAULT_ALL_PAGES_VIEW_ID,
    name: '所有页面',
    favorited: true,
    ...cfg,
    createdAt: 2,
    updatedAt: 2,
  };
}

export function getDefaultTasksView(db: InwardDB): DatabaseView {
  const existing = db.nodes[DEFAULT_TASKS_VIEW_ID];
  const projected = nodeToDatabaseView(db, existing);
  if (projected) return projected;
  const cfg = buildDefaultViewConfig(db, 'tasks');
  return {
    id: DEFAULT_TASKS_VIEW_ID,
    name: '任务',
    favorited: true,
    ...cfg,
    createdAt: 1,
    updatedAt: 1,
  };
}

export function getTagAggregationView(
  db: InwardDB,
  tagRootNode: InwardNode,
): DatabaseView {
  const tagNorm = tagRootNode.normalizedTitle ?? normalizeTitle(tagRootNode.content);
  const schemaPropIds = getEffectiveSchemaForTagNode(db, tagRootNode.id).allPropertyIds;
  const saved = tagRootNode.tagViewConfig;

  if (saved) {
    const known = new Set(saved.columns.map((c) => c.field));
    const missingSchemaCols: ViewColumnConfig[] = schemaPropIds
      .filter((pid) => !known.has(pid))
      .map((pid) => ({ field: pid, visible: true }));
    return {
      id: `__tag_view_${tagRootNode.id}`,
      name: `#${tagRootNode.content}`,
      favorited: false,
      ...saved,
      columns:
        missingSchemaCols.length > 0
          ? [...saved.columns, ...missingSchemaCols]
          : saved.columns,
      createdAt: tagRootNode.createdAt,
      updatedAt: tagRootNode.updatedAt,
    };
  }

  return {
    id: `__tag_view_${tagRootNode.id}`,
    name: `#${tagRootNode.content}`,
    scope: 'all',
    layout: 'table',
    favorited: false,
    filters: [
      {
        id: '__tag_fixed__',
        field: '$tags',
        operator: 'contains',
        value: tagNorm,
      },
    ],
    sorts: [{ field: '$updatedAt', direction: 'desc' }],
    groupBy: null,
    columns: [
      { field: '$title', visible: true },
      ...schemaPropIds.map((pid) => ({ field: pid, visible: true })),
      { field: '$root', visible: true },
      { field: '$updatedAt', visible: true },
    ],
    createdAt: tagRootNode.createdAt,
    updatedAt: tagRootNode.updatedAt,
  };
}

/**
 * Create a unified View Node:
 * - parentId omitted / null -> top-level standalone View Node (linkable via [[name]], favoritable)
 * - parentId provided -> inline embedded View Node inside an outline tree
 */
export function createViewNode(
  db: InwardDB,
  input: {
    name: string;
    scope?: DatabaseViewScope;
    parentId?: string | null;
    afterNodeId?: string;
    layout?: 'table' | 'list';
    favorited?: boolean;
    filters?: ViewFilterRule[];
    sorts?: ViewSortRule[];
    groupBy?: string | null;
    columns?: ViewColumnConfig[];
  },
  ctx?: Partial<PureCtx>,
): { db: InwardDB; node: InwardNode; view: DatabaseView } {
  const resolved = resolveCtx(ctx);
  const now = resolved.now;
  const id = resolved.nextId();
  const parentId = input.parentId ?? null;
  const trimmedName = input.name.trim() || '新建视图';
  const viewConfig = buildDefaultViewConfig(db, input.scope ?? 'all', {
    layout: input.layout,
    filters: input.filters,
    sorts: input.sorts,
    groupBy: input.groupBy,
    columns: input.columns,
  });

  if (parentId === null) {
    const node: InwardNode = {
      id,
      parentId: null,
      rootId: id,
      children: [],
      content: trimmedName,
      normalizedTitle: normalizeTitle(trimmedName),
      isJournal: false,
      favorited: input.favorited ?? true,
      viewConfig,
      collapsed: false,
      refs: [],
      nodeRefs: [],
      tags: [],
      properties: {},
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    const nextDb: InwardDB = {
      ...db,
      nodes: { ...db.nodes, [id]: node },
    };
    return {
      db: nextDb,
      node,
      view: nodeToDatabaseView(nextDb, node)!,
    };
  }

  const parent = db.nodes[parentId];
  if (!parent || parent.deletedAt) {
    return createViewNode(db, { ...input, parentId: null }, resolved);
  }

  const node: InwardNode = {
    id,
    parentId,
    rootId: parent.rootId,
    children: [],
    content: trimmedName,
    favorited: Boolean(input.favorited),
    viewConfig,
    collapsed: false,
    refs: [],
    nodeRefs: [],
    tags: [],
    properties: {},
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  const nextChildren = [...parent.children];
  if (input.afterNodeId) {
    const idx = nextChildren.indexOf(input.afterNodeId);
    if (idx >= 0) nextChildren.splice(idx + 1, 0, id);
    else nextChildren.push(id);
  } else {
    nextChildren.push(id);
  }

  const nextDb: InwardDB = {
    ...db,
    nodes: {
      ...db.nodes,
      [id]: node,
      [parentId]: {
        ...parent,
        children: nextChildren,
        collapsed: false,
        updatedAt: now,
      },
    },
  };
  return {
    db: nextDb,
    node,
    view: nodeToDatabaseView(nextDb, node)!,
  };
}

/**
 * Reversible toggle of live multi-dimensional view table capability on any non-journal, non-system node.
 */
export function toggleNodeViewConfig(
  db: InwardDB,
  nodeId: string,
  ctx?: Partial<PureCtx>,
): { db: InwardDB; enabled: boolean } {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt || node.isSystem || isJournalNode(node)) {
    return { db, enabled: Boolean(node?.viewConfig) };
  }
  const resolved = resolveCtx(ctx);
  const now = resolved.now;
  if (node.viewConfig) {
    const nextNodes: Record<string, InwardNode> = { ...db.nodes };
    let nextChildren = node.children;
    if (node.parentId === null && nextChildren.length === 0) {
      const firstChild = makeChildNode(node.id, node.id, '', now, undefined, resolved);
      nextNodes[firstChild.id] = firstChild;
      nextChildren = [firstChild.id];
    }
    const nextNode: InwardNode = {
      ...node,
      children: nextChildren,
      updatedAt: now,
    };
    delete nextNode.viewConfig;
    nextNodes[nodeId] = nextNode;
    return {
      db: { ...db, nodes: nextNodes },
      enabled: false,
    };
  }

  return {
    db: {
      ...db,
      nodes: {
        ...db.nodes,
        [nodeId]: {
          ...node,
          viewConfig: buildDefaultViewConfig(db, 'all'),
          collapsed: false,
          updatedAt: now,
        },
      },
    },
    enabled: true,
  };
}

/**
 * Update view configuration (or Supertag tagViewConfig when viewId starts with `__tag_view_`).
 */
export function updateNodeViewConfig(
  db: InwardDB,
  viewId: string,
  patch: Partial<Omit<DatabaseView, 'id' | 'createdAt'>>,
  baseViewFallback?: DatabaseView,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const { now } = resolveCtx(ctx);
  if (viewId.startsWith('__tag_view_')) {
    const tagNodeId = viewId.slice('__tag_view_'.length);
    const tagNode = db.nodes[tagNodeId];
    if (!tagNode || tagNode.deletedAt) return db;
    const base = baseViewFallback ?? getTagAggregationView(db, tagNode);
    const nextCfg: NodeViewConfig = {
      scope: patch.scope ?? base.scope,
      layout: patch.layout ?? base.layout,
      filters: patch.filters ?? base.filters,
      sorts: patch.sorts ?? base.sorts,
      groupBy: patch.groupBy !== undefined ? patch.groupBy : base.groupBy,
      columns: patch.columns ?? base.columns,
    };
    return {
      ...db,
      nodes: {
        ...db.nodes,
        [tagNodeId]: {
          ...tagNode,
          tagViewConfig: nextCfg,
          updatedAt: now,
        },
      },
    };
  }

  let workingDb = db;
  if (
    !workingDb.nodes[viewId] &&
    (viewId === DEFAULT_ALL_PAGES_VIEW_ID || viewId === DEFAULT_TASKS_VIEW_ID)
  ) {
    workingDb = ensureSystemViewNodes(workingDb);
  }

  const node = workingDb.nodes[viewId];
  if (!node || node.deletedAt) return db;

  const baseCfg =
    node.viewConfig ??
    (baseViewFallback
      ? {
          scope: baseViewFallback.scope,
          layout: baseViewFallback.layout,
          filters: baseViewFallback.filters,
          sorts: baseViewFallback.sorts,
          groupBy: baseViewFallback.groupBy,
          columns: baseViewFallback.columns,
        }
      : buildDefaultViewConfig(workingDb, 'all'));

  let nextColumns = patch.columns ?? baseCfg.columns;
  const nextFilters = patch.filters ?? baseCfg.filters;

  // When filters change to include a Supertag or #任务, auto-surface its schema columns if not already tracked
  if (patch.filters && !patch.columns) {
    const known = new Set(nextColumns.map((c) => c.field));
    const additions: ViewColumnConfig[] = [];
    for (const pid of getSchemaPropertyIdsForFilters(workingDb, nextFilters)) {
      if (!known.has(pid)) {
        known.add(pid);
        additions.push({ field: pid, visible: true });
      }
    }
    const filtersTasks = nextFilters.some(
      (f) =>
        f.field === '$tags' &&
        (f.operator === 'eq' || f.operator === 'contains') &&
        typeof f.value === 'string' &&
        f.value.trim() === '任务',
    );
    if (filtersTasks) {
      for (const taskCol of ['$status', '$priority', '$scheduled']) {
        if (!known.has(taskCol)) {
          known.add(taskCol);
          additions.push({ field: taskCol, visible: true });
        }
      }
    }
    if (additions.length > 0) {
      // Insert schema columns right after $title so they're immediately visible
      const titleIdx = nextColumns.findIndex((c) => c.field === '$title');
      if (titleIdx >= 0) {
        nextColumns = [
          ...nextColumns.slice(0, titleIdx + 1),
          ...additions,
          ...nextColumns.slice(titleIdx + 1),
        ];
      } else {
        nextColumns = [...nextColumns, ...additions];
      }
    }
  }

  const nextCfg: NodeViewConfig = normalizeViewConfigFilters({
    scope: patch.scope ?? baseCfg.scope,
    layout: patch.layout ?? baseCfg.layout,
    filters: nextFilters,
    sorts: patch.sorts ?? baseCfg.sorts,
    groupBy: patch.groupBy !== undefined ? patch.groupBy : baseCfg.groupBy,
    columns: nextColumns,
  });

  const nextContent = patch.name !== undefined ? patch.name : node.content;
  return {
    ...workingDb,
    nodes: {
      ...workingDb.nodes,
      [viewId]: {
        ...node,
        content: nextContent,
        ...(node.parentId === null ? { normalizedTitle: normalizeTitle(nextContent) } : {}),
        ...(patch.favorited !== undefined ? { favorited: patch.favorited } : {}),
        viewConfig: nextCfg,
        updatedAt: now,
      },
    },
  };
}

export function getAllViewNodes(db: InwardDB): InwardNode[] {
  return Object.values(db.nodes)
    .filter((n) => !n.deletedAt && Boolean(n.viewConfig))
    .sort((a, b) => {
      if (a.id === DEFAULT_TASKS_VIEW_ID) return -1;
      if (b.id === DEFAULT_TASKS_VIEW_ID) return 1;
      if (a.id === DEFAULT_ALL_PAGES_VIEW_ID) return -1;
      if (b.id === DEFAULT_ALL_PAGES_VIEW_ID) return 1;
      return a.createdAt - b.createdAt;
    });
}

export function isBuiltInViewId(viewId: string): boolean {
  return viewId === DEFAULT_ALL_PAGES_VIEW_ID || viewId === DEFAULT_TASKS_VIEW_ID;
}

/**
 * Extract raw comparable value for a built-in field or custom PropertyDef.id from a TableRow.
 */
export function getRowFieldValue(
  db: InwardDB,
  row: TableRow,
  field: string,
  tagUsageSet?: Set<string>,
  ctx?: Partial<PureCtx>,
): PropertyValue {
  switch (field) {
    case '$title':
      return row.displayTitle;
    case '$tags': {
      const sys = getNodeKinds(db, row.node, tagUsageSet);
      const merged: string[] = [];
      const seen = new Set<string>();
      const pushTag = (t: string) => {
        if (t && !seen.has(t)) {
          seen.add(t);
          merged.push(t);
        }
      };

      for (const t of row.tags) pushTag(t);
      for (const s of sys) pushTag(s);

      // Polymorphic Supertag inheritance: if a node has #ChildTag and #ChildTag extends #ParentTag
      // (potentially multiple parents), queries filtering `$tags contains ParentTag` include this node.
      // Exclude the default meta-base `标签` here so instances of a tag are not mistaken for tag definitions.
      const baseSnapshot = [...merged];
      for (const tagName of baseSnapshot) {
        const tagNode = findTagNodeByName(db, tagName);
        if (!tagNode) continue;
        for (const ancId of getTagAncestorIds(db, tagNode.id, {
          includeDefaultTagBase: false,
        })) {
          const anc = db.nodes[ancId];
          if (!anc || anc.deletedAt) continue;
          if (anc.systemTag) pushTag(anc.systemTag);
          const ancNorm = anc.normalizedTitle ?? normalizeTitle(anc.content);
          pushTag(ancNorm);
        }
      }
      return merged;
    }
    case '$root':
      return row.isRoot ? null : getNodeDisplayTitle(row.root);
    case '$status':
      return row.status;
    case '$priority':
      return row.node.priority ?? null;
    case '$scheduled':
      return row.node.scheduled ?? null;
    case '$deadline':
      return row.node.deadline ?? null;
    case '$duration':
      return getNodeTrackedMs(row.node, undefined, ctx);
    case '$startedAt':
      return getNodeTimeBounds(row.node).startedAt;
    case '$endedAt':
      return getNodeTimeBounds(row.node).endedAt;
    case '$progress':
      return row.progress.total > 0 ? row.progress.done / row.progress.total : null;
    case '$backlinks':
      return row.backlinksCount;
    case '$children':
      return row.childCount;
    case '$updatedAt':
      return row.node.updatedAt;
    case '$createdAt':
      return row.node.createdAt;
    default: {
      const val = row.node.properties?.[field];
      if (val === undefined) return null;
      if (db.propertyDefs[field]?.type === 'node_link' && typeof val === 'string') {
        const linked = db.nodes[val];
        return linked && !linked.deletedAt ? getNodeDisplayTitle(linked) : null;
      }
      return val;
    }
  }
}

function isEmptyVal(val: PropertyValue): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'string') return val.trim() === '';
  if (Array.isArray(val)) return val.length === 0;
  return false;
}

export function matchesFilterRule(
  db: InwardDB,
  row: TableRow,
  rule: ViewFilterRule,
  tagUsageSet?: Set<string>,
  ctx?: Partial<PureCtx>,
): boolean {
  const val = getRowFieldValue(db, row, rule.field, tagUsageSet, ctx);
  const op: FilterOperator = rule.operator;
  const target = rule.value ?? null;

  if (op === 'is_empty') return isEmptyVal(val);
  if (op === 'is_not_empty') return !isEmptyVal(val);

  if (op === 'eq') {
    if (Array.isArray(val)) {
      if (typeof target === 'string') {
        const normT = normalizeTitle(target);
        return val.some((item) => normalizeTitle(item) === normT);
      }
      return false;
    }
    if (
      (rule.field === '$scheduled' || rule.field === '$deadline') &&
      typeof val === 'string' &&
      typeof target === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(target.trim())
    ) {
      return val.slice(0, 10) === target.trim();
    }
    if (typeof val === 'string' && typeof target === 'string') {
      return normalizeTitle(val) === normalizeTitle(target);
    }
    return val === target;
  }

  if (op === 'neq') {
    if (Array.isArray(val)) {
      if (typeof target === 'string') {
        const normT = normalizeTitle(target);
        return !val.some((item) => normalizeTitle(item) === normT);
      }
      return true;
    }
    if (typeof val === 'string' && typeof target === 'string') {
      return normalizeTitle(val) !== normalizeTitle(target);
    }
    return val !== target;
  }

  if (op === 'contains') {
    const q = typeof target === 'string' ? target.trim().toLowerCase() : String(target ?? '').toLowerCase();
    if (!q) return true;
    if (Array.isArray(val)) {
      return val.some((item) => item.toLowerCase().includes(q));
    }
    if (typeof val === 'string') {
      return val.toLowerCase().includes(q);
    }
    return false;
  }

  if (op === 'gt' || op === 'lt') {
    if (isEmptyVal(val) || isEmptyVal(target)) return false;
    if (typeof val === 'number' && typeof target === 'number') {
      return op === 'gt' ? val > target : val < target;
    }
    const sa = String(val);
    const sb = String(target);
    return op === 'gt' ? sa.localeCompare(sb) > 0 : sa.localeCompare(sb) < 0;
  }

  return true;
}

function compareValues(
  field: string,
  a: PropertyValue,
  b: PropertyValue,
): number {
  const emptyA = isEmptyVal(a);
  const emptyB = isEmptyVal(b);
  if (emptyA && emptyB) return 0;
  if (emptyA) return 1; // Always sort empty values to bottom
  if (emptyB) return -1;

  if (field === '$priority') {
    const pa = PRIORITY_RANK[a as TaskPriority] ?? 0;
    const pb = PRIORITY_RANK[b as TaskPriority] ?? 0;
    return pa - pb;
  }
  if (field === '$status') {
    const sa = STATUS_RANK[a as TodoStatus] ?? 99;
    const sb = STATUS_RANK[b as TodoStatus] ?? 99;
    return sa - sb;
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  if (typeof a === 'boolean' && typeof b === 'boolean') {
    return Number(a) - Number(b);
  }
  const strA = Array.isArray(a) ? a.join(', ') : String(a);
  const strB = Array.isArray(b) ? b.join(', ') : String(b);
  return strA.localeCompare(strB, 'zh-CN');
}

function formatGroupLabel(
  db: InwardDB,
  field: string,
  val: PropertyValue,
): { key: string; label: string } {
  if (isEmptyVal(val)) {
    return { key: '__empty__', label: '未设置' };
  }
  if (field === '$status' && typeof val === 'string') {
    return {
      key: val,
      label: STATUS_LABELS[val as TodoStatus] ?? val,
    };
  }
  if (field === '$priority' && typeof val === 'string') {
    return {
      key: val,
      label: PRIORITY_LABELS[val as TaskPriority] ?? val,
    };
  }
  if ((field === '$tags' || field === '$kind') && Array.isArray(val)) {
    const first = val[0];
    return { key: first, label: first };
  }
  if (typeof val === 'boolean') {
    return { key: String(val), label: val ? '已勾选' : '未勾选' };
  }
  if (Array.isArray(val)) {
    const first = val[0];
    return { key: first, label: first };
  }
  const str = String(val);
  if (db.propertyDefs[field]?.type === 'node_link') {
    return { key: str, label: str };
  }
  return { key: str, label: str };
}

/**
 * Single-pass index computation for backlinks and root-aggregated tags so table queries run in O(N).
 */
function buildNodeMetrics(db: InwardDB): {
  rootBacklinkCount: Map<string, number>;
  nodeBacklinkCount: Map<string, number>;
  rootAggTags: Map<string, Set<string>>;
  rootNonEmptyChildren: Map<string, number>;
} {
  const rootBacklinkCount = new Map<string, number>();
  const nodeBacklinkCount = new Map<string, number>();
  const rootAggTags = new Map<string, Set<string>>();
  const rootNonEmptyChildren = new Map<string, number>();

  const titleToRootId = new Map<string, string>();
  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt) continue;
    if (n.parentId === null) {
      const norm = n.normalizedTitle ?? normalizeTitle(n.content);
      titleToRootId.set(norm, n.id);
      if (n.tags.length > 0) {
        const set = new Set<string>(n.tags);
        rootAggTags.set(n.id, set);
      }
    }
  }

  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt || n.parentId === null) continue;
    const owner = db.nodes[n.rootId];
    if (!owner || owner.deletedAt) continue;

    if (n.content.trim().length > 0) {
      rootNonEmptyChildren.set(n.rootId, (rootNonEmptyChildren.get(n.rootId) ?? 0) + 1);
    }

    if (n.tags.length > 0) {
      let tagSet = rootAggTags.get(n.rootId);
      if (!tagSet) {
        tagSet = new Set<string>();
        rootAggTags.set(n.rootId, tagSet);
      }
      for (const t of n.tags) tagSet.add(t);
    }

    for (const refNorm of n.refs) {
      const targetRootId = titleToRootId.get(refNorm);
      if (targetRootId && targetRootId !== n.rootId) {
        rootBacklinkCount.set(targetRootId, (rootBacklinkCount.get(targetRootId) ?? 0) + 1);
      }
    }
    for (const refNodeId of n.nodeRefs) {
      if (refNodeId !== n.id) {
        nodeBacklinkCount.set(refNodeId, (nodeBacklinkCount.get(refNodeId) ?? 0) + 1);
      }
    }
  }

  return {
    rootBacklinkCount,
    nodeBacklinkCount,
    rootAggTags,
    rootNonEmptyChildren,
  };
}

export function buildTableRow(
  db: InwardDB,
  node: InwardNode,
  _todayStr: string,
  metrics?: ReturnType<typeof buildNodeMetrics>,
  aggregateChildTagsOnRoot = true,
  ctx?: Partial<PureCtx>,
): TableRow | null {
  if (node.deletedAt) return null;
  const root = db.nodes[node.rootId];
  if (!root || root.deletedAt) return null;

  const resolved = resolveCtx(ctx);
  const nowDate = new Date(resolved.now);
  const isRoot = node.parentId === null;
  const { status, rest } = isRoot
    ? { status: null, rest: node.content }
    : parseTodoPrefix(node.content);
  const isOverdue = Boolean(
    status &&
      status !== 'DONE' &&
      status !== 'CANCELED' &&
      (isScheduleOverdue(node.scheduled, nowDate, resolved) ||
        isScheduleOverdue(node.deadline, nowDate, resolved)),
  );

  const m = metrics ?? buildNodeMetrics(db);
  const tags =
    isRoot && aggregateChildTagsOnRoot
      ? Array.from(m.rootAggTags.get(node.id) ?? node.tags)
      : node.tags;
  const backlinksCount = isRoot
    ? m.rootBacklinkCount.get(node.id) ?? 0
    : m.nodeBacklinkCount.get(node.id) ?? 0;
  const childCount = isRoot
    ? m.rootNonEmptyChildren.get(node.id) ?? 0
    : node.children.filter((cid) => db.nodes[cid] && !db.nodes[cid].deletedAt).length;

  return {
    node,
    root,
    isRoot,
    displayTitle: isRoot ? getNodeDisplayTitle(node) : rest.trim() || node.content.trim(),
    status,
    isOverdue,
    tags,
    backlinksCount,
    childCount,
    progress: isRoot ? { total: 0, done: 0, noteCount: 0 } : getSubtaskProgress(db, node.id),
  };
}

/**
 * Unified multi-dimensional query pipeline:
 * Scope -> Filter -> Search -> Multi-Sort -> Group
 */
export function queryTableRows(
  db: InwardDB,
  view: DatabaseView,
  options?: {
    todayStr?: string;
    prefilteredNodes?: InwardNode[];
    searchKeyword?: string;
    excludeRootId?: string;
    excludeNodeIds?: Set<string>;
  },
  ctx?: Partial<PureCtx>,
): TableGroup[] {
  const resolved = resolveCtx(ctx);
  const todayStr = options?.todayStr ?? resolved.today;
  const normalizedView = normalizeViewConfigFilters(view);
  const filters = normalizedView.filters;
  const metrics = buildNodeMetrics(db);

  // Precompute all #tags used across the DB so getNodeKinds can identify Supertags in O(1)
  const tagUsageSet = new Set<string>();
  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt) continue;
    for (const t of n.tags) tagUsageSet.add(t);
  }

  const tagRules = filters.filter((f) => f.field === '$tags');
  const requestsSystemTag = (target: SystemTag) =>
    tagRules.some(
      (r) =>
        (r.operator === 'eq' || r.operator === 'contains') &&
        typeof r.value === 'string' &&
        r.value.trim().replace(/^#/, '') === target,
    );
  const explicitlyRequestsViews = requestsSystemTag('视图');
  const explicitlyRequestsJournals = requestsSystemTag('日记');
  const explicitlyRequestsTags = requestsSystemTag('标签');
  const hasExplicitFilters = filters.length > 0 || Boolean(options?.searchKeyword?.trim());

  let candidates: InwardNode[];
  if (options?.prefilteredNodes) {
    candidates = options.prefilteredNodes;
  } else {
    candidates = Object.values(db.nodes).filter((n) => {
      if (n.deletedAt) return false;
      if (n.id === view.id) return false;
      if (options?.excludeRootId && n.id === options.excludeRootId) return false;
      if (options?.excludeNodeIds?.has(n.id)) return false;
      const root = db.nodes[n.rootId];
      if (!root || root.deletedAt) return false;

      if (n.viewConfig) {
        if (explicitlyRequestsViews) return true;
        if (explicitlyRequestsTags) {
          return Boolean(
            (n.systemTag && n.systemTag !== '标签') ||
              isUserTagNode(db, n, tagUsageSet),
          );
        }
        return false;
      }
      if (isJournalNode(n)) {
        return explicitlyRequestsJournals;
      }
      if (n.parentId === null) {
        return true;
      }
      if (!hasExplicitFilters) {
        return (
          Object.keys(n.properties || {}).length > 0 ||
          n.tags.length > 0 ||
          parseTodoPrefix(n.content).status !== null
        );
      }
      return n.content.trim().length > 0 || Object.keys(n.properties || {}).length > 0;
    });
  }

  let rows: TableRow[] = [];
  const aggregateChildTagsOnRoot =
    requestsSystemTag('页面') &&
    !requestsSystemTag('节点') &&
    !requestsSystemTag('任务');
  for (const node of candidates) {
    const row = buildTableRow(db, node, todayStr, metrics, aggregateChildTagsOnRoot, resolved);
    if (!row) continue;

    // Apply all filter rules (AND)
    let pass = true;
    for (const rule of filters) {
      if (!matchesFilterRule(db, row, rule, tagUsageSet, resolved)) {
        pass = false;
        break;
      }
    }
    if (!pass) continue;

    // Quick keyword search
    const kw = options?.searchKeyword?.trim().toLowerCase();
    if (kw) {
      const inTitle = row.displayTitle.toLowerCase().includes(kw);
      const inTags = row.tags.some((t) => t.toLowerCase().includes(kw));
      const inRoot = !row.isRoot && getNodeDisplayTitle(row.root).toLowerCase().includes(kw);
      const inProps = Object.values(row.node.properties || {}).some((v) =>
        v !== null && v !== undefined && String(v).toLowerCase().includes(kw),
      );
      if (!inTitle && !inTags && !inRoot && !inProps) continue;
    }

    rows.push(row);
  }

  // Multi-level sorting
  if (view.sorts.length > 0) {
    rows = [...rows].sort((a, b) => {
      for (const s of view.sorts) {
        const va = getRowFieldValue(db, a, s.field, tagUsageSet, resolved);
        const vb = getRowFieldValue(db, b, s.field, tagUsageSet, resolved);
        const cmp = compareValues(s.field, va, vb);
        if (cmp !== 0) {
          // Keep empty values at bottom regardless of asc/desc
          const emptyA = isEmptyVal(va);
          const emptyB = isEmptyVal(vb);
          if (emptyA || emptyB) return cmp;
          return s.direction === 'asc' ? cmp : -cmp;
        }
      }
      return 0;
    });
  }

  // Grouping
  if (!view.groupBy) {
    return [{ key: '__all__', label: '', rows }];
  }

  const groupField = view.groupBy;
  const groupMap = new Map<string, TableGroup>();
  for (const row of rows) {
    const val = getRowFieldValue(db, row, groupField, tagUsageSet, resolved);
    const { key, label } = formatGroupLabel(db, groupField, val);
    let grp = groupMap.get(key);
    if (!grp) {
      grp = { key, label, rows: [] };
      groupMap.set(key, grp);
    }
    grp.rows.push(row);
  }

  const groups = Array.from(groupMap.values());
  groups.sort((a, b) => {
    if (a.key === '__empty__') return 1;
    if (b.key === '__empty__') return -1;
    if (groupField === '$status') {
      return (STATUS_RANK[a.key as TodoStatus] ?? 99) - (STATUS_RANK[b.key as TodoStatus] ?? 99);
    }
    if (groupField === '$priority') {
      return (PRIORITY_RANK[b.key as TaskPriority] ?? 0) - (PRIORITY_RANK[a.key as TaskPriority] ?? 0);
    }
    return a.label.localeCompare(b.label, 'zh-CN');
  });

  return groups;
}

/**
 * Derive initial properties / tags / task status from active view filters
 * so creating a new row inside a filtered table automatically satisfies the view.
 */
export function deriveInitialFieldsFromFilters(
  db: InwardDB,
  filters: ViewFilterRule[],
): {
  systemTag?: SystemTag;
  properties: Record<string, PropertyValue>;
  tags: string[];
  status?: TodoStatus;
  priority?: TaskPriority;
  scheduled?: string;
} {
  let systemTag: SystemTag | undefined;
  const properties: Record<string, PropertyValue> = {};
  const tags: string[] = [];
  let status: TodoStatus | undefined;
  let priority: TaskPriority | undefined;
  let scheduled: string | undefined;

  for (const rule of filters) {
    if (rule.value === undefined || rule.value === null) continue;
    if (
      (rule.field === '$tags' || rule.field === '$kind') &&
      (rule.operator === 'eq' || rule.operator === 'contains')
    ) {
      const t = String(rule.value).trim().replace(/^#/, '');
      if (!t) continue;
      if (isSystemTag(t)) {
        systemTag = t;
      } else if (!tags.includes(t)) {
        tags.push(t);
      }
    } else if (rule.field === '$status' && rule.operator === 'eq' && typeof rule.value === 'string') {
      status = rule.value as TodoStatus;
    } else if (rule.field === '$priority' && rule.operator === 'eq' && typeof rule.value === 'string') {
      priority = rule.value as TaskPriority;
    } else if (rule.field === '$scheduled' && rule.operator === 'eq' && typeof rule.value === 'string') {
      scheduled = rule.value;
    } else if (db.propertyDefs[rule.field]) {
      const def = db.propertyDefs[rule.field];
      if (rule.operator === 'eq') {
        properties[rule.field] =
          def.type === 'multi_select' && typeof rule.value === 'string'
            ? [rule.value]
            : rule.value;
      } else if (
        rule.operator === 'contains' &&
        def.type === 'multi_select' &&
        typeof rule.value === 'string'
      ) {
        properties[rule.field] = [rule.value];
      }
    }
  }

  return { systemTag, properties, tags, status, priority, scheduled };
}
