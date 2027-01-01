export type TodoStatus =
  | 'TODO'
  | 'DOING'
  | 'WAITING'
  | 'SOMEDAY'
  | 'DONE'
  | 'CANCELED';

export type TaskPriority = 'high' | 'medium' | 'low';

export interface TaskTimeLog {
  start: number;
  end: number;
}

export type PropertyType =
  | 'text'
  | 'number'
  | 'select'
  | 'multi_select'
  | 'date'
  | 'checkbox'
  | 'node_link';

export type PropertyValue = string | number | boolean | string[] | null;

export type PropertyColor =
  | 'stone'
  | 'amber'
  | 'emerald'
  | 'sky'
  | 'violet'
  | 'rose';

export interface SelectOption {
  id: string;
  label: string;
  color: PropertyColor;
}

export interface PropertyDef {
  id: string;
  name: string;
  type: PropertyType;
  options?: SelectOption[];
  createdAt: number;
}

/**
 * Everything is a Node (Entity + orthogonal Traits):
 * - parentId === null -> top-level Page, Journal, Tag (Supertag), or standalone View node
 * - parentId !== null -> outline block, task, or inline embedded View node
 */
export interface InwardNode {
  id: string;
  parentId: string | null;
  /** ID of the owning top-level root node (equals `id` when parentId === null) */
  rootId: string;
  children: string[];
  /** Node body text (for top-level nodes, this is the page/tag/view title) */
  content: string;
  /** Normalized title for top-level nodes (used for [[title]] and #tag lookup) */
  normalizedTitle?: string;
  isJournal?: boolean;
  /** YYYY-MM-DD when this node is a Journal */
  journalDate?: string;

  /** Whether this node (of any kind: page, view, journal, tag, or block) is starred in the sidebar */
  favorited?: boolean;
  /** Whether this node renders in wide / full-width canvas mode (available equally to all nodes) */
  fullWidth?: boolean;
  /** Built-in system node protection (e.g. default Tasks / All Pages / system tag nodes cannot be deleted) */
  isSystem?: boolean;
  /** When present, identifies this node as the canonical system Supertag node (e.g. '任务', '页面', '日记') */
  systemTag?: SystemTag;
  /** When present, this node carries a live multi-dimensional view query (standalone or inline embedded) */
  viewConfig?: NodeViewConfig;
  /** Optional saved view overrides for this node's automatic Supertag aggregation table */
  tagViewConfig?: NodeViewConfig;

  collapsed: boolean;
  /** Normalized [[title]] and #tag references inside content */
  refs: string[];
  /** Referenced node UUIDs via [[node-id]] inside content */
  nodeRefs: string[];
  /** Normalized #tags inside content */
  tags: string[];

  /** Unified schema-backed custom properties (PropertyDef.id -> PropertyValue) */
  properties: Record<string, PropertyValue>;
  /** When this root node acts as a #Supertag, default PropertyDef IDs inherited by tagged nodes */
  schemaPropertyIds?: string[];
  /** Parent Supertag node IDs this tag inherits schema properties from (and aggregates polymorphically into) */
  extendsTagIds?: string[];

  /** GTD task metadata */
  scheduled?: string | null;
  deadline?: string | null;
  priority?: TaskPriority | null;
  /** Minutes before `scheduled` to trigger reminder (0 = on time, null = off) */
  reminderOffset?: number | null;
  /** Accumulated tracked work duration in milliseconds (excluding currently running session) */
  trackedMs?: number;
  /** Start timestamp in ms when the task timer is actively running, null/undefined when paused */
  timerStartedAt?: number | null;
  /** Recorded start/end sessions for this task */
  timeLogs?: TaskTimeLog[];
  completedAt?: number | null;

  createdAt: number;
  updatedAt: number;
  /** Per-field LWW timestamps (e.g. 'content', 'scheduled', 'properties.<propId>') */
  fieldUpdatedAt?: Record<string, number>;
  deletedAt?: number | null;
  /** Marks auto-pruned empty placeholders/journals so Trash stays clean */
  autoPruned?: boolean;
}

export type FilterOperator =
  | 'eq'
  | 'neq'
  | 'contains'
  | 'is_empty'
  | 'is_not_empty'
  | 'gt'
  | 'lt';

export interface ViewFilterRule {
  id: string;
  /** Built-in field ($title, $kind, $tags, $root, $status, $priority, $scheduled, $deadline, $backlinks, $children, $updatedAt) or PropertyDef.id */
  field: string;
  operator: FilterOperator;
  value?: PropertyValue;
}

export interface ViewSortRule {
  field: string;
  direction: 'asc' | 'desc';
}

export interface ViewColumnConfig {
  field: string;
  visible: boolean;
  width?: number;
}

export type SystemTag = '页面' | '节点' | '任务' | '日记' | '视图' | '标签';
export type NodeKind = SystemTag;

export type DatabaseViewScope = 'roots' | 'nodes' | 'tasks' | 'views' | 'all';

export interface NodeViewConfig {
  /** @deprecated Kept optional for legacy snapshot migration; filtering is driven by `filters` (`$kind`). */
  scope?: DatabaseViewScope;
  layout: 'table' | 'list';
  filters: ViewFilterRule[];
  sorts: ViewSortRule[];
  groupBy: string | null;
  columns: ViewColumnConfig[];
}

/**
 * Projected view descriptor backed by a view InwardNode (or dynamic Supertag query).
 */
export interface DatabaseView extends NodeViewConfig {
  id: string;
  name: string;
  favorited?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface InwardDB {
  version: 2;
  /** Unified node table: Pages, Journals, Tags (Supertags), Views, Blocks, and Tasks */
  nodes: Record<string, InwardNode>;
  propertyDefs: Record<string, PropertyDef>;
}

export interface LinkedReferenceItem {
  node: InwardNode;
  ancestors: InwardNode[];
}

export interface LinkedReferenceGroup {
  sourceRoot: InwardNode;
  items: LinkedReferenceItem[];
}

export interface SearchResult {
  kind: 'root' | 'node';
  root: InwardNode;
  node: InwardNode;
  snippet: string;
}

export interface GtdTaskItem {
  node: InwardNode;
  root: InwardNode;
  status: TodoStatus;
  text: string;
  isOverdue: boolean;
}

export interface GtdTaskBuckets {
  inbox: GtdTaskItem[];
  today: GtdTaskItem[];
  doing: GtdTaskItem[];
  waiting: GtdTaskItem[];
  scheduled: GtdTaskItem[];
  someday: GtdTaskItem[];
  done: GtdTaskItem[];
  canceled: GtdTaskItem[];
  all: GtdTaskItem[];
}

export interface NodeOperationResult {
  db: InwardDB;
  focusNodeId?: string;
  cursorOffset?: number;
}

export interface SerializedNodeSubtree {
  content: string;
  collapsed?: boolean;
  tags?: string[];
  scheduled?: string | null;
  deadline?: string | null;
  priority?: TaskPriority | null;
  reminderOffset?: number | null;
  trackedMs?: number;
  timeLogs?: TaskTimeLog[];
  properties?: Record<string, PropertyValue>;
  viewConfig?: NodeViewConfig;
  children: SerializedNodeSubtree[];
}

export interface InwardClipboardPayload {
  format: 'inward-nodes-v1';
  nodes: SerializedNodeSubtree[];
  propertyDefs?: Record<string, PropertyDef>;
}

export interface TrashedNodeItem {
  node: InwardNode;
  /** null for trashed top-level root nodes; owning root node for trashed child subtrees */
  ownerRoot: InwardNode | null;
  descendantCount: number;
  deletedAt: number;
}

export interface TrashSummary {
  roots: TrashedNodeItem[];
  children: TrashedNodeItem[];
  totalCount: number;
}

export interface TableRow {
  node: InwardNode;
  root: InwardNode;
  isRoot: boolean;
  displayTitle: string;
  status: TodoStatus | null;
  isOverdue: boolean;
  tags: string[];
  backlinksCount: number;
  childCount: number;
  progress: { total: number; done: number; noteCount: number };
}

export interface TableGroup {
  key: string;
  label: string;
  rows: TableRow[];
}

export type InlineToken =
  | { type: 'text'; value: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'image'; alt: string; src: string; width?: number; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'page-link'; title: string; alias?: string; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'block-ref'; blockId: string; alias?: string; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'math-block'; formula: string; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'math-inline'; formula: string; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'tag'; tag: string; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'bold'; value: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'italic'; value: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'code'; value: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'strike'; value: string; rawStart: number; contentStart: number; rawEnd: number };
