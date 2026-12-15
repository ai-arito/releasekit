export const DEFAULT_ARITO_MCP_URL = "https://account.releasekit.example.com/mcp";
export const CHATGPT_LAUNCH_BASE = "https://chatgpt.com/";
export const CLAUDE_LAUNCH_BASE = "https://claude.ai/new";
export const GEMINI_APP_URL = "https://gemini.google.com/app";
export const MAX_AI_LAUNCH_URL_LENGTH = 4500;

function sanitizePromptValue(value: string, fallback: string, maxLen: number): string {
  const cleaned = value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu, " ")
    .replaceAll("「", "(")
    .replaceAll("」", ")")
    .replace(/\s{2,}/gu, " ")
    .trim();
  return (cleaned || fallback).slice(0, maxLen);
}

export function buildAiSetupPrompt(input: {
  circleName: string;
  projectName: string;
  mcpEndpoint?: string;
}): string {
  const circleName = sanitizePromptValue(input.circleName, "対象サークル", 60);
  const projectName = sanitizePromptValue(input.projectName, "対象作品", 60);
  const mcpUrl = sanitizePromptValue(input.mcpEndpoint ?? DEFAULT_ARITO_MCP_URL, DEFAULT_ARITO_MCP_URL, 160);

  return [
    `サークル「${circleName}」の作品「${projectName}」へ ReleaseKit のエラー監視を導入してください。`,
    `1. ReleaseKit MCP（${mcpUrl}）に接続（未接続なら承認手順を案内）。`,
    "2. ローカル操作できる場合：",
    "- 制作ツール（Unity/Unreal/Godot/ツクール/ティラノ/Web 等）を特定。",
    "- ReleaseKit MCP（list_circles→clip_list_projects→clip_get_dsn_setup/clip_get_plugin_bundle）で DSN・設定を取得。",
    "- Unity/Unreal/Godot/Web/C++ は公式 OSS Sentry SDK（sentry-unity/sentry-unreal/sentry-godot/@sentry/browser/sentry-native）へ DSN を設定、ツクール/ティラノは配布プラグインを配置。",
    "- clip_send_test_error・実行テスト・clip_list_issues・clip_get_release_health で疎通とセッションを確認。",
    "- リリース後7日間は毎日、以降2か月は毎週エラー監視を確認し新規・再発・重大エラーを clip_get_crash_forensics で解析して報告する定期監視を作成。",
    "3. ローカル不可や一部権限不足でも止まらず、可能な範囲で進めて残手順を普段の言語で案内。",
  ].join("\n");
}

export type AiLauncherUrls = Readonly<{
  chatgptUrl: string;
  claudeUrl: string;
  geminiUrl: string;
}>;

export function buildAiLauncherUrls(prompt: string): AiLauncherUrls {
  const encoded = encodeURIComponent(prompt);
  return {
    chatgptUrl: `${CHATGPT_LAUNCH_BASE}?q=${encoded}`,
    claudeUrl: `${CLAUDE_LAUNCH_BASE}?q=${encoded}`,
    geminiUrl: GEMINI_APP_URL,
  };
}
