import React from 'react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : String(error ?? '未知渲染错误'),
    };
  }

  componentDidCatch(error: unknown) {
    console.error('[Inward ErrorBoundary]', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-full w-full flex-col items-center justify-center bg-[#fbfaf8] px-6 text-center text-stone-700">
          <div className="max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-sm">
            <h2 className="text-base font-semibold text-stone-900">界面渲染遇到异常</h2>
            <p className="mt-2 break-words text-xs leading-5 text-stone-500">
              你的笔记数据仍在本地安全保存，刷新页面即可恢复显示。
            </p>
            {this.state.message && (
              <pre className="mt-3 max-h-28 overflow-auto rounded-lg bg-stone-50 p-2.5 text-left text-[11px] text-rose-600">
                {this.state.message}
              </pre>
            )}
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-lg bg-stone-900 px-4 py-1.5 text-xs font-medium text-white hover:bg-stone-700"
            >
              刷新恢复
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
