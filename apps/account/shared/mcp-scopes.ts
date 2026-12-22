export const ACCOUNT_MCP_SCOPES = [
  "account.read",
  "account.write",
  "security.read",
  "security.write",
  "bot_mail.read",
  "bot_mail.write",
  "circles.read",
  "circles.write",
  "integrations.read",
  "integrations.write",
  "links.read",
  "links.write",
  "banners.read",
  "banners.write",
  "changelogs.read",
  "changelogs.write",
  "clip.read",
  "clip.raw.read",
  "clip.write",
] as const;

export type AccountMcpScope = (typeof ACCOUNT_MCP_SCOPES)[number];

export function isAccountMcpScope(value: string): value is AccountMcpScope {
  return (ACCOUNT_MCP_SCOPES as readonly string[]).includes(value);
}

export const ACCOUNT_MCP_SCOPE_CONSENT_LABELS: Record<AccountMcpScope, string> = {
  "account.read": "アカウントの基本情報を確認",
  "account.write": "アカウントの基本設定を変更",
  "security.read": "ログイン方法とセッションを確認",
  "security.write": "ログイン方法とセッションを変更",
  "bot_mail.read": "Botメールの送受信履歴を確認",
  "bot_mail.write": "Botメールを送信・削除",
  "circles.read": "選択したサークルの情報を確認",
  "circles.write": "選択したサークルで許可済みの操作を実行",
  "integrations.read": "選択したサークルの外部連携を確認",
  "integrations.write": "選択したサークルの外部連携を変更",
  "links.read": "選択したサークルの固定リンクを確認",
  "links.write": "選択したサークルの固定リンクを変更",
  "banners.read": "選択したサークルの作品とバナーを確認",
  "banners.write": "選択したサークルでバナーを作成・更新・削除",
  "changelogs.read": "選択したサークルの更新履歴を確認",
  "changelogs.write": "選択したサークルの更新履歴を変更",
  "clip.read": "選択したサークルのエラー一覧・詳細・プラグイン導入設定を確認",
  "clip.raw.read": "選択したサークルのエラー詳細を確認",
  "clip.write": "選択したサークルのエラー状態・メモ・受付設定・トークンを管理",
};

export const ACCOUNT_MCP_SCOPE_LABELS: Record<AccountMcpScope, string> = {
  "account.read": "アカウント情報の閲覧",
  "account.write": "アカウント設定の変更",
  "security.read": "ログイン方法・セッションの閲覧",
  "security.write": "ログイン方法・セッションの変更",
  "bot_mail.read": "Botメールの送受信履歴の閲覧",
  "bot_mail.write": "Botメールの送信・削除",
  "circles.read": "サークル情報の閲覧",
  "circles.write": "サークル内の操作",
  "integrations.read": "外部連携の閲覧",
  "integrations.write": "外部連携の変更",
  "links.read": "固定リンクの閲覧",
  "links.write": "固定リンクの変更",
  "banners.read": "バナーの閲覧",
  "banners.write": "バナーの作成・更新・削除",
  "changelogs.read": "更新履歴の閲覧",
  "changelogs.write": "更新履歴の変更",
  "clip.read": "エラー・プラグイン設定の閲覧",
  "clip.raw.read": "エラー詳細の閲覧",
  "clip.write": "エラー・プラグイン設定の管理",
};

export const ACCOUNT_MCP_READ_SCOPE_FOR_WRITE = {
  "account.write": "account.read",
  "security.write": "security.read",
  "bot_mail.write": "bot_mail.read",
  "circles.write": "circles.read",
  "integrations.write": "integrations.read",
  "links.write": "links.read",
  "banners.write": "banners.read",
  "changelogs.write": "changelogs.read",
  "clip.write": "clip.read",
} as const satisfies Partial<Record<AccountMcpScope, AccountMcpScope>>;

export function readScopeForWrite(scope: AccountMcpScope): AccountMcpScope | null {
  return (ACCOUNT_MCP_READ_SCOPE_FOR_WRITE as Partial<Record<AccountMcpScope, AccountMcpScope>>)[scope] ?? null;
}

export const ACCOUNT_MCP_CIRCLE_SCOPES: readonly AccountMcpScope[] = [
  "circles.read", "integrations.read", "links.read", "banners.read", "changelogs.read", "clip.read",
  "clip.raw.read",
];

export function needsCircleSelection(scopes: readonly AccountMcpScope[]): boolean {
  return scopes.some((scope) => ACCOUNT_MCP_CIRCLE_SCOPES.includes(scope));
}

export function requiresReauthentication(scopes: readonly AccountMcpScope[]): boolean {
  return scopes.some((scope) => scope.endsWith(".write") || scope.startsWith("security.") || scope.startsWith("bot_mail."));
}

export const ACCOUNT_MCP_MAX_CIRCLES = 100;
