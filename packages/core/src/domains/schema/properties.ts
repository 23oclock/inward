import type {
  InwardDB,
  InwardNode,
  NodeViewConfig,
  PropertyColor,
  PropertyDef,
  PropertyType,
  PropertyValue,
  SelectOption,
  SystemTag,
  TaskPriority,
  TodoStatus,
} from '../../types.ts';
import { normalizeTitle } from '../../parser.ts';
import { resolveCtx, type PureCtx } from '../../fp.ts';

export const SYSTEM_TAG_BUILTIN_FIELDS: Partial<
  Record<SystemTag, Array<{ field: string; label: string }>>
> = {
  标签: [
    { field: '$tags', label: '标签' },
    { field: '$root', label: '来源页面' },
    { field: '$backlinks', label: '反链' },
    { field: '$children', label: '子节点' },
    { field: '$updatedAt', label: '更新时间' },
    { field: '$createdAt', label: '创建时间' },
  ],
  任务: [
    { field: '$status', label: '状态' },
    { field: '$priority', label: '优先级' },
    { field: '$scheduled', label: '计划日期' },
    { field: '$deadline', label: '截止日期' },
    { field: '$duration', label: '耗时' },
    { field: '$startedAt', label: '开始时间' },
    { field: '$endedAt', label: '结束时间' },
  ],
};

export const PROPERTY_COLORS: PropertyColor[] = [
  'amber',
  'emerald',
  'sky',
  'violet',
  'rose',
  'stone',
];

export const STATUS_LABELS: Record<TodoStatus, string> = {
  TODO: '收集箱',
  DOING: '下一步',
  WAITING: '等待中',
  SOMEDAY: '将来也许',
  DONE: '已完成',
  CANCELED: '已取消',
};

export const PRIORITY_LABELS: Record<TaskPriority, string> = {
  high: 'P1 高',
  medium: 'P2 中',
  low: 'P3 低',
};

export const TASK_BUILT_IN_FIELDS = [
  '$status',
  '$priority',
  '$scheduled',
  '$deadline',
  '$duration',
  '$startedAt',
  '$endedAt',
] as const;

export function isTaskBuiltInField(field: string): boolean {
  return (TASK_BUILT_IN_FIELDS as readonly string[]).includes(field);
}

export interface FieldDescriptor {
  field: string;
  label: string;
  isBuiltIn: boolean;
  type: PropertyType | 'title' | 'tags' | 'root' | 'status' | 'priority' | 'progress' | 'datetime';
  propertyDef?: PropertyDef;
}

export const BUILT_IN_FIELDS: Record<string, FieldDescriptor> = {
  $title: { field: '$title', label: '名称', isBuiltIn: true, type: 'title' },
  $tags: { field: '$tags', label: '标签', isBuiltIn: true, type: 'tags' },
  $root: { field: '$root', label: '来源页面', isBuiltIn: true, type: 'root' },
  $status: { field: '$status', label: '状态', isBuiltIn: true, type: 'status' },
  $priority: { field: '$priority', label: '优先级', isBuiltIn: true, type: 'priority' },
  $scheduled: { field: '$scheduled', label: '计划日期', isBuiltIn: true, type: 'date' },
  $deadline: { field: '$deadline', label: '截止日期', isBuiltIn: true, type: 'date' },
  $duration: { field: '$duration', label: '耗时', isBuiltIn: true, type: 'number' },
  $startedAt: { field: '$startedAt', label: '开始时间', isBuiltIn: true, type: 'datetime' },
  $endedAt: { field: '$endedAt', label: '结束时间', isBuiltIn: true, type: 'datetime' },
  $progress: { field: '$progress', label: '子任务', isBuiltIn: true, type: 'progress' },
  $backlinks: { field: '$backlinks', label: '反链', isBuiltIn: true, type: 'number' },
  $children: { field: '$children', label: '子节点', isBuiltIn: true, type: 'number' },
  $updatedAt: { field: '$updatedAt', label: '更新时间', isBuiltIn: true, type: 'datetime' },
  $createdAt: { field: '$createdAt', label: '创建时间', isBuiltIn: true, type: 'datetime' },
};

export function getFieldDescriptor(db: InwardDB, field: string): FieldDescriptor | null {
  if (BUILT_IN_FIELDS[field]) return BUILT_IN_FIELDS[field];
  const def = db.propertyDefs[field];
  if (!def) return null;
  return {
    field: def.id,
    label: def.name,
    isBuiltIn: false,
    type: def.type,
    propertyDef: def,
  };
}

export function findPropertyDefByName(
  db: InwardDB,
  name: string,
): PropertyDef | undefined {
  const target = normalizeTitle(name);
  return Object.values(db.propertyDefs).find(
    (p) => normalizeTitle(p.name) === target,
  );
}

export function createPropertyDef(
  db: InwardDB,
  input: { name: string; type: PropertyType; options?: SelectOption[]; id?: string },
  ctx?: Partial<PureCtx>,
): { db: InwardDB; propertyDef: PropertyDef } {
  const trimmed = input.name.trim();
  const existing = findPropertyDefByName(db, trimmed);
  if (existing) {
    return { db, propertyDef: existing };
  }

  const resolved = resolveCtx(ctx);
  const now = resolved.now;
  const propId = input.id ?? `prop_${resolved.nextId().slice(0, 8)}`;
  const propertyDef: PropertyDef = {
    id: propId,
    name: trimmed || '未命名属性',
    type: input.type,
    options:
      input.type === 'select' || input.type === 'multi_select'
        ? input.options ?? []
        : undefined,
    createdAt: now,
  };

  return {
    db: {
      ...db,
      propertyDefs: {
        ...db.propertyDefs,
        [propId]: propertyDef,
      },
    },
    propertyDef,
  };
}

export function updatePropertyDef(
  db: InwardDB,
  propId: string,
  patch: Partial<Pick<PropertyDef, 'name' | 'type' | 'options'>>,
): InwardDB {
  const existing = db.propertyDefs[propId];
  if (!existing) return db;
  return {
    ...db,
    propertyDefs: {
      ...db.propertyDefs,
      [propId]: {
        ...existing,
        ...patch,
        name: patch.name !== undefined ? patch.name.trim() || existing.name : existing.name,
      },
    },
  };
}

export function deletePropertyDef(db: InwardDB, propId: string): InwardDB {
  if (!db.propertyDefs[propId]) return db;

  const nextDefs = { ...db.propertyDefs };
  delete nextDefs[propId];

  const nextNodes: Record<string, InwardNode> = {};
  for (const [id, node] of Object.entries(db.nodes)) {
    let changed = false;
    let nextProps = node.properties;
    if (propId in (node.properties || {})) {
      nextProps = { ...node.properties };
      delete nextProps[propId];
      changed = true;
    }
    let nextSchema = node.schemaPropertyIds;
    if (nextSchema && nextSchema.includes(propId)) {
      nextSchema = nextSchema.filter((pid) => pid !== propId);
      changed = true;
    }
    const cleanViewCfg = (cfg: NodeViewConfig | undefined): NodeViewConfig | undefined => {
      if (!cfg) return cfg;
      const nextCols = cfg.columns.filter((c) => c.field !== propId);
      const nextFilters = cfg.filters.filter((f) => f.field !== propId);
      const nextSorts = cfg.sorts.filter((s) => s.field !== propId);
      const nextGroupBy = cfg.groupBy === propId ? null : cfg.groupBy;
      if (
        nextCols.length !== cfg.columns.length ||
        nextFilters.length !== cfg.filters.length ||
        nextSorts.length !== cfg.sorts.length ||
        nextGroupBy !== cfg.groupBy
      ) {
        changed = true;
        return {
          ...cfg,
          columns: nextCols,
          filters: nextFilters,
          sorts: nextSorts,
          groupBy: nextGroupBy,
        };
      }
      return cfg;
    };
    const nextViewConfig = cleanViewCfg(node.viewConfig);
    const nextTagViewConfig = cleanViewCfg(node.tagViewConfig);

    nextNodes[id] = changed
      ? {
          ...node,
          properties: nextProps,
          schemaPropertyIds: nextSchema,
          ...(nextViewConfig ? { viewConfig: nextViewConfig } : {}),
          ...(nextTagViewConfig ? { tagViewConfig: nextTagViewConfig } : {}),
        }
      : node;
  }

  return {
    ...db,
    nodes: nextNodes,
    propertyDefs: nextDefs,
  };
}

export function ensureSelectOption(
  db: InwardDB,
  propId: string,
  label: string,
  color?: PropertyColor,
  ctx?: Partial<PureCtx>,
): { db: InwardDB; option?: SelectOption } {
  const def = db.propertyDefs[propId];
  if (!def || (def.type !== 'select' && def.type !== 'multi_select')) {
    return { db };
  }
  const trimmed = label.trim();
  if (!trimmed) return { db };
  const options = def.options ?? [];
  const existing = options.find(
    (o) => normalizeTitle(o.label) === normalizeTitle(trimmed),
  );
  if (existing) return { db, option: existing };

  const resolved = resolveCtx(ctx);
  const pickedColor =
    color ?? PROPERTY_COLORS[options.length % PROPERTY_COLORS.length];
  const option: SelectOption = {
    id: `opt_${resolved.nextId().slice(0, 8)}`,
    label: trimmed,
    color: pickedColor,
  };
  return {
    db: updatePropertyDef(db, propId, { options: [...options, option] }),
    option,
  };
}

/**
 * Set a custom property value on ANY node (top-level Page / Journal / Tag or child Block / Task).
 */
export function setNodeProperty(
  db: InwardDB,
  nodeId: string,
  propId: string,
  value: PropertyValue,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const node = db.nodes[nodeId];
  const def = db.propertyDefs[propId];
  if (!node || node.deletedAt || !def) return db;

  const resolved = resolveCtx(ctx);
  let nextDb = db;
  // Auto-register new select / multi_select labels into PropertyDef options
  if (def.type === 'select' && typeof value === 'string' && value.trim()) {
    nextDb = ensureSelectOption(nextDb, propId, value.trim(), undefined, resolved).db;
  } else if (def.type === 'multi_select' && Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string' && item.trim()) {
        nextDb = ensureSelectOption(nextDb, propId, item.trim(), undefined, resolved).db;
      }
    }
  }

  const now = resolved.now;
  const targetNode = nextDb.nodes[nodeId];
  const nextProps = { ...(targetNode.properties || {}), [propId]: value };
  return {
    ...nextDb,
    nodes: {
      ...nextDb.nodes,
      [nodeId]: {
        ...targetNode,
        properties: nextProps,
        updatedAt: now,
        fieldUpdatedAt: {
          ...(targetNode.fieldUpdatedAt ?? {}),
          [`properties.${propId}`]: now,
        },
      },
    },
  };
}

export function removeNodeProperty(
  db: InwardDB,
  nodeId: string,
  propId: string,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;
  if (!(propId in (node.properties || {}))) return db;

  const nextProps = { ...node.properties };
  delete nextProps[propId];
  const { now } = resolveCtx(ctx);

  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...node,
        properties: nextProps,
        updatedAt: now,
        fieldUpdatedAt: {
          ...(node.fieldUpdatedAt ?? {}),
          [`properties.${propId}`]: now,
        },
      },
    },
  };
}
