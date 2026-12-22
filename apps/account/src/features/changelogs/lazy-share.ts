import { lazyPanel } from "../shared/lazy-panel";

export const ShareCardDialog = lazyPanel(() => import("./share-card-dialog").then(m => m.ShareCardDialog));
