import React, { useEffect, useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, X } from 'lucide-react';
import {
  getLinkedReferences,
  getNodeDisplayTitle,
  parseTodoPrefix,
} from '@inward/core';
import { clientKernel, isKernelInitialized } from '../kernel/clientKernel';
import { useInwardStore } from '../store/useInwardStore';
import { RichInlineContent } from './RichInlineContent';

interface LinkedReferencesProps {
  pageId: string;
}

export const LinkedReferences: React.FC<LinkedReferencesProps> = ({ pageId }) => {
  const db = useInwardStore((s) => s.db);
  const openPageById = useInwardStore((s) => s.openPageById);
  const toggleTodo = useInwardStore((s) => s.toggleTodo);
  const [collapsed, setCollapsed] = useState(true);

  useEffect(() => {
    setCollapsed(true);
  }, [pageId]);

  const groups = useMemo(
    () => (isKernelInitialized() ? clientKernel.query.getLinkedReferences(pageId) : getLinkedReferences(db, pageId)),
    [db, pageId],
  );
  const totalCount = groups.reduce((acc, g) => acc + g.items.length, 0);

  if (totalCount === 0) return null;

  return (
    <section className="group/refs mt-8 pt-6 pb-8">
      <div
        className={`border-t border-stone-200/60 pt-4 transition-opacity duration-200 ${
          collapsed
            ? 'opacity-40 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/refs:opacity-100 focus-within:opacity-100'
            : 'opacity-100'
        }`}
      >
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="flex items-center gap-1 text-xs font-medium text-stone-500 hover:text-stone-900"
        >
          {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
          <span>{totalCount} 个反向链接</span>
        </button>

        {!collapsed && (
          <div className="mt-2 space-y-2.5 pl-4">
            {groups.map((group) => (
              <div key={group.sourceRoot.id}>
                <button
                  type="button"
                  onClick={() => openPageById(group.sourceRoot.id)}
                  className="mb-0.5 text-left text-xs font-medium text-stone-600 hover:text-stone-950"
                >
                  <RichInlineContent
                    content={getNodeDisplayTitle(group.sourceRoot)}
                    stripTodoPrefix={false}
                    inlineOnly={true}
                    interactiveLinks={false}
                  />
                </button>
                <div className="ml-1 border-l border-stone-200/70 pl-2.5">
                  {group.items.map(({ node, ancestors }) => {
                    const { status } = parseTodoPrefix(node.content);
                    return (
                      <div
                        key={node.id}
                        onClick={() => openPageById(group.sourceRoot.id, node.id)}
                        className="cursor-pointer rounded px-1.5 py-0.5 hover:bg-stone-100/80"
                      >
                        {ancestors.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1 pl-3.5 text-[11px] leading-4 text-stone-400">
                            {ancestors.map((a, idx) => (
                              <React.Fragment key={a.id}>
                                {idx > 0 && <span>›</span>}
                                <span className="max-w-[220px] truncate">
                                  <RichInlineContent
                                    content={a.content}
                                    inlineOnly={true}
                                    interactiveLinks={false}
                                  />
                                </span>
                              </React.Fragment>
                            ))}
                          </div>
                        )}
                        <div className="flex items-start gap-2 text-[13.5px] leading-5 text-stone-700">
                          <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-stone-400" />
                          <div className="min-w-0 flex-1">
                            {status && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  toggleTodo(node.id);
                                }}
                                className={`inward-todo-btn ${
                                  status === 'DONE'
                                    ? 'is-done'
                                    : status === 'CANCELED'
                                      ? 'is-canceled'
                                      : ''
                                }`}
                              >
                                {status === 'DONE' ? (
                                  <Check size={10} strokeWidth={3} />
                                ) : status === 'CANCELED' ? (
                                  <X size={10} strokeWidth={2.5} />
                                ) : null}
                              </button>
                            )}
                            <RichInlineContent
                              content={node.content}
                              interactiveLinks={true}
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
};
