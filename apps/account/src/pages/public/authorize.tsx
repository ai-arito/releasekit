import { Heading } from '@astryxdesign/core/Heading';
import { Checkbox } from '@service-arito/ui';
import { ActionLink } from '../../components/ui';
import { Tag, Surface } from '@service-arito/ui';
import { ArrowSquareOut, SealCheck, SealWarning } from "@phosphor-icons/react";
import { reauthenticateSensitiveAction } from "../../lib/sensitive-action";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Avatar, Button, LoadingScreen, Notice } from "../../components/ui";

import { AuthErrorState, AuthLayout, nameWith } from "../../components/auth-layout";
import { api, ApiClientError, errorMessage, jsonBody } from "../../lib/api";
import {
  ACCOUNT_MCP_SCOPE_CONSENT_LABELS,
  ACCOUNT_MCP_MAX_CIRCLES,
  needsCircleSelection,
  readScopeForWrite,
  requiresReauthentication,
  type AccountMcpScope,
} from "../../../shared/mcp-scopes";

type AuthorizationRequest = {
  client: {
    id: string;
    name: string;
    registration: "metadata_document" | "dynamic_registration";
  };
  redirect: { uri: string; host: string; local: boolean };
  requestedScopes: AccountMcpScope[];
  circles: Array<{ id: string; name: string; iconUrl: string | null; role: "owner" | "admin" | "member" }>;
};

export function AuthorizePage() {
  const [request, setRequest] = useState<AuthorizationRequest | null>(null);
  const [scopes, setScopes] = useState<AuthorizationRequest["requestedScopes"]>([]);
  const [circleIds, setCircleIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const location = useLocation();
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    void api<AuthorizationRequest>(`/integrations/authorization-request${location.search}`)
      .then((value) => {
        if (!active) return;
        setRequest(value);
        setScopes(value.requestedScopes);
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

  function toggleScope(scope: AuthorizationRequest["requestedScopes"][number]) {
    setScopes((current) => {
      if (current.includes(scope)) {
        return current.filter((item) => item !== scope && readScopeForWrite(item) !== scope);
      }
      const next = [...current, scope];
      const requiredRead = readScopeForWrite(scope);
      if (requiredRead && !next.includes(requiredRead)) next.push(requiredRead);
      return next;
    });
  }

  async function finish(approved: boolean) {
    setBusy(true); setError(null);
    try {
      const authorization = approved && requiresReauthentication(scopes)
        ? await reauthenticateSensitiveAction("mcp_authorize") : undefined;
      const result = await api<{ redirectTo: string }>("/integrations/authorization-request", {
        method: "POST",
        ...jsonBody({
          authorization,
          authorizationQuery: location.search,
          approved,
          scopes: approved ? scopes : [],
          circleIds: approved && needsCircleSelection(scopes) ? circleIds : [],
        }),
      });
      window.location.assign(result.redirectTo);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  if (error && !request) return <AuthErrorState title="続けられませんでした" message={error}><ActionLink variant={"secondary"} size={"lg"} block={true} to="/">トップへ戻る</ActionLink></AuthErrorState>;
  if (!request) return <LoadingScreen label="連携内容を確認しています" />;

  const needsCircles = needsCircleSelection(scopes);
  const unverified = request.client.registration === "dynamic_registration";
  const clientHost = unverified ? null : new URL(request.client.id).host;
  const redirectLabel = request.redirect.local ? `このパソコン（${request.redirect.host}）` : request.redirect.host;
  return (
    <AuthLayout>
      <div className="auth-head">
        <Avatar name={request.client.name} size="lg" square />
        <Heading level={1}>{nameWith(request.client.name, "に許可しますか？")}</Heading>
        <div className="tags" title={request.client.id}>
          {unverified
            ? <Tag className="authorize-unverified-tag" tone="warning"><SealWarning size={14} aria-hidden="true" />未確認のアプリ</Tag>
            : <><Tag tone="success"><SealCheck size={14} aria-hidden="true" />確認済みのアプリ</Tag><Tag tone="outline">{clientHost}</Tag></>}
        </div>
      </div>
      {error && <Notice announce tone="danger">{error}</Notice>}
      {unverified
        ? <Notice tone="warning">名前は連携元の自己申告です。戻り先に心当たりがなければ許可しないでください。</Notice>
        : !request.redirect.local && request.redirect.host !== clientHost
          && <Notice tone="warning">戻り先が連携元（{clientHost}）と異なります。心当たりがなければ許可しないでください。</Notice>}
      <fieldset className="panel auth-checks">
        <legend className="vh">許可する内容</legend>
        {request.requestedScopes.map((scope) => (
          <Checkbox className="check" key={scope}  checked={scopes.includes(scope)} onChange={() => toggleScope(scope)}>

            <span className="check__text">{ACCOUNT_MCP_SCOPE_CONSENT_LABELS[scope]}</span>
          </Checkbox>
        ))}
      </fieldset>
      {needsCircles && <fieldset className="field">
        <legend className="field__label">対象サークル{request.circles.length > ACCOUNT_MCP_MAX_CIRCLES && <span className="field__opt">最大{ACCOUNT_MCP_MAX_CIRCLES}件</span>}</legend>
        <Surface padding={0} className="panel auth-checks">
          {request.circles.map((circle) => (
            <Checkbox className="check auth-check--avatar" key={circle.id}
                checked={circleIds.includes(circle.id)}
                disabled={!circleIds.includes(circle.id) && circleIds.length >= ACCOUNT_MCP_MAX_CIRCLES}
                onChange={() => setCircleIds((current) => current.includes(circle.id)
                  ? current.filter((id) => id !== circle.id)
                  : [...current, circle.id])}>

              <Avatar name={circle.name} src={circle.iconUrl} size="sm" square />
              <span className="check__text">{circle.name}</span>
            </Checkbox>
          ))}
        </Surface>
      </fieldset>}
      <p className="status auth-return"><ArrowSquareOut size={16} aria-hidden="true" />許可したあと {redirectLabel} に戻ります</p>
      <div className="grid-2 auth-actions">
        <Button variant="secondary" size="lg" busy={busy} onClick={() => void finish(false)}>許可しない</Button>
        <Button size="lg" busy={busy} disabled={scopes.length === 0 || (needsCircles && circleIds.length === 0)} onClick={() => void finish(true)}>許可</Button>
      </div>
    </AuthLayout>
  );
}
