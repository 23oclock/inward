import {
  type InwardNode,
  getLinkedReferences,
  getNodeDisplayTitle,
  getTodayDateString,
} from '@inward/core';
import { useInwardStore } from '../store/useInwardStore';
import { isTouchMobileViewport } from './uiPrefs';

export function isPageDeletable(node: InwardNode | null | undefined): boolean {
  if (!node || node.deletedAt || node.parentId !== null) return false;
  if (node.isJournal && node.journalDate === getTodayDateString()) return false;
  return true;
}

export function confirmAndDeletePage(rootId: string): boolean {
  const store = useInwardStore.getState();
  const root = store.db.nodes[rootId];
  if (!isPageDeletable(root)) {
    if (root?.isJournal && root.journalDate === getTodayDateString()) {
      store.showToast('今日日记不可删除');
    }
    return false;
  }

  const displayTitle = getNodeDisplayTitle(root);
  const refGroups = getLinkedReferences(store.db, root.id);
  const refCount = refGroups.reduce((acc, g) => acc + g.items.length, 0);

  const label = root.isJournal ? '历史日记' : '页面';
  const refHint =
    refCount > 0 ? `\n注意：当前有 ${refCount} 处反向链接引用了此${label}。` : '';
  const isMobile = isTouchMobileViewport();
  const ok = window.confirm(
    `确定将${label}「${displayTitle}」移至回收站吗？${refHint}\n${
      isMobile ? '可随时在回收站中恢复。' : '可随时在回收站中恢复或按 Ctrl+Z 撤销。'
    }`,
  );
  if (!ok) return false;

  return store.removePage(rootId);
}
