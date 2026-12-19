import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Calendar,
  CheckSquare,
  Home,
  PanelLeft,
  PanelRight,
  Search,
} from 'lucide-react';
import { getAllNonJournalPages } from '@inward/core';
import { useInwardStore } from './store/useInwardStore';
import { PageEditorView } from './components/PageEditorView';
import { SearchModal } from './components/SearchModal';
import { ExportModal } from './components/ExportModal';
import { RightSidebar } from './components/RightSidebar';
import { RichInlineContent } from './components/RichInlineContent';
import { SettingsMenu } from './components/SettingsMenu';

export const App: React.FC = () => {
  const init = useInwardStore((s) => s.init);
  const ready = useInwardStore((s) => s.ready);
  const dbPages = useInwardStore((s) => s.db.pages);
  const viewMode = useInwardStore((s) => s.viewMode);
  const activePageId = useInwardStore((s) => s.activePageId);
  const deviceOverride = useInwardStore((s) => s.deviceOverride);
  const openJournals = useInwardStore((s) => s.openJournals);
  const openTasks = useInwardStore((s) => s.openTasks);
  const openAllPages = useInwardStore((s) => s.openAllPages);
  const openPageById = useInwardStore((s) => s.openPageById);
  const setSearchOpen = useInwardStore((s) => s.setSearchOpen);
  const rightSidebarOpen = useInwardStore((s) => s.rightSidebarOpen);
  const rightSidebarCount = useInwardStore((s) => s.rightSidebarItems.length);
  const setRightSidebarOpen = useInwardStore((s) => s.setRightSidebarOpen);
  const undo = useInwardStore((s) => s.undo);
  const redo = useInwardStore((s) => s.redo);
  const selectBlock = useInwardStore((s) => s.selectBlock);
  const goBack = useInwardStore((s) => s.goBack);
  const goForward = useInwardStore((s) => s.goForward);
  const canGoBack = useInwardStore((s) => s.navIndex > 0);
  const canGoForward = useInwardStore(
    (s) => s.navIndex >= 0 && s.navIndex < s.navHistory.length - 1,
  );
  const toastMessage = useInwardStore((s) => s.toastMessage);

  const [leftSidebarOpen, setLeftSidebarOpen] = useState(true);
  const [windowWidth, setWindowWidth] = useState(
    typeof window !== 'undefined' ? window.innerWidth : 1200,
  );

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Global shortcuts: Escape clear focus/selection, Ctrl/Cmd+K search, Ctrl/Cmd+Z undo/redo, Alt+←/→ back/forward
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        const state = useInwardStore.getState();
        if (!state.searchOpen && !state.exportOpen && state.activeBlockId) {
          selectBlock(null);
        }
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          goBack();
          return;
        }
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          goForward();
          return;
        }
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const key = e.key.toLowerCase();
      const inPlainInput =
        document.activeElement?.tagName === 'TEXTAREA' ||
        document.activeElement?.tagName === 'INPUT';
      if (key === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      } else if (key === 'z' && !inPlainInput) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [setSearchOpen, undo, redo, goBack, goForward, selectBlock]);

  const handleBlankAreaMouseDown = (e: React.MouseEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (!target || target.closest('[data-block-interactive="true"]')) return;
    if (useInwardStore.getState().activeBlockId) {
      selectBlock(null);
    }
  };

  const isMobile =
    deviceOverride === 'mobile' ||
    (deviceOverride === 'auto' && windowWidth < 768);
  const isSimulatedMobileFrame = deviceOverride === 'mobile' && windowWidth >= 768;
  const canSwitchDevice = windowWidth >= 768;

  const pages = useMemo(
    () => getAllNonJournalPages({ version: 1, pages: dbPages, blocks: {} }),
    [dbPages],
  );

  if (!ready) {
    return <div className="h-full" />;
  }

  const navHistoryButtons = (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        disabled={!canGoBack}
        onClick={goBack}
        title="后退 (Alt + ←)"
        className="rounded-md p-1.5 text-stone-500 transition-colors hover:bg-stone-200/60 hover:text-stone-800 disabled:pointer-events-none disabled:opacity-25"
      >
        <ArrowLeft size={16} />
      </button>
      <button
        type="button"
        disabled={!canGoForward}
        onClick={goForward}
        title="前进 (Alt + →)"
        className="rounded-md p-1.5 text-stone-500 transition-colors hover:bg-stone-200/60 hover:text-stone-800 disabled:pointer-events-none disabled:opacity-25"
      >
        <ArrowRight size={16} />
      </button>
    </div>
  );

  const homeButton = (
    <button
      type="button"
      onClick={openJournals}
      title="回到日记主页"
      className={`rounded-md p-1.5 transition-colors hover:bg-stone-200/60 hover:text-stone-800 ${
        viewMode === 'journals' ? 'text-stone-800' : 'text-stone-500'
      }`}
    >
      <Home size={17} />
    </button>
  );

  const rightSidebarButton = (
    <button
      type="button"
      onClick={() => setRightSidebarOpen(!rightSidebarOpen)}
      title="右侧边栏（Shift+点击链接或圆点可打开）"
      className={`relative rounded-md p-1.5 transition-colors hover:bg-stone-200/60 hover:text-stone-800 ${
        rightSidebarOpen ? 'bg-stone-200/60 text-stone-800' : 'text-stone-500'
      }`}
    >
      <PanelRight size={18} />
      {rightSidebarCount > 0 && !rightSidebarOpen && (
        <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-amber-600" />
      )}
    </button>
  );

  const renderMobileShell = () => (
    <div
      className={`relative flex h-full flex-col bg-[#fbfaf8] ${
        isSimulatedMobileFrame
          ? 'mx-auto my-4 h-[calc(100%-2rem)] w-[390px] overflow-hidden rounded-[32px] border-[6px] border-stone-800 shadow-2xl'
          : 'w-full'
      }`}
    >
      <header className="flex h-12 shrink-0 items-center justify-between px-3">
        <div className="flex items-center gap-1.5">
          {navHistoryButtons}
          <span className="text-[15px] font-semibold tracking-tight text-stone-900">Inward</span>
        </div>
        <div className="flex items-center gap-0.5">
          {homeButton}
          {rightSidebarButton}
          <SettingsMenu isMobile={true} canSwitchDevice={canSwitchDevice} />
        </div>
      </header>

      <main
        onMouseDown={handleBlankAreaMouseDown}
        className="flex-1 overflow-y-auto [scrollbar-gutter:stable]"
      >
        <PageEditorView isMobile={true} />
      </main>

      <RightSidebar isMobile={true} isSimulatedMobileFrame={isSimulatedMobileFrame} />

      <nav
        className="safe-bottom fixed bottom-0 left-0 right-0 z-20 flex h-14 items-center justify-around border-t border-stone-200/80 bg-[#fbfaf8]/95 backdrop-blur"
        style={isSimulatedMobileFrame ? { position: 'absolute' } : undefined}
      >
        {[
          { label: '日记', icon: <Calendar size={20} />, active: viewMode === 'journals', onClick: openJournals },
          { label: '任务', icon: <CheckSquare size={20} />, active: viewMode === 'tasks', onClick: openTasks },
          { label: '页面', icon: <BookOpen size={20} />, active: viewMode === 'all-pages', onClick: openAllPages },
          { label: '搜索', icon: <Search size={20} />, active: false, onClick: () => setSearchOpen(true) },
        ].map((tab) => (
          <button
            key={tab.label}
            type="button"
            onClick={tab.onClick}
            className={`flex flex-col items-center gap-0.5 px-6 py-1 text-[11px] ${
              tab.active ? 'text-stone-900' : 'text-stone-400'
            }`}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );

  const navItemClass = (active: boolean) =>
    `flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] transition-colors ${
      active
        ? 'bg-stone-200/70 font-medium text-stone-900'
        : 'text-stone-600 hover:bg-stone-200/50 hover:text-stone-900'
    }`;

  const renderDesktopShell = () => (
    <div className="flex h-full w-full overflow-hidden bg-[#fbfaf8]">
      {leftSidebarOpen && (
        <aside className="flex w-56 shrink-0 flex-col border-r border-stone-200/70 bg-[#f6f4f0]">
          <div className="flex h-12 items-center px-4">
            <button
              type="button"
              onClick={openJournals}
              className="text-[15px] font-semibold tracking-tight text-stone-900 hover:text-stone-600"
            >
              Inward
            </button>
          </div>

          <div className="space-y-0.5 px-2">
            <button
              type="button"
              onClick={() => setSearchOpen(true)}
              className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-[13px] text-stone-500 hover:bg-stone-200/50 hover:text-stone-900"
            >
              <Search size={15} />
              <span className="flex-1">搜索</span>
              <kbd className="text-[11px] text-stone-400">Ctrl K</kbd>
            </button>
            <button
              type="button"
              onClick={openJournals}
              className={navItemClass(viewMode === 'journals')}
            >
              <Calendar size={15} />
              <span>日记</span>
            </button>
            <button
              type="button"
              onClick={openTasks}
              className={navItemClass(viewMode === 'tasks')}
            >
              <CheckSquare size={15} />
              <span>任务</span>
            </button>
            <button
              type="button"
              onClick={openAllPages}
              className={navItemClass(viewMode === 'all-pages')}
            >
              <BookOpen size={15} />
              <span>所有页面</span>
            </button>
          </div>

          <div className="mt-5 flex-1 overflow-y-auto px-2 pb-4">
            <div className="mb-1 px-2.5 text-[11px] font-medium text-stone-400">最近</div>
            {pages.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => openPageById(p.id)}
                className={navItemClass(viewMode === 'page' && activePageId === p.id)}
              >
                <span className="truncate">
                  <RichInlineContent
                    content={p.title}
                    stripTodoPrefix={false}
                    inlineOnly={true}
                    interactiveLinks={false}
                  />
                </span>
              </button>
            ))}
          </div>
        </aside>
      )}

      <div className="flex flex-1 flex-col overflow-hidden">
        <header className="flex h-12 shrink-0 items-center justify-between px-3">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setLeftSidebarOpen((v) => !v)}
              title={leftSidebarOpen ? '收起左侧栏' : '展开左侧栏'}
              className="rounded-md p-1.5 text-stone-500 transition-colors hover:bg-stone-200/60 hover:text-stone-800"
            >
              <PanelLeft size={18} />
            </button>
            {navHistoryButtons}
          </div>
          <div className="flex items-center gap-0.5">
            {homeButton}
            {rightSidebarButton}
            <SettingsMenu isMobile={false} canSwitchDevice={canSwitchDevice} />
          </div>
        </header>

        <main
          onMouseDown={handleBlankAreaMouseDown}
          className="flex-1 overflow-y-auto [scrollbar-gutter:stable]"
        >
          <PageEditorView isMobile={false} />
        </main>
      </div>

      <RightSidebar isMobile={false} />
    </div>
  );

  return (
    <div className={`h-full w-full ${isSimulatedMobileFrame ? 'bg-stone-200/80' : ''}`}>
      {isMobile ? renderMobileShell() : renderDesktopShell()}
      <SearchModal />
      <ExportModal />

      {toastMessage && (
        <div className="fixed bottom-20 left-1/2 z-50 -translate-x-1/2 rounded-full bg-stone-900/90 px-4 py-2 text-xs text-white shadow-lg sm:bottom-6">
          {toastMessage}
        </div>
      )}
    </div>
  );
};

export default App;
