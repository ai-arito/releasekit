import { ACCOUNT_ORIGIN } from "@service-arito/brand";
import { supportHref } from "@service-arito/brand/contracts";
import { Button, OutsideScreen } from "@service-arito/ui";
import { Hourglass, LinkBreak, PauseCircle, Prohibit } from "@phosphor-icons/react/dist/ssr";
import { renderToStaticMarkup } from "react-dom/server";
import sharedStyles from "@service-arito/ui/styles.css?inline";
import { REPORT_CONTACT } from "../shared/contact";

export const PUBLIC_FONT_PREFIX = "/assets/figtree-latin-";

export function publicPageMarkup({ title, message, kind, contactHref, code }: {
  title: string; message: string; kind: 404 | 410 | "stopped" | "paused" | 429; contactHref: string; code: string | null;
}): string {
  const icon = kind === 429 ? <Hourglass size={26} /> : kind === "paused" || kind === 410 ? <PauseCircle size={26} />
    : kind === "stopped" ? <Prohibit size={26} /> : <LinkBreak size={26} />;
  const screen = renderToStaticMarkup(<OutsideScreen service="links.releasekit.example.com" title={title} icon={icon}
    termsHref={`${ACCOUNT_ORIGIN}/terms/li1`} privacyHref={`${ACCOUNT_ORIGIN}/privacy/li1`} supportHref={supportHref("li1")}
    actions={<Button size="lg" block href={contactHref}>{REPORT_CONTACT}</Button>}
    note={<>{code && <div>links.releasekit.example.com/{code}</div>}<div>詐欺・フィッシングなど問題のあるリンクの通報</div></>}
  >{message && <p className="public-link-message">{message}</p>}</OutsideScreen>);
  return `<!doctype html><html lang="ja" data-theme="system" data-astryx-theme="neutral"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} | links.releasekit.example.com</title><style>${sharedStyles}\nbody{font-family:var(--ff);color:var(--ink);background:var(--bg)}\n.public-link-message{color:var(--ink-2);font-size:var(--text-md);line-height:var(--lh-ui);text-align:center}</style></head><body>${screen}</body></html>`;
}
