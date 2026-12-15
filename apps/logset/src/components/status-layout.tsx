import { ACCOUNT_ORIGIN, pageTitle } from '@service-arito/brand';
import { supportHref } from '@service-arito/brand/contracts';
import { buttonClass, OutsideScreen, ServiceGlyph } from '@service-arito/ui';
import { useEffect, type ReactNode, type Ref } from 'react';
export function StatusLayout({ icon, title, message, children }: {
  icon: ReactNode; title: string; message?: ReactNode; children?: ReactNode;
}) {
  useEffect(() => { document.title = pageTitle('logset', title); }, [title]);
  return <OutsideScreen service="logset" title={title} icon={icon} actions={children} note={message} termsHref={`${ACCOUNT_ORIGIN}/terms/logset`} privacyHref={`${ACCOUNT_ORIGIN}/privacy/logset`} supportHref={supportHref('logset')} />;
}
export function AccountSignInButton({ href, ref }: { href: string; ref?: Ref<HTMLAnchorElement> }) {
  return <a ref={ref} className={buttonClass({ size: 'lg', block: true })} href={href}><ServiceGlyph icon="account" size={20} />アカウントでログイン</a>;
}
