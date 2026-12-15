import { z } from "zod";
import { CRASH_CATEGORIES, ENGINES, ISSUE_SORTS, ISSUE_STATUSES } from "./clip-sentry";

export const CLIP_TOOL_USAGE_SCOPE = "circle" as const;

export const CLIP_TOOL_NAMES = [
  "list_projects",
  "get_project_setup",
  "get_dsn_setup",
  "get_release_health",
  "update_project_settings",
  "rotate_ingest_token",
  "get_plugin_bundle",
  "send_test_error",
  "list_issues",
  "get_issue",
  "list_issue_events",
  "get_event",
  "update_issue",
  "delete_issue",
  "export_issues_for_ai",
  "check_missing_symbols",
  "resymbolicate_issue",
  "list_debug_files",
  "get_crash_forensics",
  "create_symbol_upload_token",
  "link_release_changelog",
  "list_feedback",
  "get_feedback",
  "update_feedback",
] as const;

export type ClipToolName = (typeof CLIP_TOOL_NAMES)[number];

const uuid = z.uuid();
const eventUuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu);
const projectScope = {
  circleId: uuid.describe("対象サークルのID"),
  projectId: uuid.describe("対象作品のID"),
};

export const CLIP_TOOL_INPUT_SCHEMAS = {
  list_projects: z.object({
    circleId: uuid.describe("対象サークルのID"),
  }).strict(),

  get_project_setup: z.object({
    ...projectScope,
  }).strict(),

  get_dsn_setup: z.object({
    ...projectScope,
  }).strict(),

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

  rotate_ingest_token: z.object({
    ...projectScope,
  }).strict(),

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
    status: z.enum([...ISSUE_STATUSES, "all"] as const).optional()
      .describe("絞り込むステータス（open / resolved / ignored / all、省略時は open）"),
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
    offset: z.number().int().min(0).max(10_000).optional().describe("オフセット（省略時は0）"),
  }).strict(),

  get_issue: z.object({
    ...projectScope,
    issueId: uuid.describe("エラーIssueのID"),
    eventLimit: z.number().int().min(1).max(50).optional().describe("同時に取得する最新イベント数（省略時は10）"),
  }).strict(),

  list_issue_events: z.object({
    ...projectScope,
    issueId: uuid.describe("エラーIssueのID"),
    limit: z.number().int().min(1).max(50).optional().describe("取得件数（1〜50、省略時は20）"),
    offset: z.number().int().min(0).max(10_000).optional().describe("オフセット（省略時は0）"),
  }).strict(),

  get_event: z.object({
    ...projectScope,
    eventId: eventUuid.describe("エラーイベントのID"),
  }).strict(),

  update_issue: z.object({
    ...projectScope,
    issueId: uuid.describe("エラーIssueのID"),
    status: z.enum(ISSUE_STATUSES).optional().describe("新しいステータス（open / resolved / ignored）"),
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

  check_missing_symbols: z.object({
    ...projectScope,
  }).strict(),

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

  create_symbol_upload_token: z.object({
    ...projectScope,
  }).strict(),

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
    status: z.enum([...ISSUE_STATUSES, "all"] as const).optional()
      .describe("絞り込むステータス（open / resolved / ignored / all、省略時は open）"),
    environment: z.string().min(1).max(64).optional().describe("環境で絞り込み（例: production / beta）"),
    query: z.string().min(1).max(200).optional().describe("メッセージ・連絡先名・バージョン・タグの部分一致検索"),
    limit: z.number().int().min(1).max(100).optional().describe("取得件数（1〜100、省略時は30）"),
    offset: z.number().int().min(0).max(10_000).optional().describe("オフセット（省略時は0）"),
  }).strict(),

  get_feedback: z.object({
    ...projectScope,
    feedbackId: uuid.describe("フィードバックのID"),
  }).strict(),

  update_feedback: z.object({
    ...projectScope,
    feedbackId: uuid.describe("フィードバックのID"),
    status: z.enum(ISSUE_STATUSES).optional().describe("新しいステータス（open / resolved / ignored）"),
    note: z.string().max(4000).optional().describe("対応状況や開発メモ"),
  }).strict(),
} as const satisfies Record<ClipToolName, z.ZodType>;

export const CLIP_TOOL_CATALOG: Record<
  ClipToolName,
  { title: string; description: string; readOnly: boolean; destructive: boolean }
> = {
  list_projects: {
    title: "作品とエラー状況の一覧を取得する",
    description: "指定サークル内のアクセス可能な作品一覧と、各作品の未解決エラー件数・総発生回数・受付状態を取得します。",
    readOnly: true,
    destructive: false,
  },
  get_project_setup: {
    title: "作品の導入・受付設定を取得する",
    description: "作品のエラー受付状態（ON/OFF）、Sentry DSN ヒント、Envelope/Store/旧エンドポイント、送信専用トークン末尾と最終発行日時、対応エンジン一覧を取得します。",
    readOnly: true,
    destructive: false,
  },
  get_dsn_setup: {
    title: "Sentry 互換 DSN と公式 SDK 設定を取得する",
    description: "公式 OSS Sentry SDK（sentry-unity / sentry-unreal / sentry-godot / @sentry/browser / sentry-native 等）へそのまま設定できる Clip の Sentry DSN と Envelope エンドポイントを取得します。",
    readOnly: true,
    destructive: false,
  },
  get_release_health: {
    title: "リリース別の Crash-Free Rate とセッション集計を取得する",
    description: "作品のリリース（バージョン・環境）ごとのセッション総数、クラッシュ数、エラー数、異常終了数、Crash-Free Rate を取得します。",
    readOnly: true,
    destructive: false,
  },
  update_project_settings: {
    title: "作品のエラー受付・シンボル・AI要約設定を更新する",
    description: "作品のエラー受付（ON/OFF）、生 minidump 保持、公開シンボルサーバー利用、AI 自動要約（ON/OFF）、スパイク保護閾値を更新します。",
    readOnly: false,
    destructive: false,
  },
  rotate_ingest_token: {
    title: "作品の送信専用トークンを再発行する",
    description: "作品の送信専用トークンを再発行します。旧トークンが埋め込まれたプラグインからの送信は直ちに拒否されます。",
    readOnly: false,
    destructive: true,
  },
  get_plugin_bundle: {
    title: "作品設定済みプラグイン・送信仕様を取得する",
    description: "対象エンジン（rpgmaker / tyrano / unity / godot / unreal / web / custom）向けに、送信先 URL・送信専用トークン・HTTP POST 仕様・サンプルペイロード・導入手順（rpgmaker/tyrano は設定済みプラグインファイル一式を含む）を取得します。",
    readOnly: true,
    destructive: false,
  },
  send_test_error: {
    title: "疎通確認用のテストエラーを送信する",
    description: "作品にサンプルのエラーイベントを1件記録し、エラー一覧・詳細で正しく確認できることを検証します。",
    readOnly: false,
    destructive: false,
  },
  list_issues: {
    title: "作品のエラーIssue一覧を取得する",
    description: "フィンガープリントで集約された作品のエラーIssue一覧を、状態・エンジン・環境・クラッシュ分類・バージョン・OS・GPU・タグ・検索語・並び順で絞り込んで取得します。",
    readOnly: true,
    destructive: false,
  },
  get_issue: {
    title: "エラーIssueの詳細とAI向け診断コンテキストを取得する",
    description: "特定のエラーIssueの詳細、スタックトレース、エンジン文脈（マップ/イベント・シナリオ/ラベル）、操作履歴パンくず、影響分布、AI向けMarkdown診断データを取得します。",
    readOnly: true,
    destructive: false,
  },
  list_issue_events: {
    title: "エラーIssueに紐づく個別イベント一覧を取得する",
    description: "特定のエラーIssueで記録された個別の発生イベント（スタック・エンジン文脈・パンくず・OS/環境）を新しい順に取得します。",
    readOnly: true,
    destructive: false,
  },
  get_event: {
    title: "単一エラーイベントの全詳細を取得する",
    description: "指定したエラーイベントのスタックトレース、全フレーム、エンジン文脈、操作履歴パンくず、端末環境を取得します。",
    readOnly: true,
    destructive: false,
  },
  update_issue: {
    title: "エラーIssueの状態またはメモを更新する",
    description: "エラーIssueのステータス（open / resolved / ignored）や調査・修正メモを更新します。",
    readOnly: false,
    destructive: false,
  },
  delete_issue: {
    title: "エラーIssueと紐づくイベントを削除する",
    description: "指定したエラーIssueおよびそれに紐づく全エラーイベントを完全に削除します。",
    readOnly: false,
    destructive: true,
  },
  export_issues_for_ai: {
    title: "AI解析用にエラーIssueを一括エクスポートする",
    description: "作品の未解決エラー等を、コーディングAIへそのまま渡して原因特定・修正に使える構造化JSONまたはMarkdownレポートとして一括取得します。",
    readOnly: true,
    destructive: false,
  },
  check_missing_symbols: {
    title: "不足しているデバッグシンボルとアップロード手順を確認する",
    description: "作品内のシンボル不足（missing_symbols / pending）Issueを集計し、不足している debug_id・影響Issue数・sentry-cli アップロードコマンド例を取得します。",
    readOnly: true,
    destructive: false,
  },
  resymbolicate_issue: {
    title: "エラーIssueを再シンボル化する",
    description: "アップロード済みのデバッグシンボル（PDB / dSYM / ELF / Breakpad / IL2CPP Map / Source Map）を使い、指定Issueの最新イベントを再シンボル化します。",
    readOnly: false,
    destructive: false,
  },
  list_debug_files: {
    title: "登録済みデバッグシンボルファイル一覧を取得する",
    description: "作品にアップロード済みのデバッグシンボル（debug_id / file_type / object_name / arch / release / size_bytes）一覧を取得します。",
    readOnly: true,
    destructive: false,
  },
  get_crash_forensics: {
    title: "エラーIssueの完全クラッシュフォレンジクスを取得する",
    description: "指定Issueの最新または指定イベントについて、全スレッド・CPUレジスタ・ロード済みモジュール・不足debug_id・OS/GPU/バージョン分布・24時間発生推移・Breadcrumbs・テキスト添付ログ抜粋（最大16KiB）をJSON＋AI向けMarkdownで一括取得します。",
    readOnly: true,
    destructive: false,
  },
  create_symbol_upload_token: {
    title: "sentry-cli 用の短命シンボルアップロードトークンを発行する",
    description: "PDB / dSYM / ELF / Breakpad / Source Map / Unity IL2CPP マップを sentry-cli や直接アップロードで送信するための1時間限定 HMAC トークン（clip_sym_...）と実行コマンド例を発行します。",
    readOnly: false,
    destructive: false,
  },
  link_release_changelog: {
    title: "リリースと logset 更新履歴を紐付ける",
    description: "作品の指定リリース（version / environment）に logset.releasekit.example.com の公開更新履歴 URL・見出し・エントリー ID を紐付けます。",
    readOnly: false,
    destructive: false,
  },
  list_feedback: {
    title: "プレイヤーからのフィードバック一覧を取得する",
    description: "作品に寄せられたユーザーフィードバック一覧（4096文字全文・カスタムコンテキスト・タグを含む）を状態・環境・検索語で絞り込んで取得します。",
    readOnly: true,
    destructive: false,
  },
  get_feedback: {
    title: "フィードバックの詳細と関連コンテキストを取得する",
    description: "指定したフィードバックの全文、連絡先、関連クラッシュIssue、タグ・カスタムコンテキスト、および未信頼データ境界付きAI向けMarkdownを取得します。",
    readOnly: true,
    destructive: false,
  },
  update_feedback: {
    title: "フィードバックの状態または対応メモを更新する",
    description: "指定したフィードバックのステータス（open / resolved / ignored）や対応メモを更新します。",
    readOnly: false,
    destructive: false,
  },
};
