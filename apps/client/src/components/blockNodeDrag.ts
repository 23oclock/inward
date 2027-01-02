import type React from 'react';
import { getBlockDropPosition, type BlockDropPosition } from './blockNodeInteractionLogic.ts';

export interface BlockNodeDragDependencies {
  blockId: string;
  getDraggedBlockId(): string | null;
  setDraggedBlockId(id: string): void;
  dropPosition: BlockDropPosition | null;
  setDropPosition(position: BlockDropPosition | null): void;
  dropBlock(sourceId: string, targetId: string, position: BlockDropPosition): void;
  getContent(id: string): string | undefined;
  updateBlock(id: string, content: string): void;
  saveImageAsset(file: File, name: string): Promise<{ markdown: string }>;
  showToast(message: string): void;
}

export function createBlockNodeDragHandlers(deps: BlockNodeDragDependencies) {
  const onDragStart = (event: React.DragEvent) => {
    event.dataTransfer.setData('text/plain', deps.blockId);
    event.dataTransfer.effectAllowed = 'move';
    deps.setDraggedBlockId(deps.blockId);
  };

  const onDragOver = (event: React.DragEvent<HTMLDivElement>) => {
    const draggedId = deps.getDraggedBlockId();
    const hasExternalFiles = !draggedId && Array.from(event.dataTransfer.types || []).includes('Files');
    if (hasExternalFiles) {
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'copy';
      return;
    }
    if (!draggedId || draggedId === deps.blockId) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    const rect = event.currentTarget.getBoundingClientRect();
    deps.setDropPosition(getBlockDropPosition(event.clientY, rect.top, rect.height));
  };

  const onDragLeave = (event: React.DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node)) deps.setDropPosition(null);
  };

  const onDrop = (event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const files = Array.from(event.dataTransfer.files ?? []).filter((file) => file.type.startsWith('image/'));
    const draggedId = deps.getDraggedBlockId();
    if (files.length > 0 && !draggedId) {
      deps.setDropPosition(null);
      void (async () => {
        const markdowns: string[] = [];
        for (const file of files) {
          try {
            markdowns.push((await deps.saveImageAsset(file, file.name)).markdown);
          } catch (error) {
            deps.showToast(error instanceof Error ? error.message : '图片保存失败');
          }
        }
        if (markdowns.length === 0) return;
        const content = deps.getContent(deps.blockId) ?? '';
        const separator = content && !/\s$/.test(content) ? ' ' : '';
        deps.updateBlock(deps.blockId, `${content}${separator}${markdowns.join(' ')}`);
      })();
      return;
    }
    const sourceId = draggedId || event.dataTransfer.getData('text/plain');
    const position = deps.dropPosition;
    deps.setDropPosition(null);
    if (sourceId && position && sourceId !== deps.blockId) {
      deps.dropBlock(sourceId, deps.blockId, position);
    }
  };

  return { onDragStart, onDragOver, onDragLeave, onDrop };
}
