import type { ReactNode } from 'react';
import { Notice as SharedNotice, type NoticeTone } from '@service-arito/ui';
export function Notice({ children, tone = 'danger', title, actions }: { children?: ReactNode; tone?: NoticeTone; title?: ReactNode; actions?: ReactNode }) {
  return <SharedNotice tone={tone} title={title} actions={actions} announce={tone === 'danger'}>{children}</SharedNotice>;
}
