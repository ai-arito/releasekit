import type { SavedWorkContext } from "@service-arito/brand/contracts";

export function bootstrapPath(search: string, savedContext: SavedWorkContext) {
  const params = new URLSearchParams(search);
  for (const key of ["q", "state", "channel", "platform", "untranslated", "hide"]) params.delete(key);
  params.set("scope", "selected");
  params.delete("savedCircle");
  params.delete("savedWork");
  if (savedContext && !params.has("circle") && !params.has("work")) {
    params.set("savedCircle", savedContext.circleId);
    if (savedContext.workId) params.set("savedWork", savedContext.workId);
  }
  return "/bootstrap?" + params;
}
