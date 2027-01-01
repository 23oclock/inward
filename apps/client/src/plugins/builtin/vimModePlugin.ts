import type { KernelPlugin } from '@inward/kernel';
import { loadVimMode } from '../../utils/uiPrefs.ts';

export const vimModePlugin: KernelPlugin = {
  manifest: {
    id: 'inward.vim-mode',
    name: 'Vim Mode',
    version: '1.0.0',
    engine: '^3.0.0',
    builtin: true,
    capabilities: ['commands', 'ui:slots', 'storage'],
  },
  activate(ctx) {
    const readEnabled = (): boolean => {
      if (typeof window !== 'undefined') {
        return loadVimMode();
      }
      return ctx.storage.get<boolean>('enabled') ?? false;
    };

    const syncStoreVimMode = async (enabled: boolean) => {
      if (typeof window === 'undefined') return;
      try {
        const { useInwardStore } = await import('../../store/useInwardStore');
        useInwardStore.getState().setVimMode(enabled);
      } catch {
        // headless / test fallback
      }
    };

    const toggleVim = async (explicit?: boolean) => {
      const current = readEnabled();
      const next = typeof explicit === 'boolean' ? explicit : !current;
      ctx.storage.set('enabled', next);
      await syncStoreVimMode(next);
    };

    if (readEnabled()) {
      ctx.storage.set('enabled', true);
      void syncStoreVimMode(true);
    }

    ctx.registerCommand<{ enabled?: boolean }>({
      id: 'ui.toggleVimMode',
      title: '切换 Vim 模式',
      category: 'Editor',
      argsSchema: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean' },
        },
      },
      run: async (_cmdCtx, args) => {
        await toggleVim(args?.enabled);
      },
    });

    ctx.registerExtension('menu.settings', {
      id: 'inward.vim-mode.menu',
      label: 'Vim 模式',
      group: 'view',
      order: 20,
      checked: () => readEnabled(),
      onSelect: () => toggleVim(),
    });
  },
  async deactivate() {
    if (typeof window !== 'undefined') {
      try {
        const { useInwardStore } = await import('../../store/useInwardStore');
        useInwardStore.getState().setVimMode(false);
      } catch {
        // headless / test fallback
      }
    }
  },
};
