
import { SETTINGS_SCREEN_IDS, type SettingsScreenId } from '@service-arito/brand/contracts';
export { SETTINGS_SCREEN_IDS, type SettingsScreenId, type IntentNavigationStatus, type IntentNavigationResult, type IntentNavigationSelection } from '@service-arito/brand/contracts';

export type SettingsScreenScope = "account" | "circle" | "work";

export type SettingsScreen = {
  id: SettingsScreenId;
  scope: SettingsScreenScope;
  label: string;
  summary: string;
  criterion: string;
  requiredPermissions: readonly string[];
  developerOnly?: boolean;
  hidden?: boolean;
};

export const SETTINGS_SCREENS: readonly SettingsScreen[] = [
  {
    id: "account.profile",
    scope: "account",
    label: "プロフィール",
    summary: "表示名・プロフィール画像・画面のテーマ・メールアドレスの変更と、アカウント削除の申請",
    criterion: "Your own profile: display name, profile picture, color theme (light/dark, テーマ, ダークモード), changing your email address, and requesting deletion of your own account.",
    requiredPermissions: [],
  },
  {
    id: "account.security",
    scope: "account",
    label: "ログインとセキュリティ",
    summary: "パスキー、Google・Discord・GitHubでのログイン連携、ログイン中の端末の確認と終了",
    criterion: "Your own sign-in methods: passkeys (パスキー), linking or unlinking Google/Discord/GitHub login, and viewing or signing out logged-in devices and sessions (ログアウト).",
    requiredPermissions: [],
  },
  {
    id: "account.integrations",
    scope: "account",
    label: "許可済みの外部連携",
    summary: "自分が許可したAIツール・MCP・外部アプリのアクセスの確認と解除",
    criterion: "Apps and AI tools (MCP, AIエージェント) that you personally authorized to access your account: review them and revoke or stop their access (連携解除, アクセスを止める).",
    requiredPermissions: [],
  },
  {
    id: "circles.list",
    scope: "account",
    label: "サークル一覧",
    summary: "参加中のサークルの一覧と、新しいサークルの作成",
    criterion: "The list of circles (サークル, groups, teams) you belong to, switching between them, creating a new circle, and restoring a circle whose deletion was requested within the 30-day grace period (削除の取り消し, 元に戻す).",
    requiredPermissions: [],
  },
  {
    id: "circle.members",
    scope: "circle",
    label: "メンバー",
    summary: "現在のサークルのメンバーの確認と、役割・権限グループの割り当て",
    criterion: "Members of the current circle (メンバー): see who is in it, change a member's role, assign permission groups to a member, or remove a member.",
    requiredPermissions: ["member.view"],
  },
  {
    id: "circle.invitations",
    scope: "circle",
    label: "メンバーの招待",
    summary: "現在のサークルへの招待の作成・一括送信・無効化",
    criterion: "Inviting new people (招待, 共同制作者, collaborators) to join the current circle, and managing or cancelling pending invitations.",
    requiredPermissions: ["member.invite"],
  },
  {
    id: "circle.permissions",
    scope: "circle",
    label: "権限グループ",
    summary: "現在のサークルの権限グループの作成と、できる操作の設定",
    criterion: "Permission groups of the current circle (権限, 権限設定, roles): create groups and decide which actions each group is allowed to do.",
    requiredPermissions: ["permission.manage"],
  },
  {
    id: "circle.works",
    scope: "circle",
    label: "作品一覧",
    summary: "現在のサークルの作品の一覧と、新しい作品の作成",
    criterion: "The list of works (作品, projects, titles) in the current circle, and creating a new work.",
    requiredPermissions: ["work.view"],
  },
  {
    id: "circle.integrations",
    scope: "circle",
    label: "サークルの外部連携",
    summary: "現在のサークルのAPI連携の作成・認証情報の再発行・無効化",
    criterion: "Server-to-server API integrations owned by the current circle (外部連携, APIキー): create them, rotate their secrets, or disable them.",
    requiredPermissions: ["integration.manage"],
    developerOnly: true,
  },
  {
    id: "circle.settings",
    scope: "circle",
    label: "サークル設定",
    summary: "現在のサークルの名前・アイコン・参加できるメールドメイン、退出と削除",
    criterion: "Settings of the current circle itself: circle name, circle icon, allowed email domains for joining, leaving the circle, or deleting the circle.",
    requiredPermissions: [],
  },
  {
    id: "work.settings",
    scope: "work",
    label: "作品の設定",
    summary: "現在の作品の名前・画像・対応言語の変更と、作品の削除",
    criterion: "Settings of the currently selected work (作品): its name, image, supported languages (言語), or deleting that work.",
    requiredPermissions: ["work.view"],
  },
];

export type SettingsScreenTarget = { circleId?: string; workId?: string };

export function isSettingsScreenId(value: string): value is SettingsScreenId {
  return (SETTINGS_SCREEN_IDS as readonly string[]).includes(value);
}

export function settingsScreen(id: SettingsScreenId): SettingsScreen {
  const screen = SETTINGS_SCREENS.find((item) => item.id === id);
  if (!screen) throw new Error(`Unknown settings screen: ${id}`);
  return screen;
}

export function settingsScreenAvailable(
  screen: SettingsScreen,
  target: SettingsScreenTarget,
  permissions: ReadonlySet<string> | null,
  developerMode = false,
): boolean {
  if (screen.hidden) return false;
  if (screen.developerOnly && !developerMode) return false;
  if (screen.scope === "account") return true;
  if (!target.circleId || !permissions) return false;
  if (screen.scope === "work" && !target.workId) return false;
  return screen.requiredPermissions.every((permission) => permissions.has(permission));
}

const idPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function settingsScreenPath(id: SettingsScreenId, target: SettingsScreenTarget): string {
  const screen = settingsScreen(id);
  if (screen.scope === "account") {
    switch (id) {
      case "account.profile": return "/app/account/profile";
      case "account.security": return "/app/account/security";
      case "account.integrations": return "/app/account/integrations";
      case "circles.list": return "/app/circles";
      default: throw new Error(`Unmapped settings screen: ${id}`);
    }
  }
  if (!target.circleId || !idPattern.test(target.circleId)) throw new Error("サークルを選んでください。");
  const circle = `/app/circles/${target.circleId}`;
  switch (id) {
    case "circle.members":
    case "circle.invitations": return `${circle}/members`;
    case "circle.permissions": return `${circle}/permissions`;
    case "circle.works": return `${circle}/works`;
    case "circle.integrations": return `${circle}/integrations`;
    case "circle.settings": return `${circle}/settings`;
    case "work.settings":
      if (!target.workId || !idPattern.test(target.workId)) throw new Error("作品を選んでください。");
      return `${circle}/works/${target.workId}`;
    default: throw new Error(`Unmapped settings screen: ${id}`);
  }
}

export const INTENT_TEXT_MAX_LENGTH = 200;
