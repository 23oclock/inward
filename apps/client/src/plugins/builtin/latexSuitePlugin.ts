import type { KernelPlugin } from '@inward/kernel';

export const latexSuitePlugin: KernelPlugin = {
  manifest: {
    id: 'inward.latex-suite',
    name: 'LaTeX Suite',
    version: '1.0.0',
    engine: '^3.0.0',
    builtin: true,
    capabilities: ['ui:slots', 'commands', 'nodes:write'],
  },
  activate(ctx) {
    ctx.registerExtension('editor.extensions', {
      id: 'inward.latex-suite.cm',
      order: 10,
      create: () => [],
    });

    ctx.registerCommand<{ nodeId: string; formula?: string }>({
      id: 'latex.insertInlineMath',
      title: '插入行内公式 ($...$)',
      category: 'Editor',
      argsSchema: {
        type: 'object',
        required: ['nodeId'],
        properties: {
          nodeId: { type: 'string' },
          formula: { type: 'string' },
        },
      },
      run: (_cmdCtx, args) => {
        const node = ctx.kernel.getNode(args.nodeId);
        if (!node) return;
        const snippet = `$${args.formula ?? ''}$`;
        const nextContent = node.content ? `${node.content} ${snippet}` : snippet;
        ctx.kernel.nodes.updateContent(args.nodeId, nextContent, {
          source: 'plugin',
          pluginId: 'inward.latex-suite',
        });
      },
    });

    ctx.registerCommand<{ nodeId: string; formula?: string }>({
      id: 'latex.insertBlockMath',
      title: '插入块级公式 ($$...$$)',
      category: 'Editor',
      argsSchema: {
        type: 'object',
        required: ['nodeId'],
        properties: {
          nodeId: { type: 'string' },
          formula: { type: 'string' },
        },
      },
      run: (_cmdCtx, args) => {
        const node = ctx.kernel.getNode(args.nodeId);
        if (!node) return;
        const snippet = `$$${args.formula ?? ''}$$`;
        const nextContent = node.content ? `${node.content}\n${snippet}` : snippet;
        ctx.kernel.nodes.updateContent(args.nodeId, nextContent, {
          source: 'plugin',
          pluginId: 'inward.latex-suite',
        });
      },
    });
  },
};
