import type { KernelPlugin } from '@inward/kernel';
import { applyThemeTokens, type InwardThemeTokens } from '../../theme/tokens.ts';

export const uiLayoutPlugin: KernelPlugin = {
  manifest: {
    id: 'inward.ui-layout',
    name: 'UI Layout & Theme',
    version: '1.0.0',
    engine: '^3.0.0',
    builtin: true,
    capabilities: ['commands', 'storage'],
  },
  activate(ctx) {
    ctx.registerCommand<{ enabled: boolean }>({
      id: 'ui.setFullWidth',
      title: '设置宽屏显示',
      category: 'Layout',
      argsSchema: {
        type: 'object',
        required: ['enabled'],
        properties: { enabled: { type: 'boolean' } },
      },
      run: async (_cmdCtx, args) => {
        ctx.storage.set('fullWidth', args.enabled);
        if (typeof window !== 'undefined') {
          try {
            const { useInwardStore } = await import('../../store/useInwardStore');
            useInwardStore.getState().setFullWidth(args.enabled);
          } catch {
            // headless / test fallback
          }
        }
      },
    });

    ctx.registerCommand<{ open?: boolean }>({
      id: 'ui.toggleLeftSidebar',
      title: '切换左侧边栏',
      category: 'Layout',
      argsSchema: {
        type: 'object',
        properties: { open: { type: 'boolean' } },
      },
      run: (_cmdCtx, args) => {
        const current = ctx.storage.get<boolean>('leftSidebarOpen') ?? true;
        const next = typeof args?.open === 'boolean' ? args.open : !current;
        ctx.storage.set('leftSidebarOpen', next);
      },
    });

    ctx.registerCommand<{ nodeId?: string }>({
      id: 'ui.openRightSidebar',
      title: '在右侧边栏打开节点',
      category: 'Layout',
      argsSchema: {
        type: 'object',
        properties: { nodeId: { type: 'string' } },
      },
      run: async (_cmdCtx, args) => {
        if (typeof window !== 'undefined') {
          try {
            const { useInwardStore } = await import('../../store/useInwardStore');
            if (args?.nodeId) {
              useInwardStore.getState().openInRightSidebar(args.nodeId);
            } else {
              useInwardStore.getState().setRightSidebarOpen(true);
            }
          } catch {
            // headless / test fallback
          }
        }
      },
    });

    ctx.registerCommand<{ message: string; durationMs?: number }>({
      id: 'ui.showToast',
      title: '显示提示信息',
      category: 'Layout',
      argsSchema: {
        type: 'object',
        required: ['message'],
        properties: {
          message: { type: 'string' },
          durationMs: { type: 'number' },
        },
      },
      run: async (_cmdCtx, args) => {
        ctx.storage.set('lastToast', args.message);
        if (typeof window !== 'undefined') {
          try {
            const { useInwardStore } = await import('../../store/useInwardStore');
            useInwardStore.getState().showToast(args.message, undefined, args.durationMs);
          } catch {
            // headless / test fallback
          }
        }
      },
    });

    ctx.registerCommand<{ tokens: Partial<InwardThemeTokens> }>({
      id: 'ui.setThemeTokens',
      title: '应用主题 Token',
      category: 'Theme',
      argsSchema: {
        type: 'object',
        required: ['tokens'],
        properties: {
          tokens: { type: 'object' },
        },
      },
      run: (_cmdCtx, args) => {
        const next = applyThemeTokens(args.tokens);
        ctx.storage.set('themeTokens', next);
      },
    });
  },
};
