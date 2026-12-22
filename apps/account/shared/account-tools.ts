export const ACCOUNT_TOOL_NAMES = [
  "get_account",
  "update_account",
  "set_account_avatar",
  "get_account_security",
  "get_account_profile_action_url",
  "get_account_security_action_url",
  "rename_passkey",
  "revoke_session",
  "revoke_all_sessions",
  "revoke_all_access",
  "get_account_deletion_impact",
  "list_account_integrations",
  "revoke_account_integration",
  "list_circles",
  "create_circle",
  "get_circle",
  "list_circle_members",
  "list_circle_permission_groups",
  "list_circle_invitations",
  "list_circle_works",
  "get_work",
  "update_circle",
  "set_circle_icon",
  "leave_circle",
  "update_circle_member",
  "remove_circle_member",
  "create_circle_permission_group",
  "update_circle_permission_group",
  "delete_circle_permission_group",
  "create_circle_invitation",
  "create_circle_invitations",
  "revoke_circle_invitation",
  "create_work",
  "update_work",
  "set_work_languages",
  "set_work_icon",
  "delete_work",
  "delete_circle",
  "get_circle_api_mcp_usage",
  "list_circle_integrations",
  "create_circle_integration",
  "update_circle_integration",
  "set_circle_integration_status",
  "delete_circle_integration",
  "rotate_circle_integration_secret",
  "get_circle_integration_guide",
] as const;

export type AccountToolName = (typeof ACCOUNT_TOOL_NAMES)[number];
export type ToolUsageScope = "account" | "circle";

export const WEBMCP_TOOL_NAMES = [
  "get_account",
  "list_circles",
  "get_circle",
  "list_circle_members",
  "list_circle_permission_groups",
  "list_circle_invitations",
  "list_circle_works",
] as const satisfies readonly AccountToolName[];

type ToolDescriptor = {
  title: string;
  description: string;
  readOnly: boolean;
  destructive?: boolean;
};

export const ACCOUNT_TOOL_CATALOG: Record<AccountToolName, ToolDescriptor> = {
  get_account: {
    title: "アカウントを確認",
    description: "ログイン中の本人の表示名、メールアドレス、テーマ、ログイン時に開く画面を取得します。",
    readOnly: true,
  },
  update_account: {
    title: "アカウントを更新",
    description: "本人の表示名、テーマ、ログイン時に開く画面を更新します。",
    readOnly: false,
  },
  set_account_avatar: {
    title: "プロフィール画像を設定",
    description: "本人のプロフィール画像を設定します。",
    readOnly: false,
  },
  get_account_security: {
    title: "ログインとセキュリティを確認",
    description: "本人の外部アカウント、パスキー、現在有効なログイン状態を取得します。",
    readOnly: true,
  },
  get_account_profile_action_url: {
    title: "本人確認が必要なアカウント操作を開く",
    description: "メールアドレス変更またはアカウント削除を本人がReleaseKitで完了するためのURLを取得します。",
    readOnly: true,
  },
  get_account_security_action_url: {
    title: "端末認証が必要なセキュリティ操作を開く",
    description: "パスキーや外部ログイン連携の変更を本人がReleaseKitで完了するためのURLを取得します。",
    readOnly: true,
  },
  rename_passkey: {
    title: "パスキー名を変更",
    description: "本人の登録済みパスキーの表示名を変更します。",
    readOnly: false,
  },
  revoke_session: {
    title: "ログイン状態を終了",
    description: "本人の指定したaccountセッションと、そのセッションに由来する全サービスのログイン状態を終了します。同じセッションの再実行は成功し、他の端末は終了しません。",
    readOnly: false,
    destructive: true,
  },
  revoke_all_sessions: {
    title: "すべてのログイン状態を終了",
    description: "本人のすべてのブラウザログイン状態を終了します。",
    readOnly: false,
    destructive: true,
  },
  revoke_all_access: {
    title: "すべてのログインと本人の外部認可を取り消す",
    description: "本人のブラウザログインとOAuth・ユーザー許可型の外部認可を取り消します。サーバー間連携は維持します。",
    readOnly: false,
    destructive: true,
  },
  get_account_deletion_impact: {
    title: "アカウント削除の影響を確認",
    description: "本人の削除によって管理者不在になるサークル（blockers）を確認します。",
    readOnly: true,
  },
  list_account_integrations: {
    title: "許可済みの外部連携を確認",
    description: "本人が許可したRemote MCPとサークル外部連携を一覧します。Remote MCPの許可は100件ずつ返すので、nextCursorがあればcursorに指定して続きを取得します。",
    readOnly: true,
  },
  revoke_account_integration: {
    title: "許可済みの外部連携を解除",
    description: "本人が許可したRemote MCPまたはサークル外部連携のアクセスを解除します。",
    readOnly: false,
    destructive: true,
  },
  list_circles: {
    title: "サークル一覧を確認",
    description: "本人が所属し、この連携に許可したサークルと役割を一覧で取得します。",
    readOnly: true,
  },
  create_circle: {
    title: "サークルを作成",
    description: "本人をオーナーとする新しいサークルを作成します。",
    readOnly: false,
  },
  get_circle: {
    title: "サークルを確認",
    description: "指定したサークルの基本情報と許可された操作を取得します。currentMembershipには本人の現在の役割・権限・権限グループを返し、サーバー間連携や非メンバーではnullです。",
    readOnly: true,
  },
  list_circle_members: {
    title: "メンバー一覧を確認",
    description: "指定したサークルのメンバー、役割、権限グループを取得します。",
    readOnly: true,
  },
  list_circle_permission_groups: {
    title: "権限グループを確認",
    description: "指定したサークルの権限グループと許可された操作を取得します。",
    readOnly: true,
  },
  list_circle_invitations: {
    title: "招待一覧を確認",
    description: "指定したサークルの招待、利用状況、有効期限を取得します。",
    readOnly: true,
  },
  list_circle_works: {
    title: "作品一覧を確認",
    description: "指定したサークル内の有効な作品を取得します。",
    readOnly: true,
  },
  get_work: {
    title: "作品を確認",
    description: "指定した作品の基本情報を取得します。",
    readOnly: true,
  },
  update_circle: {
    title: "サークルを更新",
    description: "指定したサークルの名前、参加可能なメールドメインを更新します。指定しない項目は変更しません。",
    readOnly: false,
  },
  set_circle_icon: {
    title: "サークルアイコンを設定",
    description: "指定したサークルのアイコン画像を設定します。",
    readOnly: false,
  },
  leave_circle: {
    title: "サークルから退出",
    description: "本人を指定したサークルから退出させます。最後の管理者は退出できません。",
    readOnly: false,
    destructive: true,
  },
  update_circle_member: {
    title: "サークルメンバーを更新",
    description: "メンバーの役割または権限グループ割り当てを更新します。",
    readOnly: false,
  },
  remove_circle_member: {
    title: "サークルメンバーを削除",
    description: "本人以外のメンバーをサークルから削除します。最後の管理者は削除できません。",
    readOnly: false,
    destructive: true,
  },
  create_circle_permission_group: {
    title: "権限グループを作成",
    description: "指定したサークルに権限グループを作成します。",
    readOnly: false,
  },
  update_circle_permission_group: {
    title: "権限グループを更新",
    description: "指定した権限グループの名前、説明、権限、標準設定を更新します。",
    readOnly: false,
  },
  delete_circle_permission_group: {
    title: "権限グループを削除",
    description: "システムまたは標準ではない権限グループを削除します。",
    readOnly: false,
    destructive: true,
  },
  create_circle_invitation: {
    title: "サークル招待を作成",
    description: "指定したサークルへの招待を作成します。メール送信が必要な場合はtargetEmailを指定します。すでにメンバーの人や招待中の人には作れません。",
    readOnly: false,
  },
  create_circle_invitations: {
    title: "サークル招待を一括作成",
    description: "指定した複数のメールアドレスへ、同じ参加条件のサークル招待を一括作成して送信します。すでにメンバーの人と招待中の人には作らず、skipped に理由（already_member / already_invited）と一緒に返します。",
    readOnly: false,
  },
  revoke_circle_invitation: {
    title: "サークル招待を無効化",
    description: "指定したサークルの招待を無効化します。元には戻せません。",
    readOnly: false,
    destructive: true,
  },
  create_work: {
    title: "作品を作成",
    description: "指定したサークルに作品を作成します。",
    readOnly: false,
  },
  update_work: {
    title: "作品を更新",
    description: "指定した作品の名前を更新します。",
    readOnly: false,
  },
  set_work_languages: {
    title: "作品の言語を設定",
    description: "指定した作品で使用する言語、基準言語、表示順を設定します。",
    readOnly: false,
  },
  set_work_icon: {
    title: "作品アイコンを設定",
    description: "指定した作品のアイコン画像を設定します。",
    readOnly: false,
  },
  delete_work: {
    title: "作品を削除",
    description: "指定した作品を削除します。実行前に利用者本人の確認が必要です。",
    readOnly: false,
    destructive: true,
  },
  delete_circle: {
    title: "サークルを削除",
    description: "指定したサークルを削除申請状態にします。30日後にデータが物理削除され、実行前に利用者本人の確認が必要です。",
    readOnly: false,
    destructive: true,
  },
  get_circle_api_mcp_usage: {
    title: "API・MCP利用状況を確認",
    description: "指定したサークルの今月のAPI・MCP利用件数を利用者別に取得します。",
    readOnly: true,
  },
  list_circle_integrations: {
    title: "サークル外部連携を確認",
    description: "指定したサークルの外部連携クライアント、許可、対象作品を一覧します。",
    readOnly: true,
  },
  create_circle_integration: {
    title: "サークル外部連携を作成",
    description: "指定したサークルに外部連携クライアントを作成し、一度だけ表示されるClient secretを返します。",
    readOnly: false,
  },
  update_circle_integration: {
    title: "サークル外部連携を更新",
    description: "外部連携クライアントの表示情報、許可、対象作品、OAuth設定を更新します。",
    readOnly: false,
  },
  set_circle_integration_status: {
    title: "サークル外部連携の状態を変更",
    description: "指定した外部連携クライアントを有効化または無効化します。無効化時は既存アクセストークンを失効させます。",
    readOnly: false,
  },
  delete_circle_integration: {
    title: "サークル外部連携を削除",
    description: "無効化済みの外部連携クライアントを削除します。",
    readOnly: false,
    destructive: true,
  },
  rotate_circle_integration_secret: {
    title: "サークル外部連携の秘密情報を再発行",
    description: "Client secretを再発行し、既存アクセストークンを失効させます。新しいsecretは一度だけ返します。",
    readOnly: false,
    destructive: true,
  },
  get_circle_integration_guide: {
    title: "サークル外部連携のセットアップ情報を取得",
    description: "指定した外部連携クライアントのエンドポイント、OAuth設定、許可範囲、セットアップMarkdownを取得します。",
    readOnly: true,
  },
};

