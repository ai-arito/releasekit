import { lazyPanel } from "../../shared/lazy-panel";

export const BannerDialog = lazyPanel(() => import("./banner-dialog").then(m => m.BannerDialog));
