export interface ClipboardEventState {
  searchOpen: boolean;
  exportOpen: boolean;
  trashOpen: boolean;
  syncOpen: boolean;
  shortcutsOpen: boolean;
  updateOpen: boolean;
  settingsOpen: boolean;
  selectedBlockIds: string[];
  activeBlockId: string | null;
  zoomedBlockId: string | null;
  activePageId: string | null;
  viewMode: string;
  copySelectedBlocks(data: DataTransfer | null): void;
  cutSelectedBlocks(data: DataTransfer | null): void;
  pasteNodesIntoSelection(input: { payload: unknown; plainText: string }): boolean;
  updateBlock(id: string, text: string): void;
  createChildUnderParentWithFields(id: string, text: string): void;
  createChildInTodayWithFields(text: string): void;
  showToast(message: string): void;
}

interface ClipboardNode {
  content: string;
  deletedAt?: number | null;
}

export interface BlockClipboardEventDependencies {
  getState(): ClipboardEventState;
  isEditableElement(element: Element | null): boolean;
  isSyntheticClipboardCopy(): boolean;
  readBlocks(data: DataTransfer | null): { payload: unknown; plainText: string };
  getNode(id: string): ClipboardNode | undefined;
  saveImageAsset(file: File, name: string): Promise<{ markdown: string }>;
}

function hasOpenModal(state: ClipboardEventState): boolean {
  return state.searchOpen || state.exportOpen || state.trashOpen || state.syncOpen ||
    state.shortcutsOpen || state.updateOpen || state.settingsOpen;
}

export function createBlockClipboardEventHandlers(deps: BlockClipboardEventDependencies) {
  const onCopy = (event: ClipboardEvent) => {
    if (event.defaultPrevented || deps.isSyntheticClipboardCopy()) return;
    const state = deps.getState();
    if (hasOpenModal(state) || deps.isEditableElement(document.activeElement) ||
        state.selectedBlockIds.length === 0 || window.getSelection()?.toString()) return;
    event.preventDefault();
    state.copySelectedBlocks(event.clipboardData);
  };

  const onCut = (event: ClipboardEvent) => {
    if (event.defaultPrevented || deps.isSyntheticClipboardCopy()) return;
    const state = deps.getState();
    if (hasOpenModal(state) || deps.isEditableElement(document.activeElement) ||
        state.selectedBlockIds.length === 0) return;
    event.preventDefault();
    state.cutSelectedBlocks(event.clipboardData);
  };

  const onPaste = (event: ClipboardEvent) => {
    if (event.defaultPrevented) return;
    const state = deps.getState();
    if (hasOpenModal(state) || deps.isEditableElement(document.activeElement)) return;

    const images: File[] = [];
    if (event.clipboardData?.items) {
      for (const item of Array.from(event.clipboardData.items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) images.push(file);
        }
      }
    }
    if (images.length === 0 && event.clipboardData?.files) {
      for (const file of Array.from(event.clipboardData.files)) {
        if (file.type.startsWith('image/')) images.push(file);
      }
    }
    if (images.length > 0) {
      event.preventDefault();
      void (async () => {
        const markdowns: string[] = [];
        for (const file of images) {
          try {
            markdowns.push((await deps.saveImageAsset(file, file.name)).markdown);
          } catch (error) {
            state.showToast(error instanceof Error ? error.message : '图片粘贴失败');
          }
        }
        if (markdowns.length === 0) return;
        const insertText = markdowns.join(' ');
        const latest = deps.getState();
        const targetId = latest.activeBlockId || latest.selectedBlockIds.at(-1) || null;
        const targetNode = targetId ? deps.getNode(targetId) : undefined;
        if (targetId && targetNode && !targetNode.deletedAt) {
          const separator = targetNode.content && !/\s$/.test(targetNode.content) ? ' ' : '';
          latest.updateBlock(targetId, `${targetNode.content}${separator}${insertText}`);
        } else if (latest.zoomedBlockId && deps.getNode(latest.zoomedBlockId)) {
          latest.createChildUnderParentWithFields(latest.zoomedBlockId, insertText);
        } else if (latest.viewMode === 'page' && latest.activePageId && deps.getNode(latest.activePageId)) {
          latest.createChildUnderParentWithFields(latest.activePageId, insertText);
        } else {
          latest.createChildInTodayWithFields(insertText);
        }
      })();
      return;
    }

    const { payload, plainText } = deps.readBlocks(event.clipboardData);
    if ((!payload && !plainText.trim()) || !state.pasteNodesIntoSelection({ payload, plainText })) return;
    event.preventDefault();
  };

  return { onCopy, onCut, onPaste };
}
