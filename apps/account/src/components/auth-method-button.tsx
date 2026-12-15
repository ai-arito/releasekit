import { Tag } from '@service-arito/ui';
import { Button } from "@service-arito/ui";
import type { ReactNode } from "react";
import { ProviderIcon } from "./provider-icon";
import { providerNames, type OAuthProviderName } from "../lib/auth-methods";
import type { AuthProviders } from "../lib/auth-providers";

type AuthMethodButtonBase = {
  verb: string;
  featured: boolean;
  previous?: boolean;
};

const previousTag = <Tag tone="outline">前回使用</Tag>;

export function PasskeyAuthButton({
  verb,
  featured,
  previous = false,
  busy,
  onClick,
}: AuthMethodButtonBase & { busy: boolean; onClick: () => void }) {
  return (
    <Button className="login-btn login-btn--wrap" style={{ height: "auto", minHeight: "var(--ctl-h)" }} variant={featured ? "primary" : "secondary"} block busy={busy} onClick={onClick}>
      {!busy && <ProviderIcon provider="passkey" />}パスキー{verb}{previous && previousTag}
    </Button>
  );
}

export function ProviderAuthButton({
  provider,
  providers,
  params,
  verb,
  featured,
  previous = false,
}: AuthMethodButtonBase & {
  provider: OAuthProviderName;
  providers: AuthProviders | null;
  params: Record<string, string>;
}) {
  const query = new URLSearchParams(params).toString();
  const variant = featured ? "primary" : "secondary";
  const content: ReactNode = <>
    <ProviderIcon provider={provider} />
    {providerNames[provider]} {verb}
    {previous && previousTag}
    {providers?.[provider] === false && <Tag tone="neutral">準備中</Tag>}
  </>;
  if (providers?.[provider] !== true) {
    return <Button variant={variant} block type="button" className="provider" disabled>{content}</Button>;
  }
  return <Button variant={variant} block className="provider" href={`/api/v1/auth/oauth/${provider}/start${query ? `?${query}` : ""}`}>{content}</Button>;
}
