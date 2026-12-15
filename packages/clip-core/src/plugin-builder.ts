import {
  rpgmakerTemplate,
  tyranoConfigTemplate,
  tyranoInitTemplate,
  tyranoCollectorTemplate,
  tyranoBuilderTemplate,
} from "./plugin-templates";
import {
  ENGINE_LABELS,
  INGEST_BODY_MAX_BYTES,
  type EngineId,
} from "./clip-sentry";
import { buildZip } from "./zip";

export type PluginEmbedConfig = Readonly<{
  projectId: string;
  ingestToken: string;
  endpoint: string;
  publicKey?: string;
  dsn?: string;
  envelopeEndpoint?: string;
  storeEndpoint?: string;
  gameVersion?: string;
}>;

export const SAFE_PLUGIN_GAME_VERSION_RE = /^[A-Za-z0-9._+-]{1,100}$/u;

export function sanitizePluginGameVersion(value: string | undefined, fallback = "1.0.0"): string {
  const trimmed = (value ?? "").trim();
  if (!trimmed) return fallback;
  return SAFE_PLUGIN_GAME_VERSION_RE.test(trimmed) ? trimmed : fallback;
}

function cleanSingleLine(value: string, fallback = ""): string {
  const cleaned = value.replace(/[\r\n\u0000]/gu, "").trim();
  return cleaned || fallback;
}

function jsStringContent(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

function jsdocLine(value: string): string {
  return value.replace(/[*/\r\n\u0000]/gu, "").trim();
}

export function renderRpgMakerPlugin(config: PluginEmbedConfig): string {
  const version = sanitizePluginGameVersion(config.gameVersion, "1.0.0");
  const projectId = cleanSingleLine(config.projectId);
  const ingestToken = cleanSingleLine(config.ingestToken);
  const publicKey = cleanSingleLine(config.publicKey ?? "");
  const dsn = cleanSingleLine(config.dsn ?? "");
  const endpoint = cleanSingleLine(config.endpoint);
  const envelopeEndpoint = cleanSingleLine(config.envelopeEndpoint ?? "");

  return rpgmakerTemplate
    .replaceAll("* @default __CLIP_GAME_VERSION__", `* @default ${jsdocLine(version)}`)
    .replaceAll("* @default __CLIP_PROJECT_ID__", `* @default ${jsdocLine(projectId)}`)
    .replaceAll("* @default __CLIP_INGEST_TOKEN__", `* @default ${jsdocLine(ingestToken)}`)
    .replaceAll('"__CLIP_PROJECT_ID__"', JSON.stringify(projectId))
    .replaceAll('"__CLIP_INGEST_TOKEN__"', JSON.stringify(ingestToken))
    .replaceAll('"__CLIP_PUBLIC_KEY__"', JSON.stringify(publicKey))
    .replaceAll('"__CLIP_DSN__"', JSON.stringify(dsn))
    .replaceAll('"__CLIP_ENDPOINT__"', JSON.stringify(endpoint))
    .replaceAll('"__CLIP_ENVELOPE_ENDPOINT__"', JSON.stringify(envelopeEndpoint))
    .replaceAll('"__CLIP_GAME_VERSION__"', JSON.stringify(version));
}

export function renderTyranoConfig(config: PluginEmbedConfig): string {
  const version = sanitizePluginGameVersion(config.gameVersion, "1.0.0");
  const projectId = cleanSingleLine(config.projectId);
  const ingestToken = cleanSingleLine(config.ingestToken);
  const publicKey = cleanSingleLine(config.publicKey ?? "");
  const dsn = cleanSingleLine(config.dsn ?? "");
  const endpoint = cleanSingleLine(config.endpoint);
  const envelopeEndpoint = cleanSingleLine(config.envelopeEndpoint ?? "");

  return tyranoConfigTemplate
    .replaceAll("__CLIP_PROJECT_ID__", jsStringContent(projectId))
    .replaceAll("__CLIP_INGEST_TOKEN__", jsStringContent(ingestToken))
    .replaceAll("__CLIP_PUBLIC_KEY__", jsStringContent(publicKey))
    .replaceAll("__CLIP_DSN__", jsStringContent(dsn))
    .replaceAll("__CLIP_ENDPOINT__", jsStringContent(endpoint))
    .replaceAll("__CLIP_ENVELOPE_ENDPOINT__", jsStringContent(envelopeEndpoint))
    .replaceAll("__CLIP_GAME_VERSION__", jsStringContent(version));
}

export function buildTyranoArchive(config: PluginEmbedConfig): Uint8Array<ArrayBuffer> {
  const configJs = renderTyranoConfig(config);
  return buildZip([
    { path: "clip_error/init.ks", content: tyranoInitTemplate },
    { path: "clip_error/config.js", content: configJs },
    { path: "clip_error/clip-error.js", content: tyranoCollectorTemplate },
    { path: "clip_error/clip_error.builder.js", content: tyranoBuilderTemplate },
  ]);
}

const RECOMMENDED_SENTRY_SDK: Readonly<Record<EngineId, string>> = {
  unity: "sentry-unity (OpenUPM / UPM)",
  unreal: "sentry-unreal (Fab / GitHub)",
  godot: "sentry-godot (GDExtension)",
  web: "@sentry/browser (npm)",
  custom: "sentry-native / @sentry/* (OSS Sentry SDK)",
  rpgmaker: "ClipErrorCollector.js (Sentry Envelope v3)",
  tyrano: "clip_error plugin (Sentry Envelope v3)",
};

const ENGINE_INSTALL_STEPS: Readonly<Record<Exclude<EngineId, "rpgmaker" | "tyrano">, readonly string[]>> = {
  unity: [
    "公式 OSS の Sentry SDK for Unity（sentry-unity）を UPM / OpenUPM から導入します。",
    "Tools → Sentry の設定画面で DSN に sentry.dsn を貼り付け、Release（ゲームバージョン）と Environment（production 等）を設定します。不要な通信を抑えるため TracesSampleRate は 0（無効）を推奨します。",
    "ネイティブクラッシュ（IL2CPP / C++）やセッション（Crash-Free Rate、1端末1日1回程度の送信頻度を推奨）も自動で ReleaseKit の Sentry Envelope エンドポイントへ送信されます。最小構成のみにしたい場合は legacy ingest.endpoint への HTTP POST も利用できます。",
  ],
  godot: [
    "公式 OSS の Sentry SDK for Godot（sentry-godot GDExtension）を addons/sentry/ に導入します。",
    "Project Settings → Sentry で DSN に sentry.dsn を設定し、Release・Environment を指定します（パフォーマンス計測が不要な場合は tracesSampleRate: 0 を推奨）。",
    "GDScript 例外・ネイティブクラッシュ・セッション（過度な再起動送信を避ける運用を推奨）が自動で ReleaseKit へ送信されます。軽量スクリプト送信が必要な場合は legacy ingest.endpoint への HTTP POST も利用できます。",
  ],
  unreal: [
    "公式 OSS の Sentry SDK for Unreal（sentry-unreal）プラグインをプロジェクトの Plugins/ に導入します。",
    "Project Settings → Plugins → Sentry で DSN に sentry.dsn を設定し、Tracing（tracesSampleRate）は 0 のまま、Upload Symbols / Release Health を必要に応じて有効化します。",
    "Ensure・C++ クラッシュ（CrashContext.runtime-xml / Minidump）・セッション（1端末あたり高頻度になりすぎない設定を推奨）が自動で ReleaseKit の Envelope エンドポイントへ送信されます。",
  ],
  web: [
    "公式 OSS の @sentry/browser を導入し、Sentry.init({ dsn: sentry.dsn, release, environment, tracesSampleRate: 0 }) をアプリ起動時に呼び出します（不要なトランザクション送信を抑えるため tracesSampleRate: 0、セッション送信頻度の最適化を推奨）。",
    "Source Map（.js.map）をアップロードすると、バンドル後のスタックトレースを自動で元ソースに復元できます。",
    "依存を追加したくない場合は window.addEventListener(\"error\" / \"unhandledrejection\") から sentry.envelopeEndpoint または legacy ingest.endpoint へ送信できます。",
  ],
  custom: [
    "言語・エンジンに合った公式 OSS の Sentry SDK（sentry-native / sentry-python / sentry-rust / @sentry/node 等）を導入し、DSN に sentry.dsn を設定します（tracesSampleRate: 0 かつセッション送信頻度の適正化を推奨）。",
    "Sentry Wire Protocol（POST sentry.envelopeEndpoint、X-Sentry-Auth）で event / session / minidump / attachment をそのまま受信できます。",
    "シンプルな JSON POST のみ必要な場合は legacy ingest.endpoint（Authorization: Bearer <token>、64 KiB 上限）も引き続き利用できます。",
  ],
};

function buildPayloadExample(engine: EngineId, version: string) {
  const base = {
    engine,
    gameVersion: version,
    environment: { platform: "Windows" },
  };
  switch (engine) {
    case "unity":
      return {
        ...base,
        engineVersion: "2022.3.40f1",
        error: {
          name: "NullReferenceException",
          message: "Object reference not set to an instance of an object",
          stack: "PlayerController.TakeDamage () (at Assets/Scripts/PlayerController.cs:42)",
        },
        context: { scene: "Stage01", object: "Player" },
      };
    case "godot":
      return {
        ...base,
        engineVersion: "4.3",
        error: {
          name: "GDScriptError",
          message: "Invalid get index 'hp' (on base: 'null instance')",
          stack: "res://scripts/player.gd:42 - at function: _physics_process",
        },
        context: { scene: "res://scenes/stage_01.tscn", node: "Player" },
      };
    case "unreal":
      return {
        ...base,
        engineVersion: "5.4",
        error: {
          name: "EnsureFailed",
          message: "Ensure condition failed: TargetActor != nullptr",
          stack: "AMyHeroCharacter::Interact() [Source/MyGame/MyHeroCharacter.cpp:88]",
        },
        context: { level: "L_ForestEntrance", object: "BP_Hero" },
      };
    case "web":
      return {
        ...base,
        engineVersion: "HTML5",
        error: {
          name: "TypeError",
          message: "Cannot read properties of undefined (reading 'score')",
          stack: "TypeError: Cannot read properties of undefined (reading 'score')\n    at renderHud (src/ui/hud.ts:29:14)",
        },
        context: { route: "/play/stage-1" },
      };
    case "custom":
      return {
        ...base,
        engineVersion: "custom",
        error: {
          name: "RuntimeError",
          message: "Unexpected state in battle loop",
          stack: "at update_battle (src/battle.py:64)",
        },
        context: { scene: "BattleLoop" },
      };
    case "tyrano":
      return {
        ...base,
        engineVersion: "520",
        error: {
          name: "ReferenceError",
          message: "flagName is not defined",
          stack: "ReferenceError: flagName is not defined\n    at eval (data/scenario/chapter01.ks:42:5)",
        },
        context: { scenario: "chapter01.ks", label: "opening", tagName: "eval", line: 42 },
      };
    default:
      return {
        ...base,
        engineVersion: "1.8.1",
        error: {
          name: "TypeError",
          message: "Cannot read properties of undefined (reading 'hp')",
          stack: "TypeError: Cannot read properties of undefined (reading 'hp')\n    at Game_Interpreter.command355 (js/plugins/SampleBattle.js:84:19)",
        },
        context: { makerName: "MZ", scene: "Scene_Map", mapId: 7, mapName: "森の入口", eventId: 4 },
      };
  }
}

function buildIngestSpec(engine: EngineId, config: PluginEmbedConfig) {
  const version = sanitizePluginGameVersion(config.gameVersion, "1.0.0");
  const endpoint = cleanSingleLine(config.endpoint);
  const token = cleanSingleLine(config.ingestToken);
  return {
    endpoint,
    token,
    method: "POST" as const,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    maxBodyBytes: INGEST_BODY_MAX_BYTES,
    payloadSchemaSummary: {
      required: ["engine", "error.message"],
      optional: [
        "engineVersion",
        "gameVersion",
        "error.name",
        "error.stack",
        "context (max 30 flat key/values)",
        "breadcrumbs (max 30 items: { t, category, message, data? })",
        "environment ({ platform?, userAgent? })",
        "externalId (8-128 chars idempotency key)",
        "externalRevision",
        "occurrences",
        "reporterId",
        "occurredAt (unix ms)",
      ],
    },
    payloadExample: buildPayloadExample(engine, version),
  };
}

export function buildPluginBundleForMcp(engine: EngineId, config: PluginEmbedConfig) {
  const ingest = buildIngestSpec(engine, config);
  const sentry = {
    protocol: "sentry-v7" as const,
    dsn: cleanSingleLine(config.dsn ?? ""),
    envelopeEndpoint: cleanSingleLine(config.envelopeEndpoint ?? ""),
    storeEndpoint: cleanSingleLine(config.storeEndpoint ?? ""),
    recommendedSdk: RECOMMENDED_SENTRY_SDK[engine],
  };
  if (engine === "rpgmaker") {
    return {
      engine: "rpgmaker" as const,
      engineLabel: ENGINE_LABELS.rpgmaker,
      sentry,
      ingest,
      installSteps: [
        "js/plugins/ClipErrorCollector.js として保存します。",
        "RPGツクール（MZ / MV）の「プラグイン管理」で ClipErrorCollector を追加し、ON にします（パラメータ入力は不要です）。",
      ],
      files: [
        {
          path: "js/plugins/ClipErrorCollector.js",
          content: renderRpgMakerPlugin(config),
        },
      ],
    };
  }
  if (engine === "tyrano") {
    return {
      engine: "tyrano" as const,
      engineLabel: ENGINE_LABELS.tyrano,
      sentry,
      ingest,
      installSteps: [
        "data/others/plugin/clip_error/ に以下のファイルを配置します。",
        "ティラノスクリプトの場合は data/scenario/first.ks の冒頭に [plugin name=\"clip_error\"] を1行追加します（ティラノビルダーで .tbp を読み込む場合は不要です）。",
      ],
      files: [
        { path: "data/others/plugin/clip_error/init.ks", content: tyranoInitTemplate },
        { path: "data/others/plugin/clip_error/config.js", content: renderTyranoConfig(config) },
        { path: "data/others/plugin/clip_error/clip-error.js", content: tyranoCollectorTemplate },
        { path: "data/others/plugin/clip_error/clip_error.builder.js", content: tyranoBuilderTemplate },
      ],
    };
  }
  return {
    engine,
    engineLabel: ENGINE_LABELS[engine],
    sentry,
    ingest,
    installSteps: [...ENGINE_INSTALL_STEPS[engine]],
    files: [] as Array<{ path: string; content: string }>,
  };
}
