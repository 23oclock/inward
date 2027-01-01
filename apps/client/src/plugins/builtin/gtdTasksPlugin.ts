import React from 'react';
import { isTaskNode, parseTodoPrefix } from '@inward/core';
import type { KernelPlugin } from '@inward/kernel';

const LazyGtdTaskTrailing = React.lazy(() =>
  import('./GtdTaskTrailing').then((m) => ({ default: m.GtdTaskTrailing })),
);

export const gtdTasksPlugin: KernelPlugin = {
  manifest: {
    id: 'inward.gtd-tasks',
    name: 'GTD Tasks & Timer',
    version: '1.0.0',
    engine: '^3.0.0',
    builtin: true,
    capabilities: ['nodes:read', 'nodes:write', 'commands', 'ui:slots'],
  },
  activate(ctx) {
    ctx.registerCommand<{ nodeId: string }>({
      id: 'node.toggleTodo',
      title: '切换任务状态 (TODO / DONE)',
      category: 'Tasks',
      argsSchema: {
        type: 'object',
        required: ['nodeId'],
        properties: { nodeId: { type: 'string' } },
      },
      run: (_cmdCtx, args) => {
        ctx.kernel.nodes.toggleTodo(args.nodeId, {
          source: 'plugin',
          pluginId: 'inward.gtd-tasks',
        });
      },
    });

    ctx.registerCommand<{ nodeId: string }>({
      id: 'node.cycleTaskStatus',
      title: '循环切换任务状态',
      category: 'Tasks',
      argsSchema: {
        type: 'object',
        required: ['nodeId'],
        properties: { nodeId: { type: 'string' } },
      },
      run: (_cmdCtx, args) => {
        ctx.kernel.nodes.cycleTaskStatus(args.nodeId, {
          source: 'plugin',
          pluginId: 'inward.gtd-tasks',
        });
      },
    });

    ctx.registerCommand<{ nodeId: string }>({
      id: 'node.toggleTimer',
      title: '开始/暂停任务计时器',
      category: 'Tasks',
      argsSchema: {
        type: 'object',
        required: ['nodeId'],
        properties: { nodeId: { type: 'string' } },
      },
      run: (_cmdCtx, args) => {
        ctx.kernel.nodes.toggleTimer(args.nodeId, {
          source: 'plugin',
          pluginId: 'inward.gtd-tasks',
        });
      },
    });

    ctx.registerExtension('block.trailing', {
      id: 'inward.gtd-tasks.controls',
      order: 10,
      when: (node) => isTaskNode(node) || Boolean(parseTodoPrefix(node.content)),
      render: ({ node, isMobile }) =>
        React.createElement(
          React.Suspense,
          { fallback: null },
          React.createElement(LazyGtdTaskTrailing, { node, isMobile }),
        ),
    });
  },
};
