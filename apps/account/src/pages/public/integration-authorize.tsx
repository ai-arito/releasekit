import { Text } from '@astryxdesign/core/Text';
import { Heading } from '@astryxdesign/core/Heading';
import { ActionLink } from '../../components/ui';
import { Check, Cube, UsersThree } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Avatar, Button, LoadingScreen, Notice } from "../../components/ui";

import { AuthErrorState, AuthLayout, nameWith } from "../../components/auth-layout";
import { api, ApiClientError, errorMessage, jsonBody } from "../../lib/api";
import { permissionLabel } from "../../lib/permissions";

type ManagedAuthorizationPreview = {
  client: { id: string; name: string };
  circle: { id: string; name: string };
  description: string;
  memberOnly: boolean;
  privacyPolicyUrl: string | null;
  termsOfServiceUrl: string | null;
  permissions: string[];
  works: Array<{ id: string; name: string }>;
  allWorks: boolean;
  configurationUpdatedAt: number;
  previouslyAuthorized: boolean;
};

function httpUrl(value: string | null): string | null {
  if (!value || !/^https?:\/\//iu.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

function submitAuthorizationDecision(
  authorizationQuery: string,
  approved: boolean,
  configurationUpdatedAt: number,
): Promise<{ redirectTo: string }> {
  return api<{ redirectTo: string }>("/integrations/managed-authorization-request", {
    method: "POST",
    ...jsonBody({ authorizationQuery, approved, configurationUpdatedAt }),
  });
}

export function IntegrationAuthorizePage() {
  const [request, setRequest] = useState<ManagedAuthorizationPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    void api<ManagedAuthorizationPreview>(`/integrations/managed-authorization-request${location.search}`)
      .then((value) => {
        if (!active) return;
        if (!value.previouslyAuthorized) {
          setRequest(value);
          return;
        }
        void submitAuthorizationDecision(location.search, true, value.configurationUpdatedAt)
          .then((result) => { if (active) window.location.assign(result.redirectTo); })
          .catch((caught: unknown) => {
            if (!active) return;
            setRequest(value);
            setError(errorMessage(caught));
          });
      })
      .catch((caught: unknown) => {
        if (!active) return;
        if (caught instanceof ApiClientError && caught.status === 401) {
          const next = `${location.pathname}${location.search}`;
          navigate(`/login?next=${encodeURIComponent(next)}`, { replace: true });
          return;
        }
        setError(errorMessage(caught));
      });
    return () => { active = false; };
  }, [location.pathname, location.search, navigate]);

  async function finish(approved: boolean) {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      const result = await submitAuthorizationDecision(
        location.search,
        approved,
        request.configurationUpdatedAt,
      );
      window.location.assign(result.redirectTo);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  if (error && !request) return <AuthErrorState title="続けられませんでした" message={error}><ActionLink variant={"secondary"} size={"lg"} block={true} to="/">トップへ戻る</ActionLink></AuthErrorState>;
  if (!request) return <LoadingScreen label="連携内容を確認しています" />;

  const privacyPolicyUrl = httpUrl(request.privacyPolicyUrl);
  const termsOfServiceUrl = httpUrl(request.termsOfServiceUrl);
  return (
    <AuthLayout>
      <div className="auth-head">
        <Avatar name={request.client.name} size="lg" square />
        <Heading level={1}>{nameWith(request.client.name, "に許可しますか？")}</Heading>
        <p className="who"><Avatar name={request.circle.name} size="sm" square /><Text as="span" type="body" className="who__name">{request.circle.name}</Text></p>
      </div>
      {error && <Notice announce tone="danger">{error}</Notice>}
      {request.description && <p className="auth-text">{request.description}</p>}
      <ul className="panel auth-grants" aria-label="許可される操作">
        {request.permissions.map((permission) => <li key={permission} className="status"><Check size={16} aria-hidden="true" />{permissionLabel(permission)}</li>)}
      </ul>
      <ul className="tags auth-tags" aria-label="対象作品">
        {request.allWorks
          ? <li className="tag"><Cube size={14} aria-hidden="true" />すべての作品</li>
          : request.works.map((work) => <li key={work.id} className="tag"><Cube size={14} aria-hidden="true" />{work.name}</li>)}
        {request.memberOnly && <li className="tag"><UsersThree size={14} aria-hidden="true" />メンバーとして利用</li>}
      </ul>
      {(privacyPolicyUrl || termsOfServiceUrl) && <nav className="outside__links auth-links" aria-label="連携先の規約">
        {privacyPolicyUrl && <a className="link" href={privacyPolicyUrl} target="_blank" rel="noopener noreferrer">プライバシーポリシー</a>}
        {termsOfServiceUrl && <a className="link" href={termsOfServiceUrl} target="_blank" rel="noopener noreferrer">利用規約</a>}
      </nav>}
      <div className="grid-2 auth-actions">
        <Button variant="secondary" size="lg" busy={busy} onClick={() => void finish(false)}>許可しない</Button>
        <Button size="lg" busy={busy} onClick={() => void finish(true)}>許可</Button>
      </div>
    </AuthLayout>
  );
}
