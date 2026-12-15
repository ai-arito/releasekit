import { Check, HourglassMedium, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { buttonClass } from '@service-arito/ui';
import { AccountSignInButton, StatusLayout } from '../components/status-layout';
import { SSO_FAILED_KEY } from '../context/session-context';
import { announceSignedIn, loginHref } from '../lib/auth';

export function AuthCompletePage() {
  const [closed, setClosed] = useState(true);
  useEffect(() => { announceSignedIn(); window.close(); const timer = setTimeout(() => setClosed(false), 300); return () => clearTimeout(timer); }, []);
  if (closed) return null;
  return <StatusLayout icon={<Check size={26} />} title="ログインしました">
    <Link className={buttonClass({ size: 'lg', block: true })} to="/app">更新履歴を開く</Link>
  </StatusLayout>;
}

const errorMessages: Record<string, string> = {
  SSO_FLOW_EXPIRED: 'ログインの有効時間が切れました。',
  INVALID_SSO_STATE: 'ログインの確認情報が一致しませんでした。このブラウザーでログインをやり直してください。',
  INVALID_RETURN_TO: 'ログイン後の移動先が正しくありません。更新履歴の画面からログインをやり直してください。',
  RATE_LIMITED: 'ログインの試行が集中しています。',
  NETWORK_REQUIRED: '接続元を確認できませんでした。',
  ACCOUNT_UNAVAILABLE: 'アカウントへ接続できませんでした。',
  INVALID_ACCOUNT_RESPONSE: 'アカウントからの応答を確認できませんでした。',
  INTERNAL_ERROR: 'ログイン処理中に問題が発生しました。',
};

function retryAfterSeconds(value: string | null): number {
  const seconds = Number(value);
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 3600 ? seconds : 0;
}

export function AuthErrorPage() {
  const [params] = useSearchParams();
  const requested = params.get('next');
  const next = requested?.startsWith('/') && !requested.startsWith('//') ? requested : '/app';
  const code = params.get('code') ?? '';
  const message = errorMessages[code] ?? 'ログインを完了できませんでした。';
  const [waitSeconds] = useState(() => retryAfterSeconds(params.get('retryAfter')));
  const [remaining, setRemaining] = useState(waitSeconds);
  const signInRef = useRef<HTMLAnchorElement>(null);
  const waiting = remaining > 0;
  const waited = waitSeconds > 0 && !waiting;
  useEffect(() => {
    try { sessionStorage.setItem(SSO_FAILED_KEY, '1'); } catch {}
  }, []);
  useEffect(() => {
    if (remaining <= 0) return;
    const timer = setTimeout(() => setRemaining((value) => value - 1), 1000);
    return () => clearTimeout(timer);
  }, [remaining]);
  useEffect(() => { if (waited) signInRef.current?.focus(); }, [waited]);
  return <StatusLayout icon={waiting ? <HourglassMedium size={26} /> : <WarningCircle size={26} />} title="ログインできませんでした" message={<span role="alert">{message}</span>}>
    <p className="vh" role="status">{waiting ? `${waitSeconds}秒後にもう一度ログインできます。` : waited ? 'もう一度ログインできるようになりました。' : ''}</p>
    {waiting
      ? <button type="button" className={`${buttonClass({ variant: 'secondary', size: 'lg', block: true })} num`} aria-disabled="true">{remaining}秒後に再試行</button>
      : <AccountSignInButton ref={signInRef} href={loginHref(next)} />}
  </StatusLayout>;
}
