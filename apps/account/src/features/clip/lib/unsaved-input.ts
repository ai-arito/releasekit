const edited = new Set<EventTarget & { readonly isConnected: boolean }>();

function record(event: Event) {
  if (!event.isTrusted) return;
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement)) return;
  if (!target.closest("main") || target.closest("[data-unsaved-ignore]")) return;
  edited.add(target);
}

export function trackUnsavedInput(): () => void {
  document.addEventListener("input", record, true);
  document.addEventListener("change", record, true);
  return () => {
    document.removeEventListener("input", record, true);
    document.removeEventListener("change", record, true);
    edited.clear();
  };
}

export function hasUnsavedInput(): boolean {
  for (const element of edited) if (!element.isConnected) edited.delete(element);
  return edited.size > 0;
}
