const AUTH_ATTEMPT_KEY = 'banner:sso-attempt';
const AUTH_CHANNEL = 'banner:auth';
export const AUTH_COMPLETE_PATH = '/auth/complete';
export const reauthHref = `/api/v1/auth/start?${new URLSearchParams({ next: AUTH_COMPLETE_PATH })}`;

export function claimAutomaticSignIn(): boolean {
  try {
    if (window.sessionStorage.getItem(AUTH_ATTEMPT_KEY)) return false;
    window.sessionStorage.setItem(AUTH_ATTEMPT_KEY, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

export function clearSignInAttempt(): void {
  try {
    window.sessionStorage.removeItem(AUTH_ATTEMPT_KEY);
  } catch {
  }
}

export function notifySignedIn(): void {
  const channel = new BroadcastChannel(AUTH_CHANNEL);
  channel.postMessage('signed-in');
  channel.close();
}

export function onSignedIn(listener: () => void): () => void {
  const channel = new BroadcastChannel(AUTH_CHANNEL);
  channel.onmessage = event => { if (event.data === 'signed-in') listener(); };
  return () => channel.close();
}

export function suppressAutomaticSignIn(): void {
  try {
    window.sessionStorage.setItem(AUTH_ATTEMPT_KEY, 'signed-out');
  } catch {
  }
}

export const AUTH_ERROR_PARAM = 'authError';

const authErrorMessages: Record<string, string> = {
  SSO_FLOW_EXPIRED: 'ログインの有効時間が切れました。もう一度ログインしてください。',
  INVALID_SSO_STATE: 'ログインを完了できませんでした。もう一度ログインしてください。',
  INVALID_RETURN_TO: 'ログイン後の移動先を確認できませんでした。もう一度ログインしてください。',
  RATE_LIMITED: 'ログインが集中しています。しばらくしてからもう一度お試しください。',
  NETWORK_REQUIRED: '接続元を確認できませんでした。しばらくしてからもう一度お試しください。',
};

export function authErrorMessage(code: string): string {
  return authErrorMessages[code] ?? 'ログインを完了できませんでした。しばらくしてからもう一度お試しください。';
}
