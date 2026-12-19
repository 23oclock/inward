export type TodoStatus =
  | 'TODO'
  | 'DOING'
  | 'WAITING'
  | 'SOMEDAY'
  | 'DONE'
  | 'CANCELED';
export type TaskPriority = 'high' | 'medium' | 'low';

export interface Page {
  id: string;
  title: string;
  normalizedTitle: string;
  isJournal: boolean;
  /** YYYY-MM-DD when isJournal is true */
  journalDate?: string;
  rootBlockIds: string[];
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface Block {
  id: string;
  pageId: string;
  parentId: string | null;
  children: string[];
  content: string;
  collapsed: boolean;
  /** Normalized titles of [[Page]] references inside content */
  refs: string[];
  /** Referenced block UUIDs via [[block-id]] inside content */
  blockRefs?: string[];
  /** Normalized #tags inside content */
  tags: string[];
  /** GTD scheduled execution date (YYYY-MM-DD) */
  scheduled?: string | null;
  /** GTD hard deadline date (YYYY-MM-DD) */
  deadline?: string | null;
  /** Task priority */
  priority?: TaskPriority | null;
  /** Timestamp when marked DONE */
  completedAt?: number | null;
  createdAt: number;
  updatedAt: number;
  deletedAt?: number | null;
}

export interface InwardDB {
  version: number;
  pages: Record<string, Page>;
  blocks: Record<string, Block>;
}

export interface LinkedReferenceItem {
  block: Block;
  ancestors: Block[];
}

export interface LinkedReferenceGroup {
  sourcePage: Page;
  items: LinkedReferenceItem[];
}

export interface SearchResult {
  type: 'page' | 'block';
  page: Page;
  block?: Block;
  snippet: string;
}

export interface GtdTaskItem {
  block: Block;
  page: Page;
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

export interface BlockOperationResult {
  db: InwardDB;
  focusBlockId?: string;
  cursorOffset?: number;
}

export type InlineToken =
  | { type: 'text'; value: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'page-link'; title: string; alias?: string; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'block-ref'; blockId: string; alias?: string; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'math-block'; formula: string; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'math-inline'; formula: string; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'tag'; tag: string; raw: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'bold'; value: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'italic'; value: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'code'; value: string; rawStart: number; contentStart: number; rawEnd: number }
  | { type: 'strike'; value: string; rawStart: number; contentStart: number; rawEnd: number };
