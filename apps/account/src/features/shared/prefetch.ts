import type { SavedWorkContext } from "@service-arito/brand/contracts";
import { parseContext } from "@service-arito/li1-core/browser";
import { api } from "../../lib/api";
import { cachedData, loadCached } from "../../lib/api-cache";
import { api as bannerApi } from "../banners/lib/api";
import { bootstrapPath } from "../changelogs/bootstrap";
import { loadSession } from "../clip/lib/session";
import { dashboardPath, loadCirclePage } from "../links/lib/dashboard-data";
import { parseListView } from "../links/lib/list-view";

export function prefetchFeature(pathname: string, search: string, savedContext: SavedWorkContext = null) {
  if (pathname === "/app/banners") {
    const key = "/banner/bootstrap";
    if (!cachedData(key)) void loadCached(key, () => bannerApi("/bootstrap")).catch(() => undefined);
  } else if (pathname === "/app/changelogs") {
    const key = "/logset" + bootstrapPath(search, savedContext);
    if (!cachedData(key)) void api(key).catch(() => undefined);
  } else if (pathname === "/app/links") {
    const context = parseContext(search);
    const view = parseListView(search, context);
    if (context && view && !cachedData("/li1" + dashboardPath(context, view, 0))) {
      void loadCirclePage(context, view, 0).catch(() => undefined);
    }
  } else if (pathname === "/app/clip" || pathname.startsWith("/app/clip/")) {
    if (!cachedData("/clip/session")) void loadSession().catch(() => undefined);
  }
}
