import type {
  InwardDB,
  InwardNode,
  ViewColumnConfig,
  ViewFilterRule,
} from '../../types.ts';
import { extractPageRefs, normalizeTitle } from '../../parser.ts';
import { resolveCtx, type PureCtx } from '../../fp.ts';
import {
  SYSTEM_TAGS,
  SYSTEM_TAG_NODE_IDS,
  findTagNodeByName,
  getNodeKinds,
  isJournalNode,
  isSystemTag,
} from '../node/predicates.ts';
import { SYSTEM_TAG_BUILTIN_FIELDS } from './properties.ts';

/**
 * Configure Supertag template properties directly on a top-level root/tag/system node.
 * If the node also renders as a live view (e.g. `任务` or `所有页面`), newly added template properties
 * are automatically surfaced as visible columns.
 */
export function setNodeSchemaProperties(
  db: InwardDB,
  rootNodeId: string,
  propertyIds: string[],
  ctx?: Partial<PureCtx>,
): InwardDB {
  const root = db.nodes[rootNodeId];
  if (!root || root.deletedAt || root.parentId !== null) return db;
  const prevSet = new Set(root.schemaPropertyIds ?? []);
  const deduped = Array.from(
    new Set(propertyIds.filter((pid) => Boolean(db.propertyDefs[pid]))),
  );
  const newlyAdded = deduped.filter((pid) => !prevSet.has(pid));

  let nextViewConfig = root.viewConfig;
  if (nextViewConfig && newlyAdded.length > 0) {
    const known = new Set(nextViewConfig.columns.map((c) => c.field));
    const additions: ViewColumnConfig[] = newlyAdded
      .filter((pid) => !known.has(pid))
      .map((pid) => ({ field: pid, visible: true }));
    if (additions.length > 0) {
      const titleIdx = nextViewConfig.columns.findIndex((c) => c.field === '$title');
      const nextCols =
        titleIdx >= 0
          ? [
              ...nextViewConfig.columns.slice(0, titleIdx + 1),
              ...additions,
              ...nextViewConfig.columns.slice(titleIdx + 1),
            ]
          : [...nextViewConfig.columns, ...additions];
      nextViewConfig = { ...nextViewConfig, columns: nextCols };
    }
  }

  const { now } = resolveCtx(ctx);
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [rootNodeId]: {
        ...root,
        schemaPropertyIds: deduped,
        ...(nextViewConfig ? { viewConfig: nextViewConfig } : {}),
        updatedAt: now,
      },
    },
  };
}

/**
 * Collect all ancestor parent Supertag IDs along `extendsTagIds` using cycle-safe multi-parent DFS.
 * Following Logseq DB's ontology, every tag (built-in and user-defined) implicitly extends
 * the root `标签` (`__tag_tag__`) meta-tag by default unless `includeDefaultTagBase` is false.
 */
export function getTagAncestorIds(
  db: InwardDB,
  tagNodeId: string,
  options?: { includeDefaultTagBase?: boolean },
): string[] {
  const rootTagId = SYSTEM_TAG_NODE_IDS['标签'];
  if (tagNodeId === rootTagId) return [];

  const result: string[] = [];
  const visited = new Set<string>([tagNodeId]);

  const walk = (currentId: string) => {
    const node = db.nodes[currentId];
    if (!node || node.deletedAt || !node.extendsTagIds?.length) return;
    for (const parentId of node.extendsTagIds) {
      if (visited.has(parentId)) continue;
      if (parentId === rootTagId) continue; // Appended uniformly as default base below
      const parent = db.nodes[parentId];
      if (!parent || parent.deletedAt || parent.parentId !== null) continue;
      visited.add(parentId);
      result.push(parentId);
      walk(parentId);
    }
  };

  walk(tagNodeId);

  if (options?.includeDefaultTagBase !== false) {
    const rootTagNode = db.nodes[rootTagId];
    if (rootTagNode && !rootTagNode.deletedAt && !visited.has(rootTagId)) {
      result.push(rootTagId);
    }
  }

  return result;
}

export function wouldCreateTagCycle(
  db: InwardDB,
  childTagId: string,
  candidateParentId: string,
): boolean {
  if (childTagId === candidateParentId) return true;
  // Root meta-tag `标签` is the implicit base of all other tags and cannot inherit from any tag
  if (childTagId === SYSTEM_TAG_NODE_IDS['标签']) return true;
  return getTagAncestorIds(db, candidateParentId, {
    includeDefaultTagBase: false,
  }).includes(childTagId);
}

/**
 * Configure parent Supertags (`extendsTagIds`) for a tag node with full multiple-inheritance
 * support and strict cycle protection.
 */
export function setNodeExtendsTags(
  db: InwardDB,
  tagNodeId: string,
  parentTagIds: string[],
  ctx?: Partial<PureCtx>,
): InwardDB {
  const tagNode = db.nodes[tagNodeId];
  if (!tagNode || tagNode.deletedAt || tagNode.parentId !== null) return db;
  const rootTagId = SYSTEM_TAG_NODE_IDS['标签'];
  if (tagNodeId === rootTagId) return db;

  const prevEffective = new Set(getEffectiveSchemaForTagNode(db, tagNodeId).allPropertyIds);

  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const pid of parentTagIds) {
    if (seen.has(pid) || pid === rootTagId) continue;
    const target = db.nodes[pid];
    if (!target || target.deletedAt || target.parentId !== null) continue;
    if (wouldCreateTagCycle(db, tagNodeId, pid)) continue;
    seen.add(pid);
    cleaned.push(pid);
  }

  const { now } = resolveCtx(ctx);
  const nextDb: InwardDB = {
    ...db,
    nodes: {
      ...db.nodes,
      [tagNodeId]: {
        ...tagNode,
        extendsTagIds: cleaned,
        updatedAt: now,
      },
    },
  };

  // Auto-surface newly inherited custom properties on view nodes so columns stay in sync
  if (tagNode.viewConfig) {
    const nextEffective = getEffectiveSchemaForTagNode(nextDb, tagNodeId).allPropertyIds;
    const newlyInherited = nextEffective.filter((pid) => !prevEffective.has(pid));
    if (newlyInherited.length > 0) {
      const known = new Set(tagNode.viewConfig.columns.map((c) => c.field));
      const additions: ViewColumnConfig[] = newlyInherited
        .filter((pid) => !known.has(pid))
        .map((pid) => ({ field: pid, visible: true }));
      if (additions.length > 0) {
        const titleIdx = tagNode.viewConfig.columns.findIndex((c) => c.field === '$title');
        const nextCols =
          titleIdx >= 0
            ? [
                ...tagNode.viewConfig.columns.slice(0, titleIdx + 1),
                ...additions,
                ...tagNode.viewConfig.columns.slice(titleIdx + 1),
              ]
            : [...tagNode.viewConfig.columns, ...additions];
        nextDb.nodes[tagNodeId] = {
          ...nextDb.nodes[tagNodeId],
          viewConfig: { ...tagNode.viewConfig, columns: nextCols },
        };
      }
    }
  }

  return nextDb;
}

/**
 * Resolve complete template schema for a tag node, including own properties,
 * properties inherited from parent/ancestor Supertags, and built-in system fields.
 */
export function getEffectiveSchemaForTagNode(
  db: InwardDB,
  tagNodeId: string,
): {
  ownPropertyIds: string[];
  inherited: Array<{ propId: string; fromTagId: string; fromTagName: string }>;
  allPropertyIds: string[];
  builtInFields: Array<{ field: string; label: string; fromTagId: string; fromTagName: string }>;
} {
  const tagNode = db.nodes[tagNodeId];
  if (!tagNode || tagNode.deletedAt) {
    return { ownPropertyIds: [], inherited: [], allPropertyIds: [], builtInFields: [] };
  }

  const ownPropertyIds = (tagNode.schemaPropertyIds ?? []).filter((pid) =>
    Boolean(db.propertyDefs[pid]),
  );
  const seenProps = new Set<string>(ownPropertyIds);
  const inherited: Array<{ propId: string; fromTagId: string; fromTagName: string }> = [];
  const builtInFields: Array<{
    field: string;
    label: string;
    fromTagId: string;
    fromTagName: string;
  }> = [];
  const seenBuiltIns = new Set<string>();

  const collectBuiltIns = (node: InwardNode) => {
    if (!node.systemTag) return;
    const fields = SYSTEM_TAG_BUILTIN_FIELDS[node.systemTag] ?? [];
    for (const f of fields) {
      if (!seenBuiltIns.has(f.field)) {
        seenBuiltIns.add(f.field);
        builtInFields.push({
          ...f,
          fromTagId: node.id,
          fromTagName: node.content || node.systemTag,
        });
      }
    }
  };

  collectBuiltIns(tagNode);

  for (const ancId of getTagAncestorIds(db, tagNodeId)) {
    const anc = db.nodes[ancId];
    if (!anc || anc.deletedAt) continue;
    collectBuiltIns(anc);
    const ancName = anc.content || anc.systemTag || anc.id;
    for (const pid of anc.schemaPropertyIds ?? []) {
      if (db.propertyDefs[pid] && !seenProps.has(pid)) {
        seenProps.add(pid);
        inherited.push({ propId: pid, fromTagId: anc.id, fromTagName: ancName });
      }
    }
  }

  return {
    ownPropertyIds,
    inherited,
    allPropertyIds: [...ownPropertyIds, ...inherited.map((i) => i.propId)],
    builtInFields,
  };
}

/**
 * List candidate parent tag nodes (system tags + user pages/tags) that can safely be inherited
 * without creating cycles.
 */
export function getSelectableParentTagNodes(
  db: InwardDB,
  tagNodeId: string,
): { systemTags: InwardNode[]; userTags: InwardNode[] } {
  const rootTagId = SYSTEM_TAG_NODE_IDS['标签'];
  if (tagNodeId === rootTagId) {
    return { systemTags: [], userTags: [] };
  }

  const systemTags: InwardNode[] = [];
  const userTags: InwardNode[] = [];

  for (const sysTag of SYSTEM_TAGS) {
    if (sysTag === '标签') continue; // Already inherited by default by all tags
    const n = db.nodes[SYSTEM_TAG_NODE_IDS[sysTag]];
    if (!n || n.deletedAt || wouldCreateTagCycle(db, tagNodeId, n.id)) continue;
    systemTags.push(n);
  }

  const usedTagNorms = new Set<string>();
  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt) continue;
    for (const t of n.tags) usedTagNorms.add(t);
  }

  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt || n.parentId !== null || n.isSystem || isJournalNode(n)) continue;
    if (wouldCreateTagCycle(db, tagNodeId, n.id)) continue;
    const norm = n.normalizedTitle ?? normalizeTitle(n.content);
    const isTagLike =
      Boolean(n.schemaPropertyIds?.length) ||
      Boolean(n.extendsTagIds?.length) ||
      usedTagNorms.has(norm) ||
      !n.viewConfig;
    if (isTagLike) {
      userTags.push(n);
    }
  }

  userTags.sort((a, b) => a.content.localeCompare(b.content, 'zh-CN'));
  return { systemTags, userTags };
}

/**
 * Attach a tag onto ANY node (root page or child block) purely as structured metadata (`node.tags`),
 * keeping `node.content` clean in edit mode without inline `#tag` clutter.
 */
export function addNodeTag(
  db: InwardDB,
  nodeId: string,
  rawTag: string,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;
  const clean = rawTag.trim().replace(/^#+/, '');
  const norm = normalizeTitle(clean);
  if (!norm || node.tags.includes(norm)) return db;

  const { now } = resolveCtx(ctx);
  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...node,
        tags: [...node.tags, norm],
        refs: node.refs.includes(norm) ? node.refs : [...node.refs, norm],
        updatedAt: now,
      },
    },
  };
}

export function removeNodeTag(
  db: InwardDB,
  nodeId: string,
  rawTag: string,
  ctx?: Partial<PureCtx>,
): InwardDB {
  const node = db.nodes[nodeId];
  if (!node || node.deletedAt) return db;
  const norm = normalizeTitle(rawTag.replace(/^#+/, ''));
  const hasStructured = node.tags.includes(norm);
  const escaped = norm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tagRegex = new RegExp(`(^|\\s)#${escaped}(?=$|\\s|[^\\p{L}\\p{N}_/-])`, 'giu');
  const nextContent =
    node.parentId === null
      ? node.content
      : node.content.replace(tagRegex, '$1').replace(/[ \t]{2,}/g, ' ').trim();
  if (!hasStructured && nextContent === node.content) return db;

  const nextTags = node.tags.filter((t) => t !== norm);
  const nextRefs = Array.from(new Set([...extractPageRefs(nextContent), ...nextTags]));
  const { now } = resolveCtx(ctx);

  return {
    ...db,
    nodes: {
      ...db.nodes,
      [nodeId]: {
        ...node,
        content: nextContent,
        tags: nextTags,
        refs: nextRefs,
        updatedAt: now,
      },
    },
  };
}

/**
 * Collect effective property IDs for a node:
 * 1) properties explicitly set on the node
 * 2) template properties inherited from user #tags (and all their ancestor tags via `extendsTagIds`)
 * 3) template properties inherited from automatic system tags (`任务`/`页面`/`节点`/`日记`/`视图`/`标签` and their ancestors)
 */
export function getEffectivePropertyIdsForNode(
  db: InwardDB,
  node: InwardNode,
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();

  const add = (pid: string) => {
    if (!seen.has(pid) && db.propertyDefs[pid]) {
      seen.add(pid);
      ids.push(pid);
    }
  };

  for (const pid of Object.keys(node.properties || {})) {
    add(pid);
  }

  const addFromTagNode = (tagNode: InwardNode | undefined) => {
    if (!tagNode || tagNode.deletedAt) return;
    const schema = getEffectiveSchemaForTagNode(db, tagNode.id);
    for (const pid of schema.allPropertyIds) add(pid);
  };

  for (const tag of node.tags) {
    addFromTagNode(findTagNodeByName(db, tag));
  }

  // Inherit custom template properties configured on this node's automatic system tags
  for (const sysTag of getNodeKinds(db, node)) {
    const sysNode = db.nodes[SYSTEM_TAG_NODE_IDS[sysTag]];
    if (sysNode && sysNode.id !== node.id) {
      addFromTagNode(sysNode);
    }
  }

  return ids;
}

export function getAllUserTags(db: InwardDB): string[] {
  const set = new Set<string>();
  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt) continue;
    for (const t of n.tags) {
      if (t && !isSystemTag(t)) set.add(t);
    }
    if (
      n.parentId === null &&
      !isJournalNode(n) &&
      !n.viewConfig &&
      n.schemaPropertyIds &&
      n.schemaPropertyIds.length > 0
    ) {
      const label = n.content.trim();
      if (label && !isSystemTag(label)) set.add(label);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

export function getSchemaPropertyIdsForFilters(
  db: InwardDB,
  filters: ViewFilterRule[],
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const rule of filters) {
    if (
      rule.field === '$tags' &&
      (rule.operator === 'eq' || rule.operator === 'contains') &&
      typeof rule.value === 'string'
    ) {
      const tagName = rule.value.trim().replace(/^#/, '');
      if (!tagName) continue;
      const tagRoot = findTagNodeByName(db, tagName);
      if (tagRoot) {
        const schema = getEffectiveSchemaForTagNode(db, tagRoot.id);
        for (const pid of schema.allPropertyIds) {
          if (!seen.has(pid)) {
            seen.add(pid);
            ids.push(pid);
          }
        }
      }
    }
  }
  return ids;
}

/**
 * Map each custom PropertyDef.id -> Supertag root node titles that own it in `schemaPropertyIds`.
 * Properties with owners are Template Properties (belonging to those tag nodes) rather than global metadata.
 */
export function getPropertyOwnerTags(db: InwardDB): Record<string, string[]> {
  const owners: Record<string, string[]> = {};
  for (const n of Object.values(db.nodes)) {
    if (n.deletedAt || n.parentId !== null || !n.schemaPropertyIds?.length) continue;
    const tagTitle = n.systemTag ?? n.content.trim();
    if (!tagTitle) continue;
    for (const pid of n.schemaPropertyIds) {
      if (!db.propertyDefs[pid]) continue;
      if (!owners[pid]) owners[pid] = [];
      if (!owners[pid].includes(tagTitle)) owners[pid].push(tagTitle);
    }
  }
  return owners;
}
