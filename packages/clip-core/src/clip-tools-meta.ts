import { z } from "zod";
import { CRASH_CATEGORIES, ENGINES, ISSUE_SORTS, ISSUE_STATUSES } from "./clip-sentry";

export const CLIP_TOOL_USAGE_SCOPE = "circle" as const;

const uuid = z.uuid();
const eventUuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu);
const projectScope = {
  circleId: uuid.describe("対象サークルのID"),
  projectId: uuid.describe("対象作品のID"),
};

const issueScope = {
  ...projectScope,
  issueId: uuid.describe("エラーIssueのID"),
};
const feedbackScope = {
  ...projectScope,
  feedbackId: uuid.describe("フィードバックのID"),
};
const statusFilter = z.enum([...ISSUE_STATUSES, "all"] as const).optional()
  .describe("絞り込むステータス（open / resolved / ignored / all、省略時は open）");
const pageOffset = z.number().int().min(0).max(10_000).optional().describe("オフセット（省略時は0）");
const updateStatus = z.enum(ISSUE_STATUSES).optional().describe("新しいステータス（open / resolved / ignored）");

export const CLIP_TOOL_INPUT_SCHEMAS = {
  list_projects: z.object({
    circleId: uuid.describe("対象サークルのID"),
  }).strict(),

  get_project_setup: z.object(projectScope).strict(),

  get_dsn_setup: z.object(projectScope).strict(),

  get_release_health: z.object({
    ...projectScope,
    environment: z.string().min(1).max(64).optional().describe("絞り込む環境（例: production / beta）"),
    limit: z.number().int().min(1).max(50).optional().describe("取得するリリース数（1〜50、省略時は20）"),
  }).strict(),

  update_project_settings: z.object({
    ...projectScope,
    enabled: z.boolean().optional().describe("エラー受付を有効にする場合はtrue、停止する場合はfalse"),
    retainRawMinidump: z.boolean().optional().describe("シンボル化完了後に生 minidump を R2 へ保持する場合はtrue（既定false: 即時削除）"),
    usePublicSymbols: z.boolean().optional().describe("Microsoft Public Symbol Server 等で OS/GPU DLL を自動解決する場合はtrue（既定true）"),
    aiExplainEnabled: z.boolean().optional().describe("Workers AI によるエラーの日本語自動要約を有効にする場合はtrue、無効にする場合はfalse（既定true）"),
    spikeThresholdPerMin: z.number().int().min(10).max(10_000).optional()
      .describe("同一フィンガープリントのスパイク保護閾値（件/分、10〜10000、既定30）"),
  }).strict(),

  rotate_ingest_token: z.object(projectScope).strict(),

  get_plugin_bundle: z.object({
    ...projectScope,
    engine: z.enum(ENGINES).describe("対象エンジン（rpgmaker / tyrano / unity / godot / unreal / web / custom）"),
    gameVersion: z.string().min(1).max(100).regex(/^[^\r\n\u0000]+$/u).optional()
      .describe("プラグインや送信サンプルに埋め込む既定のゲームバージョン（省略時は 1.0.0）"),
  }).strict(),

  send_test_error: z.object({
    ...projectScope,
    engine: z.enum(ENGINES).optional().describe("テスト送信するエンジン種別（rpgmaker / tyrano / unity / godot / unreal / web / custom、省略時は rpgmaker）"),
  }).strict(),

  list_issues: z.object({
    ...projectScope,
    status: statusFilter,
    engine: z.enum(ENGINES).optional().describe("エンジンで絞り込み（rpgmaker / tyrano / unity / godot / unreal / web / custom）"),
    environment: z.string().min(1).max(64).optional().describe("環境で絞り込み（例: production / staging / beta）"),
    crashCategory: z.enum(CRASH_CATEGORIES).optional().describe("クラッシュ分類で絞り込み（native_crash / gpu_driver_crash / oom_crash / anr_freeze / managed_error / asset_or_save_error）"),
    version: z.string().min(1).max(100).optional().describe("ゲームバージョンで絞り込み"),
    os: z.string().trim().min(1).max(128).optional().describe("OS 名で絞り込み（例: Windows 11 / macOS / Android）"),
    gpu: z.string().trim().min(1).max(128).optional().describe("GPU 名で絞り込み（例: RTX 4070 / Apple M3）"),
    tag: z.string().trim().min(1).max(200).optional().describe("タグで絞り込み（key:value 完全一致、または値・キーの部分一致）"),
    query: z.string().min(1).max(200).optional().describe("エラー名・メッセージ・発生箇所の部分一致検索"),
    sort: z.enum(ISSUE_SORTS).optional()
      .describe("並び順（last_seen / first_seen / occurrences / users、省略時は last_seen）"),
    limit: z.number().int().min(1).max(100).optional().describe("取得件数（1〜100、省略時は30）"),
    offset: pageOffset,
  }).strict(),

  get_issue: z.object({
    ...issueScope,
    eventLimit: z.number().int().min(1).max(50).optional().describe("同時に取得する最新イベント数（省略時は10）"),
  }).strict(),

  list_issue_events: z.object({
    ...issueScope,
    limit: z.number().int().min(1).max(50).optional().describe("取得件数（1〜50、省略時は20）"),
    offset: pageOffset,
  }).strict(),

  get_event: z.object({
    ...projectScope,
    eventId: eventUuid.describe("エラーイベントのID"),
  }).strict(),

  update_issue: z.object({
    ...issueScope,
    status: updateStatus,
    note: z.string().max(4000).optional().describe("原因調査や修正方針のメモ"),
  }).strict(),

  delete_issue: z.object({
    ...projectScope,
    issueId: uuid.describe("削除するエラーIssueのID"),
  }).strict(),

  export_issues_for_ai: z.object({
    ...projectScope,
    status: z.enum([...ISSUE_STATUSES, "all"] as const).optional()
      .describe("対象ステータス（省略時は open）"),
    engine: z.enum(ENGINES).optional().describe("エンジンで絞り込み"),
    limit: z.number().int().min(1).max(50).optional().describe("出力する最大Issue数（省略時は20）"),
    format: z.enum(["markdown", "json"]).optional().describe("出力形式（markdown または json、省略時は markdown）"),
  }).strict(),

  check_missing_symbols: z.object(projectScope).strict(),

  resymbolicate_issue: z.object({
    ...projectScope,
    issueId: uuid.describe("再シンボル化するエラーIssueのID"),
  }).strict(),

  list_debug_files: z.object({
    ...projectScope,
    limit: z.number().int().min(1).max(200).optional().describe("取得件数（1〜200、省略時は100）"),
  }).strict(),

  get_crash_forensics: z.object({
    ...projectScope,
    issueId: uuid.describe("調査対象のエラーIssue ID"),
    eventId: eventUuid.optional().describe("特定のイベントIDを指定する場合（省略時は最新イベント）"),
  }).strict(),

  create_symbol_upload_token: z.object(projectScope).strict(),

  link_release_changelog: z.object({
    ...projectScope,
    version: z.string().min(1).max(100).regex(/^[^\r\n\u0000]+$/u).describe("対象リリースバージョン（例: 1.2.0）"),
    environment: z.string().min(1).max(64).regex(/^[^\r\n\u0000]+$/u).optional().describe("対象環境（省略時は production）"),
    logsetEntryId: uuid.optional().describe("紐付ける logset 更新履歴エントリーの UUID"),
    logsetUrl: z.string().url().max(500).describe("https://logset.releasekit.example.com/ で始まる公開更新履歴 URL"),
    logsetTitle: z.string().max(200).regex(/^[^\r\n\u0000]*$/u).optional().describe("更新履歴の見出し（最大200文字）"),
  }).strict(),

  list_feedback: z.object({
    ...projectScope,
    status: statusFilter,
    environment: z.string().min(1).max(64).optional().describe("環境で絞り込み（例: production / beta）"),
    query: z.string().min(1).max(200).optional().describe("メッセージ・連絡先名・バージョン・タグの部分一致検索"),
    limit: z.number().int().min(1).max(100).optional().describe("取得件数（1〜100、省略時は30）"),
    offset: pageOffset,
  }).strict(),

  get_feedback: z.object({
    ...feedbackScope,
  }).strict(),

  update_feedback: z.object({
    ...feedbackScope,
    status: updateStatus,
    note: z.string().max(4000).optional().describe("対応状況や開発メモ"),
  }).strict(),
} as const;

export type ClipToolName = keyof typeof CLIP_TOOL_INPUT_SCHEMAS;
export const CLIP_TOOL_NAMES = Object.keys(CLIP_TOOL_INPUT_SCHEMAS) as readonly ClipToolName[];

function tool(title: string, description: string, access: "read" | "write" | "destructive") {
  return { title, description, readOnly: access === "read", destructive: access === "destructive" };
}

export const CLIP_TOOL_CATALOG: Record<ClipToolName, ReturnType<typeof tool>> = {
  list_projects: tool(
    "作品とエラー状況の一覧を取得する",
    "指定サークル内のアクセス可能な作品一覧と、各作品の未解決エラー件数・総発生回数・受付状態を取得します。",
    "read",
  ),
  get_project_setup: tool(
    "作品の導入・受付設定を取得する",
    "作品のエラー受付状態（ON/OFF）、Sentry DSN ヒント、Envelope/Store/旧エンドポイント、送信専用トークン末尾と最終発行日時、対応エンジン一覧を取得します。",
    "read",
  ),
  get_dsn_setup: tool(
    "Sentry 互換 DSN と公式 SDK 設定を取得する",
    "公式 OSS Sentry SDK（sentry-unity / sentry-unreal / sentry-godot / @sentry/browser / sentry-native 等）へそのまま設定できる Clip の Sentry DSN と Envelope エンドポイントを取得します。",
    "read",
  ),
  get_release_health: tool(
    "リリース別の Crash-Free Rate とセッション集計を取得する",
    "作品のリリース（バージョン・環境）ごとのセッション総数、クラッシュ数、エラー数、異常終了数、Crash-Free Rate を取得します。",
    "read",
  ),
  update_project_settings: tool(
    "作品のエラー受付・シンボル・AI要約設定を更新する",
    "作品のエラー受付（ON/OFF）、生 minidump 保持、公開シンボルサーバー利用、AI 自動要約（ON/OFF）、スパイク保護閾値を更新します。",
    "write",
  ),
  rotate_ingest_token: tool(
    "作品の送信専用トークンを再発行する",
    "作品の送信専用トークンを再発行します。旧トークンが埋め込まれたプラグインからの送信は直ちに拒否されます。",
    "destructive",
  ),
  get_plugin_bundle: tool(
    "作品設定済みプラグイン・送信仕様を取得する",
    "対象エンジン（rpgmaker / tyrano / unity / godot / unreal / web / custom）向けに、送信先 URL・送信専用トークン・HTTP POST 仕様・サンプルペイロード・導入手順（rpgmaker/tyrano は設定済みプラグインファイル一式を含む）を取得します。",
    "read",
  ),
  send_test_error: tool(
    "疎通確認用のテストエラーを送信する",
    "作品にサンプルのエラーイベントを1件記録し、エラー一覧・詳細で正しく確認できることを検証します。",
    "write",
  ),
  list_issues: tool(
    "作品のエラーIssue一覧を取得する",
    "フィンガープリントで集約された作品のエラーIssue一覧を、状態・エンジン・環境・クラッシュ分類・バージョン・OS・GPU・タグ・検索語・並び順で絞り込んで取得します。",
    "read",
  ),
  get_issue: tool(
    "エラーIssueの詳細とAI向け診断コンテキストを取得する",
    "特定のエラーIssueの詳細、スタックトレース、エンジン文脈（マップ/イベント・シナリオ/ラベル）、操作履歴パンくず、影響分布、AI向けMarkdown診断データを取得します。",
    "read",
  ),
  list_issue_events: tool(
    "エラーIssueに紐づく個別イベント一覧を取得する",
    "特定のエラーIssueで記録された個別の発生イベント（スタック・エンジン文脈・パンくず・OS/環境）を新しい順に取得します。",
    "read",
  ),
  get_event: tool(
    "単一エラーイベントの全詳細を取得する",
    "指定したエラーイベントのスタックトレース、全フレーム、エンジン文脈、操作履歴パンくず、端末環境を取得します。",
    "read",
  ),
  update_issue: tool(
    "エラーIssueの状態またはメモを更新する",
    "エラーIssueのステータス（open / resolved / ignored）や調査・修正メモを更新します。",
    "write",
  ),
  delete_issue: tool(
    "エラーIssueと紐づくイベントを削除する",
    "指定したエラーIssueおよびそれに紐づく全エラーイベントを完全に削除します。",
    "destructive",
  ),
  export_issues_for_ai: tool(
    "AI解析用にエラーIssueを一括エクスポートする",
    "作品の未解決エラー等を、コーディングAIへそのまま渡して原因特定・修正に使える構造化JSONまたはMarkdownレポートとして一括取得します。",
    "read",
  ),
  check_missing_symbols: tool(
    "不足しているデバッグシンボルとアップロード手順を確認する",
    "作品内のシンボル不足（missing_symbols / pending）Issueを集計し、不足している debug_id・影響Issue数・sentry-cli アップロードコマンド例を取得します。",
    "read",
  ),
  resymbolicate_issue: tool(
    "エラーIssueを再シンボル化する",
    "アップロード済みのデバッグシンボル（PDB / dSYM / ELF / Breakpad / IL2CPP Map / Source Map）を使い、指定Issueの最新イベントを再シンボル化します。",
    "write",
  ),
  list_debug_files: tool(
    "登録済みデバッグシンボルファイル一覧を取得する",
    "作品にアップロード済みのデバッグシンボル（debug_id / file_type / object_name / arch / release / size_bytes）一覧を取得します。",
    "read",
  ),
  get_crash_forensics: tool(
    "エラーIssueの完全クラッシュフォレンジクスを取得する",
    "指定Issueの最新または指定イベントについて、全スレッド・CPUレジスタ・ロード済みモジュール・不足debug_id・OS/GPU/バージョン分布・24時間発生推移・Breadcrumbs・テキスト添付ログ抜粋（最大16KiB）をJSON＋AI向けMarkdownで一括取得します。",
    "read",
  ),
  create_symbol_upload_token: tool(
    "sentry-cli 用の短命シンボルアップロードトークンを発行する",
    "PDB / dSYM / ELF / Breakpad / Source Map / Unity IL2CPP マップを sentry-cli や直接アップロードで送信するための1時間限定 HMAC トークン（clip_sym_...）と実行コマンド例を発行します。",
    "write",
  ),
  link_release_changelog: tool(
    "リリースと logset 更新履歴を紐付ける",
    "作品の指定リリース（version / environment）に logset.releasekit.example.com の公開更新履歴 URL・見出し・エントリー ID を紐付けます。",
    "write",
  ),
  list_feedback: tool(
    "プレイヤーからのフィードバック一覧を取得する",
    "作品に寄せられたユーザーフィードバック一覧（4096文字全文・カスタムコンテキスト・タグを含む）を状態・環境・検索語で絞り込んで取得します。",
    "read",
  ),
  get_feedback: tool(
    "フィードバックの詳細と関連コンテキストを取得する",
    "指定したフィードバックの全文、連絡先、関連クラッシュIssue、タグ・カスタムコンテキスト、および未信頼データ境界付きAI向けMarkdownを取得します。",
    "read",
  ),
  update_feedback: tool(
    "フィードバックの状態または対応メモを更新する",
    "指定したフィードバックのステータス（open / resolved / ignored）や対応メモを更新します。",
    "write",
  ),
};
