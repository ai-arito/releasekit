import {
  integrationScopesForPermissions,
  type CircleIntegrationMode,
} from "./integration-access";
import type { Permission } from "./permissions";

export type IntegrationSetupMarkdownInput = {
  appOrigin: string;
  circleId: string;
  mode: CircleIntegrationMode;
  memberOnly: boolean;
  clientId: string;
  redirectUris: readonly string[];
  permissions: readonly Permission[];
  workIds: readonly string[];
};

export function integrationSetupMarkdown(input: IntegrationSetupMarkdownInput): string {
  const configuration = {
    service: "account.arito",
    mode: input.mode,
    clientId: input.clientId,
    circleId: input.circleId,
    memberOnly: input.memberOnly,
    permissions: input.permissions,
    scopes: [...integrationScopesForPermissions(input.permissions)],
    workScope: input.workIds.length === 0 ? "all" : input.workIds,
    redirectUris: input.redirectUris,
    endpoints: {
      authorization: input.mode === "user_authorized" ? `${input.appOrigin}/integration/authorize` : null,
      token: `${input.appOrigin}/integration/v1/token`,
      call: `${input.appOrigin}/integration/v1/tools/call`,
      tools: `${input.appOrigin}/integration/v1/tools/list`,
    },
    documentation: {
      setup: `${input.appOrigin}/docs/integrations/setup.md`,
      openapi: `${input.appOrigin}/docs/integrations/openapi.json`,
    },
  };
  const authorizationSteps = input.mode === "user_authorized"
    ? [
      "1. 登録済みリダイレクトURLを使い、Authorization Code + PKCE (S256) を実装してください。",
      "2. Client secretはサーバー側の環境変数 `ACCOUNT_ARITO_CLIENT_SECRET` から読み込んでください。",
      "3. ユーザーを認可URLへ移動し、返されたcodeをトークンURLで交換してください。",
      "4. access_tokenとrefresh_tokenはサーバーへ安全に保存してください。更新は同じClient ID・Client secretと `grant_type=refresh_token`・保存したrefresh_tokenで行い、新しいtokenの組を原子的に置き換えてください。更新リクエストは直列化し、応答不明時や使用済みtokenでは再認証してください。refresh_expires_inは初回交換から最大30日の残り秒数です。",
    ]
    : [
      "1. Client secretを環境変数 `ACCOUNT_ARITO_CLIENT_SECRET` から読み込んでください。",
      "2. トークンURLへ `grant_type=client_credentials`、Client ID、Client secretを送信してください。",
    ];

  return [
    "# account.arito 外部連携セットアップ",
    "",
    "このファイルをAIコーディングエージェントへ渡し、次の構成どおりに外部連携をセットアップしてください。",
    "",
    "## セキュリティ上の指示",
    "",
    "- このファイルにClient secret、アクセストークン、更新用トークンは含まれていません。",
    "- Client secretはソースコード、コミット、ログ、AIとの会話へ記録しないでください。",
    "- Client secretはサーバーやCIだけで使い、配布するゲームやアプリの本体に入れないでください。ゲームがバナーや更新履歴を表示するだけなら、公開JSONのURLを読むだけで認証は不要です。",
    "- AIは環境変数の参照だけを実装し、秘密値の入力はユーザーへ依頼してください。",
    "- 許可されたサークル、権限、作品の範囲を変更しないでください。",
    "",
    "## 連携構成",
    "",
    "```json",
    JSON.stringify(configuration, null, 2),
    "```",
    "",
    "## セットアップ手順",
    "",
    ...authorizationSteps,
    `${authorizationSteps.length + 1}. ライブツール一覧からcatalogVersionと入力スキーマを取得し、アクセストークンをBearer認証で操作URLへ送って\`list_circle_works\`で接続を確認してください。catalogVersionが変わった場合は保存済みの全ツール定義を置き換えてください。`,
    `${authorizationSteps.length + 2}. 詳細なリクエスト形式とエラー応答は公開ドキュメントとOpenAPIを参照してください。`,
    "",
    "## 完了条件",
    "",
    "- 秘密値がリポジトリや出力へ保存されていない",
    "- 指定されたサークル以外を操作しない",
    "- 許可された権限と作品だけを使用する",
    "- 接続確認の結果をユーザーへ報告する",
    "",
  ].join("\n");
}
