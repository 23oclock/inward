import React from 'react';

export interface PluginErrorBoundaryProps {
  /** Optional plugin identifier for diagnostics. */
  pluginId?: string;
  /** Optional extension slot identifier for diagnostics. */
  slotId?: string;
  /** Custom fallback node or render function; defaults to a quiet inline badge. */
  fallback?: React.ReactNode | ((error: Error, reset: () => void) => React.ReactNode);
  /** Optional error callback for telemetry or host logging. */
  onError?: (error: Error, info: React.ErrorInfo) => void;
  children: React.ReactNode;
}

interface PluginErrorBoundaryState {
  error: Error | null;
}

/**
 * Lightweight ErrorBoundary for plugin extension slots.
 * Isolates plugin rendering failures with a quiet fallback so host UI never crashes.
 */
export class PluginErrorBoundary extends React.Component<
  PluginErrorBoundaryProps,
  PluginErrorBoundaryState
> {
  state: PluginErrorBoundaryState = { error: null };

  static getDerivedStateFromError(rawError: unknown): PluginErrorBoundaryState {
    const error =
      rawError instanceof Error
        ? rawError
        : new Error(typeof rawError === 'string' ? rawError : 'Plugin render error');
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const scope = [this.props.pluginId, this.props.slotId].filter(Boolean).join(':');
    console.warn(`[PluginErrorBoundary${scope ? ` ${scope}` : ''}]`, error, info.componentStack);
    this.props.onError?.(error, info);
  }

  private handleReset = (): void => {
    this.setState({ error: null });
  };

  render(): React.ReactNode {
    const { error } = this.state;
    if (!error) {
      return this.props.children;
    }

    const { fallback, pluginId } = this.props;
    if (typeof fallback === 'function') {
      return fallback(error, this.handleReset);
    }
    if (fallback !== undefined) {
      return fallback;
    }

    const label = pluginId ? `${pluginId} 渲染异常` : '扩展渲染异常';
    return (
      <span
        role="status"
        title={error.message}
        className="inline-flex items-center rounded bg-stone-100/80 px-1.5 py-0.5 text-[11px] leading-none text-stone-400 select-none"
      >
        {label}
      </span>
    );
  }
}
