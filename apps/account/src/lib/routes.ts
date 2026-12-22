import { lazy, type ComponentType } from "react";
import { matchPath } from "react-router-dom";

const preloaders: Array<{ patterns: string[]; load: () => Promise<unknown> }> = [];

export function lazyPage<T extends ComponentType<any>>(paths: string | string[], load: () => Promise<{ default: T }>) {
  let pending: ReturnType<typeof load> | undefined;
  const start = () => pending ??= load().catch(error => {
    pending = undefined;
    throw error;
  });
  preloaders.push({ patterns: typeof paths === "string" ? [paths] : paths, load: start });
  return lazy(start);
}

export function preloadRoute(path: string) {
  const [pathname] = path.split(/[?#]/, 1);
  if (!pathname) return;
  for (const { patterns, load } of preloaders) {
    if (patterns.some(pattern => matchPath(pattern, pathname))) void load().catch(() => {});
  }
}
