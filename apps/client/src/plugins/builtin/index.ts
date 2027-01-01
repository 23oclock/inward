import type { InwardKernel, KernelPlugin } from '@inward/kernel';
import { latexSuitePlugin } from './latexSuitePlugin.ts';
import { vimModePlugin } from './vimModePlugin.ts';
import { gtdTasksPlugin } from './gtdTasksPlugin.ts';
import { uiLayoutPlugin } from './uiLayoutPlugin.ts';

export const BUILTIN_PLUGINS: readonly KernelPlugin[] = [
  latexSuitePlugin,
  vimModePlugin,
  gtdTasksPlugin,
  uiLayoutPlugin,
];

export function registerBuiltinPlugins(kernel: InwardKernel): void {
  for (const plugin of BUILTIN_PLUGINS) {
    kernel.plugins.register(plugin);
  }
}

export {
  latexSuitePlugin,
  vimModePlugin,
  gtdTasksPlugin,
  uiLayoutPlugin,
};
