import { lazy, Suspense, type ComponentType } from "react";

export function lazyPanel<Props extends object>(load: () => Promise<ComponentType<Props>>) {
  const Panel = lazy(async () => ({ default: await load() }));
  function DeferredPanel(props: Props) {
    return <Suspense fallback={null}><Panel {...props} /></Suspense>;
  }
  const preload = () => { void load().catch(() => undefined); };
  return Object.assign(DeferredPanel, { preload, intent: { onPointerEnter: preload, onFocus: preload } });
}

export const WorkLocalesModal = lazyPanel(() => import("../../components/work-locales-modal").then(m => m.WorkLocalesModal));
