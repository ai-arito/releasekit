import { Heading } from '@astryxdesign/core/Heading';
import { WarningCircle } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { useFeedback } from "./feedback-button";
import { OutsideLayout } from "@service-arito/ui";

export function AuthLayout({ children, form = false, state = false }: { children: ReactNode; form?: boolean; state?: boolean }) {
  const feedback = useFeedback(null);
  return <><OutsideLayout service="account" termsHref="/terms" privacyHref="/privacy" supportHref="/app/support?from=account" onFeedback={feedback.show} legalExtra={<Link to="/tokushoho">特定商取引法に基づく表記</Link>}>
    <div className={`outside__card${form ? "" : " auth-card"}${state ? " outside__card--state" : ""}`}>{children}</div>
  </OutsideLayout>{feedback.dialog}</>;
}

export function AuthMark({ children }: { children: ReactNode }) {
  return <span className="state-icon" aria-hidden="true">{children}</span>;
}

export function nameWith(name: string, particle: string): string {
  return /[\x21-\x7e]$/u.test(name) ? `${name} ${particle}` : `${name}${particle}`;
}

export function AuthErrorState({ title, message, children }: { title: string; message: string; children?: ReactNode }) {
  return (
    <AuthLayout state>
      <AuthMark><WarningCircle size={26} /></AuthMark>
      <Heading level={1}>{title}</Heading>
      <p className="auth-text" role="alert">{message}</p>
      {children && <div className="stack">{children}</div>}
    </AuthLayout>
  );
}
