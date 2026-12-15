import { buttonClass, SignedOutScreen } from '@service-arito/ui';
import { supportHref } from '@service-arito/brand/contracts';
import { WarningCircle } from '@phosphor-icons/react';
import { Link, useSearchParams } from 'react-router-dom';
import { safeReturnUrl } from '@service-arito/brand';
import { StatusLayout } from '../components/status-layout';
import { LOGGED_OUT_KEY, SSO_ATTEMPT_KEY, SSO_FAILED_KEY } from '../context/session-context';
import { loginHref } from '../lib/auth';
export function LoggedOutPage() {
  const [params] = useSearchParams();
  let next = '/app';
  try { const value = params.get('next'); if (value) { const url = new URL(safeReturnUrl(`https://logset.releasekit.example.com${value}`)); next = url.pathname + url.search; } } catch { return <StatusLayout icon={<WarningCircle size={26} />} title="ログアウトしました" message="ログアウト前の画面を確認できませんでした。"><Link className={buttonClass({ size: 'lg', block: true })} to="/app">更新履歴を開く</Link></StatusLayout>; }
  return <SignedOutScreen service="logset" termsHref="https://account.releasekit.example.com/terms/logset" privacyHref="https://account.releasekit.example.com/privacy/logset" supportHref={supportHref('logset')} onPrimary={() => { try { sessionStorage.removeItem(LOGGED_OUT_KEY); sessionStorage.removeItem(SSO_ATTEMPT_KEY); sessionStorage.removeItem(SSO_FAILED_KEY); } catch {} window.location.assign(loginHref(next)); }} />;
}
