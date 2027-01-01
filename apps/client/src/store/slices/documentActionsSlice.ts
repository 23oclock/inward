import {
  exportNodesToMarkdown,
  findTagNodeByName,
  getJournalNodes,
  getTodayDateString,
  parseMarkdownToSubtrees,
  serializeNodesToPayload,
  setTaskStatusInContent,
  type DatabaseView,
  type InwardDB,
  type InwardNode,
  type NodeViewConfig,
  type PropertyValue,
  type TaskPriority,
  type TodoStatus,
} from '@inward/core';
import {
  clientKernel,
  isKernelInitialized,
  resetClientKernelToSeed,
} from '../../kernel/clientKernel';
import { getCachedClipboardBlocks, writeBlocksToClipboard } from '../../utils/blockClipboard';
import {
  buildNewChildNode,
  buildTxOptions,
  ensureDefaultSystemViewsInDb,
  getLastKnownCursorOffset,
  insertSubtreesInDb,
  liftInlineTagsViaKernel,
  syncStoreAfterKernelWrite,
} from './kernelHelpers';
import { computeAncestorIdSet } from './selectionSlice';
import type {
  DocumentSliceActions,
  NavLocation,
  StoreGet,
  StoreSet,
} from './types';

function applyNodeInitFields(
  targetId: string,
  init: {
    tags?: string[];
    scheduled?: string | null;
    deadline?: string | null;
    priority?: TaskPriority | null;
    properties?: Record<string, PropertyValue>;
  } | undefined,
  txOpts: ReturnType<typeof buildTxOptions>,
): void {
  if (!init) return;
  if (init.tags) {
    for (const t of init.tags) {
      clientKernel.schema.addNodeTag(targetId, t, txOpts);
    }
  }
  if (
    init.scheduled !== undefined ||
    init.deadline !== undefined ||
    init.priority !== undefined
  ) {
    clientKernel.nodes.updateTaskMeta(
      targetId,
      {
        scheduled: init.scheduled,
        deadline: init.deadline,
        priority: init.priority,
      },
      txOpts,
    );
  }
  if (init.properties) {
    for (const [pid, val] of Object.entries(init.properties)) {
      clientKernel.schema.setNodeProperty(targetId, pid, val, txOpts);
    }
  }
}

export function createDocumentActionsSlice(
  set: StoreSet,
  get: StoreGet,
): DocumentSliceActions {
  const getDb = () => (isKernelInitialized() ? clientKernel.getDB() : get().db);

  return {
    orgCycleBlock: (nodeId) => {
      if (!isKernelInitialized()) return;
      clientKernel.tree.orgCycle(nodeId, { recordHistory: false, triggerSync: false });
      syncStoreAfterKernelWrite(set, get);
      const updated = clientKernel.getNode(nodeId);
      if (!updated) return;
      const anyChildExpanded = updated.children.some((cid) => {
        const c = clientKernel.getNode(cid);
        return Boolean(c && !c.deletedAt && c.children.length > 0 && !c.collapsed);
      });
      const label = updated.collapsed
        ? 'Org Cycle：已折叠'
        : anyChildExpanded
          ? 'Org Cycle：已展开整棵子树'
          : 'Org Cycle：仅展开子节点';
      get().showToast(label);
    },

    orgCycleGlobalView: (explicitRootIds) => {
      if (!isKernelInitialized()) return;
      const state = get();
      const db = getDb();
      const { viewMode, activePageId, zoomedBlockId } = state;
      const rootIds =
        explicitRootIds && explicitRootIds.length > 0
          ? explicitRootIds
          : viewMode === 'journals'
            ? getJournalNodes(db).map((j) => j.id)
            : zoomedBlockId
              ? [zoomedBlockId]
              : activePageId
                ? [activePageId]
                : [];
      if (rootIds.length === 0) return;

      let cycleLabel = 'Org Cycle：已全部展开';
      if (rootIds.length === 1) {
        clientKernel.tree.orgCycleGlobal(rootIds[0], {
          recordHistory: false,
          triggerSync: false,
        });
      } else {
        clientKernel.tx(
          'orgCycleGlobal:multi',
          (curDb, ctx) => {
            const nextNodes = { ...curDb.nodes };
            const anyL1Collapsed = rootIds.some((rid) => {
              const r = nextNodes[rid];
              return Boolean(
                r?.children.some((cid) => {
                  const c = nextNodes[cid];
                  return Boolean(c && !c.deletedAt && c.children.length > 0 && c.collapsed);
                }),
              );
            });
            const anyL2Collapsed = rootIds.some((rid) => {
              const r = nextNodes[rid];
              return Boolean(
                r?.children.some((cid) =>
                  nextNodes[cid]?.children.some((gcid) => {
                    const gc = nextNodes[gcid];
                    return Boolean(gc && !gc.deletedAt && gc.children.length > 0 && gc.collapsed);
                  }),
                ),
              );
            });

            const targetMode: 'overview' | 'contents' | 'all' = anyL1Collapsed
              ? anyL2Collapsed
                ? 'contents'
                : 'all'
              : anyL2Collapsed
                ? 'all'
                : 'overview';

            cycleLabel =
              targetMode === 'overview'
                ? 'Org Cycle：总览（仅一级）'
                : targetMode === 'contents'
                  ? 'Org Cycle：目录（展开两层）'
                  : 'Org Cycle：已全部展开';

            const visit = (id: string, depth: number) => {
              const n = nextNodes[id];
              if (!n || n.deletedAt) return;
              if (depth >= 1 && n.children.length > 0) {
                const collapsed =
                  targetMode === 'overview'
                    ? true
                    : targetMode === 'contents'
                      ? depth >= 2
                      : false;
                if (n.collapsed !== collapsed) {
                  nextNodes[id] = { ...n, collapsed, updatedAt: ctx.now };
                }
              }
              for (const cid of n.children) visit(cid, depth + 1);
            };
            for (const rid of rootIds) visit(rid, 0);
            return { ...curDb, nodes: nextNodes };
          },
          { source: 'user', recordHistory: false, triggerSync: false },
        );
      }

      syncStoreAfterKernelWrite(set, get);
      const latestDb = clientKernel.getDB();

      const activeId = get().activeBlockId;
      if (activeId) {
        const visible = get().getCurrentVisibleOrder();
        const visibleSet = new Set(visible);
        if (!visibleSet.has(activeId)) {
          let cur: string | null = latestDb.nodes[activeId]?.parentId ?? null;
          const seen = new Set<string>();
          while (cur && !seen.has(cur)) {
            seen.add(cur);
            if (visibleSet.has(cur)) {
              get().selectBlock(cur);
              break;
            }
            cur = latestDb.nodes[cur]?.parentId ?? null;
          }
        }
      }

      state.showToast(cycleLabel);
    },

    toggleJournalCollapsed: (journalId) => {
      if (!isKernelInitialized()) return;
      const node = clientKernel.getNode(journalId);
      if (!node || node.deletedAt) return;
      clientKernel.tree.toggleCollapse(journalId, {
        recordHistory: false,
        triggerSync: false,
      });
      syncStoreAfterKernelWrite(set, get);
    },

    toggleAllJournalsCollapsed: () => {
      if (!isKernelInitialized()) return false;
      const db = getDb();
      const journals = getJournalNodes(db);
      if (journals.length === 0) return false;
      const shouldCollapse = journals.some((j) => !j.collapsed);
      clientKernel.tx(
        'toggleAllJournalsCollapsed',
        (curDb, ctx) => {
          const nextNodes = { ...curDb.nodes };
          let changed = false;
          for (const j of journals) {
            const cur = nextNodes[j.id];
            if (cur && Boolean(cur.collapsed) !== shouldCollapse) {
              nextNodes[j.id] = { ...cur, collapsed: shouldCollapse, updatedAt: ctx.now };
              changed = true;
            }
          }
          return changed ? { ...curDb, nodes: nextNodes } : curDb;
        },
        { source: 'user', recordHistory: false, triggerSync: false },
      );
      syncStoreAfterKernelWrite(set, get);
      get().showToast(shouldCollapse ? '已折叠全部日期' : '已展开全部日期');
      return shouldCollapse;
    },

    insertEmptySiblingAndEdit: (anchorNodeId, position) => {
      if (!isKernelInitialized()) return;
      let createdId: string | null = null;
      clientKernel.tx(
        'insertEmptySiblingAndEdit',
        (curDb, ctx) => {
          const anchor = curDb.nodes[anchorNodeId];
          if (!anchor || anchor.deletedAt) return curDb;
          const targetParentId = anchor.parentId ?? anchor.id;
          const parent = curDb.nodes[targetParentId];
          if (!parent || parent.deletedAt) return curDb;

          const created = buildNewChildNode(
            parent.parentId === null ? parent.id : parent.rootId,
            parent.id,
            '',
            ctx.now,
          );
          createdId = created.id;
          const nextChildren = [...parent.children];
          if (anchor.parentId === null) {
            if (position === 'before') nextChildren.unshift(created.id);
            else nextChildren.push(created.id);
          } else {
            const idx = nextChildren.indexOf(anchorNodeId);
            if (idx >= 0) {
              nextChildren.splice(position === 'before' ? idx : idx + 1, 0, created.id);
            } else {
              nextChildren.push(created.id);
            }
          }
          return {
            ...curDb,
            nodes: {
              ...curDb.nodes,
              [parent.id]: {
                ...parent,
                collapsed: false,
                children: nextChildren,
                updatedAt: ctx.now,
              },
              [created.id]: created,
            },
          };
        },
        buildTxOptions(get(), { forceEditing: true, cursorOffset: 0 }),
      );
      if (createdId) {
        set({ vimSubMode: 'insert' });
        syncStoreAfterKernelWrite(set, get, {
          focusBlockId: createdId,
          cursorOffset: 0,
          forceEditing: true,
        });
      }
    },

    vimCutBlock: (nodeId) => {
      const state = get();
      const node = getDb().nodes[nodeId];
      if (!node || node.deletedAt || node.parentId === null || nodeId === state.zoomedBlockId) {
        return;
      }
      set({
        selectedBlockIds: [nodeId],
        selectedBlockIdSet: new Set([nodeId]),
      });
      state.cutSelectedBlocks();
      set({
        isEditingBlock: false,
        vimSubMode: 'normal',
      });
    },

    vimYankBlock: (nodeId) => {
      const db = getDb();
      const node = db.nodes[nodeId];
      if (!node || node.deletedAt) return;
      const plainText = exportNodesToMarkdown(db, [nodeId]);
      const payload = serializeNodesToPayload(db, [nodeId]);
      writeBlocksToClipboard(plainText, payload);
      get().showToast('已复制节点');
    },

    vimPasteBlocks: (anchorNodeId, position) => {
      if (!isKernelInitialized()) return false;
      const cached = getCachedClipboardBlocks();
      if (!cached || cached.payload.nodes.length === 0) {
        get().showToast('剪贴板为空（先用 dd 剪切或 yy 复制节点）');
        return false;
      }
      const state = get();
      const db = getDb();
      const { viewMode, activePageId, zoomedBlockId } = state;

      const anchor = anchorNodeId ? db.nodes[anchorNodeId] : undefined;
      let params: Parameters<typeof insertSubtreesInDb>[1] | null = null;
      if (
        anchor &&
        !anchor.deletedAt &&
        anchor.parentId !== null &&
        anchor.id !== zoomedBlockId
      ) {
        const isEmpty =
          anchor.content === '' &&
          anchor.children.length === 0 &&
          anchor.tags.length === 0 &&
          Object.keys(anchor.properties || {}).length === 0;
        if (isEmpty) {
          params = {
            replaceIds: [anchor.id],
            subtrees: cached.payload.nodes,
            propertyDefs: cached.payload.propertyDefs,
          };
        } else {
          const parent = db.nodes[anchor.parentId];
          const idx = parent ? parent.children.indexOf(anchor.id) : -1;
          params = {
            parentId: anchor.parentId,
            insertIndex: idx >= 0 ? (position === 'before' ? idx : idx + 1) : undefined,
            subtrees: cached.payload.nodes,
            propertyDefs: cached.payload.propertyDefs,
          };
        }
      } else {
        const targetParentId =
          viewMode === 'page'
            ? zoomedBlockId ?? activePageId
            : activePageId ?? getJournalNodes(db)[0]?.id ?? null;
        if (!targetParentId) return false;
        params = {
          parentId: targetParentId,
          subtrees: cached.payload.nodes,
          propertyDefs: cached.payload.propertyDefs,
        };
      }

      let insertedIds: string[] = [];
      clientKernel.tx(
        'vim:pasteBlocks',
        (curDb, ctx) => {
          const res = insertSubtreesInDb(curDb, params!, ctx.now);
          insertedIds = res.insertedIds;
          return res.db;
        },
        buildTxOptions(state),
      );

      if (insertedIds.length === 0) return false;
      const firstId = insertedIds[0];
      const latestDb = clientKernel.getDB();
      syncStoreAfterKernelWrite(set, get);
      set({
        activeBlockId: firstId,
        activeAncestorIds: computeAncestorIdSet(latestDb, firstId),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        selectionAnchorId: null,
        selectionFocusId: null,
        isEditingBlock: false,
        vimSubMode: 'normal',
      });
      get().showToast(
        insertedIds.length === 1 ? '已粘贴节点' : `已粘贴 ${insertedIds.length} 个节点`,
      );
      return true;
    },

    vimChangeBlock: (nodeId) => {
      const node = getDb().nodes[nodeId];
      if (!node || node.deletedAt) return;
      get().updateBlock(nodeId, '');
      get().startEditingBlock(nodeId, 0);
    },

    vimSetAllCollapsed: (collapsed) => {
      if (!isKernelInitialized()) return;
      const state = get();
      const db = getDb();
      const { viewMode, activePageId, zoomedBlockId } = state;
      const rootIds =
        viewMode === 'journals'
          ? getJournalNodes(db).map((j) => j.id)
          : zoomedBlockId
            ? [zoomedBlockId]
            : activePageId
              ? [activePageId]
              : [];
      if (rootIds.length === 0) return;

      clientKernel.tx(
        'vim:setAllCollapsed',
        (curDb, ctx) => {
          const nextNodes = { ...curDb.nodes };
          let changed = false;
          const visit = (id: string, isRootLevel: boolean) => {
            const n = nextNodes[id];
            if (!n || n.deletedAt) return;
            if (!isRootLevel && (n.children.length > 0 || Boolean(n.viewConfig))) {
              if (n.collapsed !== collapsed) {
                nextNodes[id] = { ...n, collapsed, updatedAt: ctx.now };
                changed = true;
              }
            }
            for (const cid of n.children) visit(cid, false);
          };
          for (const rid of rootIds) visit(rid, true);
          return changed ? { ...curDb, nodes: nextNodes } : curDb;
        },
        { source: 'user', recordHistory: false, triggerSync: false },
      );

      syncStoreAfterKernelWrite(set, get);
      state.showToast(collapsed ? '已全部折叠' : '已全部展开');
    },

    toggleFavoriteNode: (nodeId) => {
      if (!isKernelInitialized()) return;
      const before = clientKernel.getNode(nodeId)?.favorited;
      clientKernel.nodes.toggleFavorite(
        nodeId,
        buildTxOptions(get(), { recordHistory: false }),
      );
      syncStoreAfterKernelWrite(set, get);
      const after = clientKernel.getNode(nodeId)?.favorited;
      if (after !== before) {
        get().showToast(after ? '已收藏到左侧栏' : '已取消收藏');
      }
    },

    toggleFullWidthNode: (nodeId) => {
      if (!isKernelInitialized()) return;
      clientKernel.nodes.toggleFullWidth(
        nodeId,
        buildTxOptions(get(), { recordHistory: false }),
      );
      syncStoreAfterKernelWrite(set, get);
    },

    toggleViewModeForNode: (nodeId) => {
      if (!isKernelInitialized()) return;
      let enabled = false;
      let changed = false;
      clientKernel.tx(
        'toggleViewConfig',
        (curDb, ctx) => {
          const node = curDb.nodes[nodeId];
          if (!node || node.deletedAt || node.isSystem || node.isJournal) {
            enabled = Boolean(node?.viewConfig);
            return curDb;
          }
          changed = true;
          if (node.viewConfig) {
            const nextNodes: Record<string, InwardNode> = { ...curDb.nodes };
            let nextChildren = node.children;
            if (node.parentId === null && nextChildren.length === 0) {
              const firstChild = buildNewChildNode(node.id, node.id, '', ctx.now);
              nextNodes[firstChild.id] = firstChild;
              nextChildren = [firstChild.id];
            }
            const nextNode: InwardNode = {
              ...node,
              children: nextChildren,
              updatedAt: ctx.now,
            };
            delete nextNode.viewConfig;
            nextNodes[nodeId] = nextNode;
            enabled = false;
            return { ...curDb, nodes: nextNodes };
          }
          const viewConfig: NodeViewConfig = {
            layout: 'table',
            filters: [{ id: `f_${node.id}`, field: '$parentId', operator: 'eq', value: node.id }],
            sorts: [{ field: '$updatedAt', direction: 'desc' }],
            groupBy: null,
            columns: [
              { field: '$title', visible: true },
              { field: '$tags', visible: true },
              { field: '$updatedAt', visible: true },
            ],
          };
          enabled = true;
          return {
            ...curDb,
            nodes: {
              ...curDb.nodes,
              [nodeId]: {
                ...node,
                viewConfig,
                collapsed: false,
                updatedAt: ctx.now,
              },
            },
          };
        },
        buildTxOptions(get()),
      );
      if (!changed) return;
      syncStoreAfterKernelWrite(set, get);
      get().showToast(enabled ? '已开启视图表格' : '已关闭视图表格');
    },

    renamePageTitle: (rootId, newTitle) => {
      if (!isKernelInitialized()) return false;
      const beforeTitle = clientKernel.getNode(rootId)?.content;
      const res = clientKernel.nodes.renameRoot(
        rootId,
        newTitle,
        buildTxOptions(get(), { recordHistory: true }),
      );
      if (!res.ok) {
        if (res.message) get().showToast(res.message);
        return false;
      }
      syncStoreAfterKernelWrite(set, get);
      if (clientKernel.getNode(rootId)?.content !== beforeTitle) {
        get().showToast('标题已更新，双链与标签已同步');
      }
      return true;
    },

    promoteToPage: (nodeId) => {
      if (!isKernelInitialized()) return false;
      const node = clientKernel.getNode(nodeId);
      if (!node || node.deletedAt || node.parentId === null) {
        get().showToast('无法将该节点提升为独立页面');
        return false;
      }
      const { rootId } = clientKernel.nodes.promoteToRoot(nodeId, buildTxOptions(get()));
      if (!rootId) return false;
      syncStoreAfterKernelWrite(set, get);
      const rootNode = clientKernel.getNode(rootId);
      if (rootNode) {
        const loc: NavLocation = {
          viewMode: 'page',
          activePageId: rootNode.id,
          zoomedBlockId: null,
        };
        const current = get();
        const base = current.navHistory.slice(0, current.navIndex + 1);
        const nextHistory = [...base, loc].slice(-50);
        set({
          ...loc,
          navHistory: nextHistory,
          navIndex: nextHistory.length - 1,
          activeBlockId: null,
          activeAncestorIds: new Set(),
          selectedBlockIds: [],
          selectedBlockIdSet: new Set(),
          isEditingBlock: false,
        });
        get().showToast(`已提升为独立页面「${rootNode.content}」，原位置已保留页面引用`);
      }
      return true;
    },

    addChildToBlock: (parentId) => {
      if (!isKernelInitialized()) return;
      const { nodeId } = clientKernel.nodes.createChild(
        parentId,
        null,
        '',
        buildTxOptions(get(), { forceEditing: true, cursorOffset: 0 }),
      );
      syncStoreAfterKernelWrite(set, get, {
        focusBlockId: nodeId ?? undefined,
        cursorOffset: 0,
        forceEditing: true,
      });
    },

    updateBlock: (nodeId, content) => {
      if (!isKernelInitialized()) return;
      clientKernel.nodes.updateContent(nodeId, content, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    split: (nodeId, cursorOffset) => {
      if (!isKernelInitialized()) return;
      const batchId = `split:${nodeId}:${Date.now()}`;
      const res = clientKernel.tree.split(
        nodeId,
        cursorOffset,
        buildTxOptions(get(), { batchId, forceEditing: true }),
      );
      liftInlineTagsViaKernel(nodeId);
      syncStoreAfterKernelWrite(set, get, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
        forceEditing: true,
      });
    },

    mergeWithPrev: (nodeId) => {
      if (!isKernelInitialized()) return;
      const visibleOrder = get().getCurrentVisibleOrder();
      const res = clientKernel.tree.mergeWithPrev(
        nodeId,
        visibleOrder,
        buildTxOptions(get(), { forceEditing: true }),
      );
      syncStoreAfterKernelWrite(set, get, {
        focusBlockId: res.focusNodeId,
        cursorOffset: res.cursorOffset,
        forceEditing: true,
      });
    },

    indent: (nodeId, cursorOffset) => {
      if (!isKernelInitialized()) return;
      clientKernel.tree.indent(nodeId, buildTxOptions(get(), { cursorOffset }));
      syncStoreAfterKernelWrite(set, get, {
        focusBlockId: nodeId,
        cursorOffset,
      });
    },

    outdent: (nodeId, cursorOffset) => {
      if (!isKernelInitialized()) return;
      const zoomedBlockId = get().zoomedBlockId;
      const node = clientKernel.getNode(nodeId);
      if (zoomedBlockId && node?.parentId === zoomedBlockId) return;
      clientKernel.tree.outdent(nodeId, buildTxOptions(get(), { cursorOffset }));
      syncStoreAfterKernelWrite(set, get, {
        focusBlockId: nodeId,
        cursorOffset,
      });
    },

    moveUp: (nodeId, cursorOffset) => {
      if (!isKernelInitialized()) return;
      clientKernel.tree.moveUp(nodeId, buildTxOptions(get(), { cursorOffset }));
      syncStoreAfterKernelWrite(set, get, {
        focusBlockId: nodeId,
        cursorOffset,
      });
    },

    moveDown: (nodeId, cursorOffset) => {
      if (!isKernelInitialized()) return;
      clientKernel.tree.moveDown(nodeId, buildTxOptions(get(), { cursorOffset }));
      syncStoreAfterKernelWrite(set, get, {
        focusBlockId: nodeId,
        cursorOffset,
      });
    },

    dropBlock: (sourceId, targetId, position) => {
      if (!isKernelInitialized()) return;
      clientKernel.tree.moveToTarget(sourceId, targetId, position, buildTxOptions(get()));
      set({ draggedBlockId: null });
      syncStoreAfterKernelWrite(set, get, {
        focusBlockId: sourceId,
        cursorOffset: 0,
      });
    },

    toggleCollapseBlock: (nodeId) => {
      if (!isKernelInitialized()) return;
      clientKernel.tree.toggleCollapse(nodeId, {
        recordHistory: false,
        triggerSync: false,
      });
      syncStoreAfterKernelWrite(set, get);
    },

    toggleTodo: (nodeId) => {
      if (!isKernelInitialized()) return;
      const prevLen = clientKernel.getNode(nodeId)?.content.length ?? 0;
      clientKernel.nodes.toggleTodo(nodeId, buildTxOptions(get()));
      const nextLen = clientKernel.getNode(nodeId)?.content.length ?? 0;
      const adjustedCursor = Math.max(0, getLastKnownCursorOffset() + (nextLen - prevLen));
      syncStoreAfterKernelWrite(
        set,
        get,
        get().activeBlockId === nodeId && get().isEditingBlock
          ? { focusBlockId: nodeId, cursorOffset: adjustedCursor }
          : undefined,
      );
    },

    cycleTaskStatus: (nodeId) => {
      if (!isKernelInitialized()) return;
      const prevLen = clientKernel.getNode(nodeId)?.content.length ?? 0;
      clientKernel.nodes.cycleTaskStatus(nodeId, buildTxOptions(get()));
      const nextLen = clientKernel.getNode(nodeId)?.content.length ?? 0;
      const adjustedCursor = Math.max(0, getLastKnownCursorOffset() + (nextLen - prevLen));
      syncStoreAfterKernelWrite(
        set,
        get,
        get().activeBlockId === nodeId && get().isEditingBlock
          ? { focusBlockId: nodeId, cursorOffset: adjustedCursor }
          : undefined,
      );
    },

    setTaskStatus: (nodeId, status) => {
      if (!isKernelInitialized()) return;
      clientKernel.nodes.setTaskStatus(nodeId, status, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    updateTaskMeta: (nodeId, meta) => {
      if (!isKernelInitialized()) return;
      clientKernel.nodes.updateTaskMeta(nodeId, meta, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    toggleTaskTimer: (nodeId) => {
      if (!isKernelInitialized()) return;
      clientKernel.nodes.toggleTimer(nodeId, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    resetTaskTimer: (nodeId) => {
      if (!isKernelInitialized()) return;
      clientKernel.nodes.resetTimer(nodeId, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    deleteTaskTimeLog: (nodeId, logIndex) => {
      if (!isKernelInitialized()) return;
      clientKernel.nodes.deleteTimeLog(nodeId, logIndex, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    quickAddTask: (text, options) => {
      if (!isKernelInitialized()) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      const batchId = `quickAddTask:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      const todayRes = clientKernel.nodes.ensureJournal(getTodayDateString(), txOpts);
      const status = options?.status ?? 'TODO';
      const content = setTaskStatusInContent(trimmed, status);

      const journal = clientKernel.getNode(todayRes.node.id) ?? todayRes.node;
      const firstChildId = journal.children[0];
      const firstChild = firstChildId ? clientKernel.getNode(firstChildId) : null;
      let targetId = '';

      if (
        firstChild &&
        !firstChild.deletedAt &&
        firstChild.content.trim() === '' &&
        firstChild.children.length === 0 &&
        firstChild.tags.length === 0 &&
        Object.keys(firstChild.properties || {}).length === 0
      ) {
        targetId = firstChild.id;
        clientKernel.nodes.updateContent(targetId, content, txOpts);
      } else {
        clientKernel.tx(
          'quickAddTask:prepend',
          (curDb, ctx) => {
            const j = curDb.nodes[journal.id];
            if (!j) return curDb;
            const created = buildNewChildNode(j.id, j.id, content, ctx.now);
            targetId = created.id;
            return {
              ...curDb,
              nodes: {
                ...curDb.nodes,
                [j.id]: {
                  ...j,
                  children: [created.id, ...j.children],
                  updatedAt: ctx.now,
                },
                [created.id]: created,
              },
            };
          },
          txOpts,
        );
      }

      if (targetId) {
        liftInlineTagsViaKernel(targetId);
        applyNodeInitFields(targetId, options, txOpts);
      }

      syncStoreAfterKernelWrite(set, get);
      get().showToast('已添加任务到今日日记');
    },

    removeBlock: (nodeId, cleanedContent) => {
      if (!isKernelInitialized()) return;
      const state = get();
      const orig = clientKernel.getNode(nodeId);
      if (!orig || orig.deletedAt) return;
      if (orig.parentId === null) {
        state.removePage(nodeId);
        return;
      }

      const batchId = `removeBlock:${nodeId}:${Date.now()}`;
      const txOpts = buildTxOptions(state, { batchId });

      if (cleanedContent !== undefined && cleanedContent !== orig.content) {
        clientKernel.nodes.updateContent(nodeId, cleanedContent, txOpts);
      }

      const preDb = clientKernel.getDB();
      const hasMeaningfulSubtree = (() => {
        const queue = [nodeId];
        const seen = new Set<string>();
        while (queue.length > 0) {
          const curId = queue.pop()!;
          if (seen.has(curId)) continue;
          seen.add(curId);
          const cur = preDb.nodes[curId];
          if (!cur || cur.deletedAt) continue;
          if (cur.content.trim().length > 0 || Object.keys(cur.properties || {}).length > 0) {
            return true;
          }
          for (const cid of cur.children) queue.push(cid);
        }
        return false;
      })();

      const { focusNodeId, cursorOffset } = clientKernel.trash.deleteNode(nodeId, txOpts);
      const afterDb = clientKernel.getDB();

      const cleanedSidebar = state.rightSidebarItems.filter((item) => {
        const n = afterDb.nodes[item.nodeId];
        return Boolean(n && !n.deletedAt);
      });

      let nextZoomedBlockId = state.zoomedBlockId;
      if (nextZoomedBlockId && afterDb.nodes[nextZoomedBlockId]?.deletedAt) {
        const oldZoom = preDb.nodes[nextZoomedBlockId];
        const parentId = oldZoom?.parentId ?? null;
        nextZoomedBlockId =
          parentId &&
          afterDb.nodes[parentId] &&
          !afterDb.nodes[parentId].deletedAt &&
          afterDb.nodes[parentId].parentId !== null
            ? parentId
            : null;
      }

      syncStoreAfterKernelWrite(set, get, {
        focusBlockId:
          nextZoomedBlockId !== state.zoomedBlockId ? undefined : focusNodeId,
        cursorOffset,
      });

      const patch: Record<string, unknown> = {};
      if (cleanedSidebar.length !== state.rightSidebarItems.length) {
        patch.rightSidebarItems = cleanedSidebar;
        if (cleanedSidebar.length === 0) patch.rightSidebarOpen = false;
      }
      if (nextZoomedBlockId !== state.zoomedBlockId) {
        patch.zoomedBlockId = nextZoomedBlockId;
        patch.activeBlockId = null;
        patch.activeAncestorIds = new Set();
        patch.isEditingBlock = false;
      }
      if (Object.keys(patch).length > 0) {
        set(patch);
      }

      if (hasMeaningfulSubtree && afterDb.nodes[nodeId]?.deletedAt) {
        get().showToast('节点已移至回收站', {
          label: '立即恢复',
          onClick: () => get().undo(),
        });
      }
    },

    removePage: (rootId) => {
      if (!isKernelInitialized()) return false;
      const state = get();
      const target = clientKernel.getNode(rootId);
      if (!target || target.deletedAt) return false;
      if (target.isSystem) {
        get().showToast('系统内置视图不可删除');
        return false;
      }
      if (target.isJournal && target.journalDate === getTodayDateString()) {
        get().showToast('今日日记受保护，不可删除');
        return false;
      }

      clientKernel.trash.deleteNode(rootId, buildTxOptions(state));
      const afterDb = clientKernel.getDB();
      if (!afterDb.nodes[rootId]?.deletedAt) return false;

      const cleanedSidebar = state.rightSidebarItems.filter((item) => {
        const n = afterDb.nodes[item.nodeId];
        return Boolean(n && !n.deletedAt && n.rootId !== rootId);
      });

      syncStoreAfterKernelWrite(set, get);

      const viewingDeletedRoot = state.viewMode === 'page' && state.activePageId === rootId;
      const activeDeleted = Boolean(
        state.activeBlockId && afterDb.nodes[state.activeBlockId]?.deletedAt,
      );

      if (viewingDeletedRoot) {
        const journals = getJournalNodes(afterDb);
        const loc: NavLocation = {
          viewMode: 'journals',
          activePageId: journals[0]?.id ?? null,
          zoomedBlockId: null,
        };
        const base = state.navHistory.slice(0, state.navIndex + 1);
        const nextHistory = [...base, loc].slice(-50);
        set({
          ...loc,
          navHistory: nextHistory,
          navIndex: nextHistory.length - 1,
          activeBlockId: null,
          activeAncestorIds: new Set(),
          isEditingBlock: false,
          rightSidebarItems: cleanedSidebar,
          ...(cleanedSidebar.length === 0 ? { rightSidebarOpen: false } : {}),
        });
      } else {
        set({
          ...(activeDeleted
            ? {
                activeBlockId: null,
                activeAncestorIds: new Set(),
                isEditingBlock: false,
              }
            : {}),
          ...(cleanedSidebar.length !== state.rightSidebarItems.length
            ? {
                rightSidebarItems: cleanedSidebar,
                ...(cleanedSidebar.length === 0 ? { rightSidebarOpen: false } : {}),
              }
            : {}),
        });
      }

      get().showToast('页面已移至回收站', {
        label: '立即恢复',
        onClick: () => get().undo(),
      });
      return true;
    },

    restoreTrashedNode: (nodeId) => {
      if (!isKernelInitialized()) return;
      const res = clientKernel.trash.restoreNode(nodeId, buildTxOptions(get()));
      if (!res.ok) {
        if (res.message) get().showToast(res.message);
        return;
      }
      syncStoreAfterKernelWrite(set, get);
      const restored = clientKernel.getNode(nodeId);
      const isRoot = restored?.parentId === null;
      get().showToast(
        isRoot ? `已恢复页面「${restored?.content ?? ''}」` : '已恢复节点到原页面',
      );
    },

    purgeTrashedNode: (nodeId) => {
      if (!isKernelInitialized()) return;
      clientKernel.trash.purgeNode(nodeId, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
      get().showToast('已彻底删除');
    },

    emptyAllTrash: () => {
      if (!isKernelInitialized()) return;
      clientKernel.trash.emptyTrash(buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
      get().showToast('已清空回收站');
    },

    // --- Properties, Supertags & Multi-dimensional Views ---
    addPropertyDef: (name, type, options) => {
      const propertyDef = clientKernel.schema.createPropertyDef(
        { name, type, options },
        buildTxOptions(get()),
      );
      syncStoreAfterKernelWrite(set, get);
      return propertyDef;
    },

    editPropertyDef: (propId, patch) => {
      if (!isKernelInitialized()) return;
      clientKernel.schema.updatePropertyDef(propId, patch, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    removePropertyDef: (propId) => {
      if (!isKernelInitialized()) return;
      clientKernel.schema.deletePropertyDef(propId, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
      get().showToast('已删除属性定义');
    },

    setNodeProp: (nodeId, propId, value) => {
      if (!isKernelInitialized()) return;
      clientKernel.schema.setNodeProperty(nodeId, propId, value, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    removeNodeProp: (nodeId, propId) => {
      if (!isKernelInitialized()) return;
      clientKernel.schema.removeNodeProperty(nodeId, propId, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    addTagToNode: (nodeId, tag) => {
      if (!isKernelInitialized()) return;
      clientKernel.schema.addNodeTag(nodeId, tag, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    removeTagFromNode: (nodeId, tag) => {
      if (!isKernelInitialized()) return;
      clientKernel.schema.removeNodeTag(nodeId, tag, buildTxOptions(get()));
      syncStoreAfterKernelWrite(set, get);
    },

    setTagSchemaProps: (rootNodeId, propertyIds) => {
      if (!isKernelInitialized()) return;
      clientKernel.schema.setNodeSchemaProperties(
        rootNodeId,
        propertyIds,
        buildTxOptions(get()),
      );
      syncStoreAfterKernelWrite(set, get);
      get().showToast('标签属性模板已更新');
    },

    setTagExtends: (rootNodeId, parentTagIds) => {
      if (!isKernelInitialized()) return;
      clientKernel.schema.setNodeExtendsTags(
        rootNodeId,
        parentTagIds,
        buildTxOptions(get()),
      );
      syncStoreAfterKernelWrite(set, get);
      get().showToast('标签继承关系已更新');
    },

    addParentTagByTitle: (rootNodeId, parentTitle) => {
      if (!isKernelInitialized()) return;
      const clean = parentTitle.trim().replace(/^#+/, '');
      if (!clean) return;
      const db = getDb();
      const target = db.nodes[rootNodeId];
      if (!target || target.deletedAt || target.parentId !== null) return;

      const batchId = `addParentTag:${rootNodeId}:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      let parentNode = findTagNodeByName(db, clean);
      if (!parentNode) {
        parentNode = clientKernel.nodes.ensureRoot(clean, txOpts).node;
      }
      if (parentNode.id === rootNodeId) {
        get().showToast('不能继承自身');
        return;
      }
      const existing = target.extendsTagIds ?? [];
      if (existing.includes(parentNode.id)) return;
      clientKernel.schema.setNodeExtendsTags(
        rootNodeId,
        [...existing, parentNode.id],
        txOpts,
      );
      syncStoreAfterKernelWrite(set, get);
      const updated = clientKernel.getNode(rootNodeId);
      if ((updated?.extendsTagIds?.length ?? 0) === existing.length) {
        get().showToast('无法继承该标签（会产生循环继承）');
        return;
      }
      get().showToast('标签继承关系已更新');
    },

    createView: (input) => {
      const node = clientKernel.schema.createViewNode(
        {
          name: input.name,
          parentId: input.parentId,
          favorited: input.favorited,
          config: {
            layout: input.layout ?? 'table',
            filters: input.filters ?? [],
            sorts: input.sorts ?? [{ field: '$updatedAt', direction: 'desc' }],
            groupBy: input.groupBy ?? null,
            columns: input.columns ?? [
              { field: '$title', visible: true },
              { field: '$tags', visible: true },
              { field: '$updatedAt', visible: true },
            ],
          },
        },
        buildTxOptions(get()),
      );
      syncStoreAfterKernelWrite(set, get);
      const vc = node.viewConfig!;
      return {
        id: node.id,
        name: node.content,
        layout: vc.layout,
        filters: vc.filters,
        sorts: vc.sorts,
        groupBy: vc.groupBy,
        columns: vc.columns,
        createdAt: node.createdAt,
        updatedAt: node.updatedAt,
      };
    },

    updateView: (viewId, patch) => {
      if (!isKernelInitialized()) return;
      clientKernel.schema.updateViewConfig(viewId, patch, {
        source: 'user',
        recordHistory: false,
        triggerSync: false,
      });
      syncStoreAfterKernelWrite(set, get);
    },

    removeView: (viewId) => {
      get().removePage(viewId);
    },

    createChildUnderParentWithFields: (parentId, content, init) => {
      if (!isKernelInitialized()) return null;
      const trimmed = content.trim();
      if (!trimmed) return null;
      const db = getDb();
      const parent = db.nodes[parentId];
      if (!parent || parent.deletedAt) return null;

      const batchId = `createChild:${parentId}:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      const finalContent = init?.status
        ? setTaskStatusInContent(trimmed, init.status)
        : trimmed;
      const targetRootId = parent.parentId === null ? parent.id : parent.rootId;

      const activeChildren = parent.children.filter((cid) => {
        const c = db.nodes[cid];
        return Boolean(c && !c.deletedAt);
      });
      const soleChild =
        parent.parentId === null && activeChildren.length === 1
          ? db.nodes[activeChildren[0]]
          : null;
      let targetId = '';

      if (
        soleChild &&
        soleChild.content.trim() === '' &&
        soleChild.children.length === 0 &&
        soleChild.tags.length === 0 &&
        Object.keys(soleChild.properties || {}).length === 0
      ) {
        if (soleChild.id.startsWith('journal_init_')) {
          clientKernel.tx(
            'createChild:replacePlaceholder',
            (curDb, ctx) => {
              const p = curDb.nodes[parentId];
              const s = curDb.nodes[soleChild.id];
              if (!p || !s) return curDb;
              const created = buildNewChildNode(targetRootId, p.id, finalContent, ctx.now);
              targetId = created.id;
              return {
                ...curDb,
                nodes: {
                  ...curDb.nodes,
                  [s.id]: { ...s, deletedAt: ctx.now, autoPruned: true, updatedAt: ctx.now },
                  [p.id]: {
                    ...p,
                    collapsed: false,
                    children: p.children.map((cid) => (cid === s.id ? created.id : cid)),
                    updatedAt: ctx.now,
                  },
                  [created.id]: created,
                },
              };
            },
            txOpts,
          );
        } else {
          targetId = soleChild.id;
          clientKernel.nodes.updateContent(targetId, finalContent, txOpts);
        }
      } else {
        targetId = clientKernel.nodes.createChild(parentId, null, finalContent, txOpts).nodeId ?? '';
      }

      if (targetId) {
        liftInlineTagsViaKernel(targetId);
        applyNodeInitFields(targetId, init, txOpts);
      }

      syncStoreAfterKernelWrite(set, get);
      return targetId || null;
    },

    createSiblingAfterWithFields: (afterNodeId, content, init) => {
      if (!isKernelInitialized()) return null;
      const trimmed = content.trim();
      if (!trimmed) return null;
      const db = getDb();
      const anchor = db.nodes[afterNodeId];
      if (!anchor || anchor.deletedAt) return null;
      if (!anchor.parentId) {
        return get().createChildUnderParentWithFields(anchor.id, trimmed, init);
      }
      const parent = db.nodes[anchor.parentId];
      if (!parent || parent.deletedAt) return null;

      const batchId = `createSibling:${afterNodeId}:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      const finalContent = init?.status
        ? setTaskStatusInContent(trimmed, init.status)
        : trimmed;
      let createdId = '';

      clientKernel.tx(
        'createSiblingAfter',
        (curDb, ctx) => {
          const p = curDb.nodes[parent.id];
          if (!p || p.deletedAt) return curDb;
          const created = buildNewChildNode(anchor.rootId, p.id, finalContent, ctx.now);
          createdId = created.id;
          const insertIdx = p.children.indexOf(afterNodeId);
          const nextChildren = [...p.children];
          if (insertIdx >= 0) nextChildren.splice(insertIdx + 1, 0, created.id);
          else nextChildren.push(created.id);
          return {
            ...curDb,
            nodes: {
              ...curDb.nodes,
              [p.id]: {
                ...p,
                collapsed: false,
                children: nextChildren,
                updatedAt: ctx.now,
              },
              [created.id]: created,
            },
          };
        },
        txOpts,
      );

      if (createdId) {
        liftInlineTagsViaKernel(createdId);
        applyNodeInitFields(createdId, init, txOpts);
      }

      syncStoreAfterKernelWrite(set, get);
      return createdId || null;
    },

    createRootWithFields: (title, init) => {
      if (!isKernelInitialized()) return null;
      const trimmed = title.trim();
      if (!trimmed) return null;
      const batchId = `createRoot:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      const res = clientKernel.nodes.ensureRoot(trimmed, txOpts);
      applyNodeInitFields(res.node.id, init, txOpts);
      syncStoreAfterKernelWrite(set, get);
      return res.node.id;
    },

    createChildInTodayWithFields: (content, init) => {
      if (!isKernelInitialized()) return null;
      const trimmed = content.trim();
      if (!trimmed) return null;
      const todayRes = clientKernel.nodes.ensureJournal(
        getTodayDateString(),
        buildTxOptions(get()),
      );
      return get().createChildUnderParentWithFields(todayRes.node.id, trimmed, init);
    },

    ingestQuickCaptures: (items) => {
      if (!isKernelInitialized() || !items || items.length === 0) return 0;
      const batchId = `quickCaptures:${Date.now()}`;
      const txOpts = buildTxOptions(get(), { batchId });
      let insertedCount = 0;

      for (const item of items) {
        const trimmed = (item.content || '').trim();
        if (!trimmed) continue;
        const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(item.journalDate || '')
          ? item.journalDate
          : getTodayDateString();
        const ensured = clientKernel.nodes.ensureJournal(dateStr, txOpts);
        const curDb = clientKernel.getDB();
        const journal = curDb.nodes[ensured.node.id];
        if (!journal) continue;

        const activeChildren = journal.children.filter((cid) => {
          const c = curDb.nodes[cid];
          return Boolean(c && !c.deletedAt);
        });
        const soleChild =
          activeChildren.length === 1 ? curDb.nodes[activeChildren[0]] : null;
        const now = item.createdAt > 0 ? item.createdAt : Date.now();
        let targetId = '';

        if (
          soleChild &&
          soleChild.content.trim() === '' &&
          soleChild.children.length === 0 &&
          soleChild.tags.length === 0 &&
          Object.keys(soleChild.properties || {}).length === 0
        ) {
          if (soleChild.id.startsWith('journal_init_')) {
            clientKernel.tx(
              'ingestQuickCapture:replacePlaceholder',
              (d) => {
                const j = d.nodes[journal.id];
                const s = d.nodes[soleChild.id];
                if (!j || !s) return d;
                const created = buildNewChildNode(j.id, j.id, trimmed, now);
                targetId = created.id;
                return {
                  ...d,
                  nodes: {
                    ...d.nodes,
                    [s.id]: { ...s, deletedAt: now, autoPruned: true, updatedAt: now },
                    [j.id]: {
                      ...j,
                      children: j.children.map((cid) => (cid === s.id ? created.id : cid)),
                      updatedAt: Math.max(j.updatedAt, now),
                    },
                    [created.id]: created,
                  },
                };
              },
              txOpts,
            );
          } else {
            targetId = soleChild.id;
            clientKernel.nodes.updateContent(targetId, trimmed, txOpts);
          }
        } else {
          targetId =
            clientKernel.nodes.createChild(journal.id, null, trimmed, txOpts).nodeId ?? '';
        }

        if (targetId) {
          liftInlineTagsViaKernel(targetId);
          insertedCount += 1;
        }
      }

      if (insertedCount > 0) {
        syncStoreAfterKernelWrite(set, get);
      }
      return insertedCount;
    },

    insertWikiLink: (nodeId) => {
      if (!isKernelInitialized()) return;
      const node = clientKernel.getNode(nodeId);
      if (!node) return;
      const nextContent = `${node.content}[[]]`;
      clientKernel.nodes.updateContent(
        nodeId,
        nextContent,
        buildTxOptions(get(), {
          focusBlockId: nodeId,
          cursorOffset: nextContent.length - 2,
          forceEditing: true,
        }),
      );
      syncStoreAfterKernelWrite(set, get, {
        focusBlockId: nodeId,
        cursorOffset: nextContent.length - 2,
        forceEditing: true,
      });
    },

    insertMath: (nodeId) => {
      if (!isKernelInitialized()) return;
      const node = clientKernel.getNode(nodeId);
      if (!node) return;
      const nextContent = `${node.content}$$`;
      clientKernel.nodes.updateContent(
        nodeId,
        nextContent,
        buildTxOptions(get(), {
          focusBlockId: nodeId,
          cursorOffset: nextContent.length - 1,
          forceEditing: true,
        }),
      );
      syncStoreAfterKernelWrite(set, get, {
        focusBlockId: nodeId,
        cursorOffset: nextContent.length - 1,
        forceEditing: true,
      });
    },

    importMarkdownToActivePage: (markdown) => {
      if (!isKernelInitialized()) return;
      const rootId = get().activePageId;
      if (!rootId) return;
      const subtrees = parseMarkdownToSubtrees(markdown);
      if (subtrees.length === 0) return;
      clientKernel.tx(
        'importMarkdownToActivePage',
        (curDb, ctx) =>
          insertSubtreesInDb(curDb, { parentId: rootId, subtrees }, ctx.now).db,
        buildTxOptions(get()),
      );
      syncStoreAfterKernelWrite(set, get);
      get().showToast('已导入 Markdown 到当前页面');
    },

    restoreFromJson: (jsonText) => {
      if (!isKernelInitialized()) return false;
      try {
        const parsed = JSON.parse(jsonText) as Partial<InwardDB>;
        if (!parsed || typeof parsed !== 'object' || !parsed.nodes || typeof parsed.nodes !== 'object') {
          get().showToast('备份文件格式不正确（需要 Inward v2 JSON 备份）');
          return false;
        }
        const normalized: InwardDB = {
          version: 2,
          nodes: parsed.nodes,
          propertyDefs: parsed.propertyDefs ?? {},
        };
        clientKernel.tx(
          'restoreFromJson',
          (_curDb, ctx) => ensureDefaultSystemViewsInDb(normalized, ctx.now),
          buildTxOptions(get()),
        );
        const todayRes = clientKernel.nodes.ensureJournal(
          getTodayDateString(),
          buildTxOptions(get(), { recordHistory: false }),
        );
        const latestDb = clientKernel.getDB();
        const initialLoc: NavLocation = {
          viewMode: 'journals',
          activePageId: todayRes.node.id,
          zoomedBlockId: null,
        };
        syncStoreAfterKernelWrite(set, get);
        set({
          ...initialLoc,
          navHistory: [initialLoc],
          navIndex: 0,
          activeBlockId: null,
          activeAncestorIds: new Set(),
          isEditingBlock: false,
        });
        get().showToast(`已恢复 ${Object.keys(latestDb.nodes).length} 个节点`);
        return true;
      } catch {
        get().showToast('JSON 解析失败，请检查备份文件');
        return false;
      }
    },

    resetDemoData: () => {
      if (!isKernelInitialized()) return;
      const { rootId } = resetClientKernelToSeed(getTodayDateString());
      const initialLoc: NavLocation = {
        viewMode: 'journals',
        activePageId: rootId,
        zoomedBlockId: null,
      };
      syncStoreAfterKernelWrite(set, get);
      set({
        ...initialLoc,
        navHistory: [initialLoc],
        navIndex: 0,
        activeBlockId: null,
        activeAncestorIds: new Set(),
        selectedBlockIds: [],
        selectedBlockIdSet: new Set(),
        isEditingBlock: false,
      });
      get().showToast('已重置示例数据');
    },

    seedSamplePastJournals: () => {
      if (!isKernelInitialized()) return;
      const sampleDocs: Record<number, string> = {
        [-1]: '- 整理昨日阅读笔记与待办清单\n  - 梳理核心概念和行动项\n- DONE 晚间散步 30 分钟',
        [-2]: '- 周末复盘：本周重点推进事项\n  - 优化移动端单手操作体验\n  - 整理常用页面与标签结构\n- 读《设计心理学》第 3 章：头脑中的知识与外界的知识',
        [-3]: '- 灵感碎片：把日常记录与多维表格打通\n  - 所有任务自动聚合进任务视图\n- TODO 预约下周体检时间',
        [-4]: '- 晨间计划\n  - 完成周报初稿\n  - 同步各端笔记数据\n- 记录一条数学公式笔记 $E = mc^2$',
        [-5]: '- 尝试用大纲拆分复杂任务\n  - 第一步：列出所有子问题\n  - 第二步：逐个拆成可执行动作',
        [-6]: '- 上周回顾与下周目标设定\n  - 保持每日记录习惯，及时折叠归档历史日期',
      };

      const txOpts = { source: 'user' as const, recordHistory: false, triggerSync: false };
      let changed = false;

      for (const offset of [-1, -2, -3, -4, -5, -6]) {
        const dt = new Date();
        dt.setDate(dt.getDate() + offset);
        const dateStr = getTodayDateString(dt);
        const ensured = clientKernel.nodes.ensureJournal(dateStr, txOpts);
        const jNode = clientKernel.getNode(ensured.node.id);
        if (!jNode) continue;
        const hasRealContent = jNode.children.some((cid) => {
          const child = clientKernel.getNode(cid);
          return Boolean(
            child && !child.deletedAt && (child.content.trim() !== '' || child.children.length > 0),
          );
        });
        if (!hasRealContent) {
          const subtrees = parseMarkdownToSubtrees(sampleDocs[offset]);
          if (subtrees.length > 0) {
            clientKernel.tx(
              'seedSamplePastJournals',
              (curDb, ctx) =>
                insertSubtreesInDb(curDb, { parentId: jNode.id, subtrees }, ctx.now).db,
              txOpts,
            );
            changed = true;
          }
        }
      }

      if (changed) {
        syncStoreAfterKernelWrite(set, get);
      }
      get().showToast('已生成前 6 天示例日记');
    },
  };
}
