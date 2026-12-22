import { lazyPanel } from "../../shared/lazy-panel";

export const QrCodePanel = lazyPanel(() => import("./qr-code").then(m => m.QrCodePanel));
export const QrCodeDialog = lazyPanel(() => import("./qr-code").then(m => m.QrCodeDialog));
