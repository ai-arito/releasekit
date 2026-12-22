import { InlineSelect } from "../shared/ui";
import { useCopyWithToast, useDisclosure } from "../shared/hooks";
import { copyText as writeClipboard } from "../shared/clipboard";
import { DetailRow } from "../shared/controls";
import { useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link } from "react-router-dom";
import {
  ArrowSquareOut,
  ArrowsClockwise,
  CaretRight,
  Check,
  Copy,
  Cpu,
  Key,
  PaperPlaneTilt,
  UploadSimple,
} from "@phosphor-icons/react";
import { buttonClass, SavingIndicator, Skeleton, Tag } from "@service-arito/ui";
import {
  CLIP_TOOL_CATALOG,
  CLIP_TOOL_NAMES,
  DEBUG_FILE_TYPE_LABELS,
  ENGINES,
  ENGINE_LABELS,
  SPIKE_THRESHOLD_DEFAULT,
  SPIKE_THRESHOLD_MAX,
  SPIKE_THRESHOLD_MIN,
  type DebugFileSummary,
  type EngineId,
  type ProjectSetup,
  type SymbolUploadTokenResult,
} from "@service-arito/clip-core/browser";
import { useToast } from "../../context/toast-context";
import { CodeBlock } from "./components/code-block";
import { Button, ConfirmAction, DocsTable, Notice, PageFetchError } from "./components/ui";
import { buildAiLauncherUrls, buildAiSetupPrompt, DEFAULT_ARITO_MCP_URL } from "./lib/ai-setup-prompt";
import {
  createSymbolUploadToken,
  fetchDebugFiles,
  fetchProjectDsn,
  fetchProjectSetup,
  peekProjectSetup,
  rotateProjectDsn,
  saveProjectSettings,
  triggerTestError,
  uploadDebugFile,
} from "./lib/api";
import { formatDateTime } from "./lib/format";
import type { DomainProject } from "./lib/session";

type DevTabId = "connection" | "symbols" | "mcp";

const DEV_TABS: readonly { id: DevTabId; label: string }[] = [
  { id: "connection", label: "接続・キー" },
  { id: "symbols", label: "シンボル・保護" },
  { id: "mcp", label: "MCP・テスト" },
];

const toggleMessages = {
  enabled: ["エラー受付を開始しました", "エラー受付を停止しました"],
  usePublicSymbols: ["公開シンボルサーバーの利用を有効にしました", "公開シンボルサーバーの利用を無効にしました"],
  retainRawMinidump: ["生 minidump の保持を有効にしました", "シンボル化後に生 minidump を即時削除する設定にしました"],
  aiExplainEnabled: ["AI 自動要約を有効にしました", "AI 自動要約を停止しました（Workers AI へ送信しません）"],
} as const;

const symbolOptions = [
  {
    key: "usePublicSymbols", title: "公開シンボルサーバーを利用する（推奨）",
    description: "Microsoft 公開シンボルサーバー等を参照し、Windows OS・GPU ドライバ DLL の関数名を自動解決します。",
  },
  {
    key: "retainRawMinidump", title: "生 minidump を保持する（通常は OFF 推奨）",
    description: "OFF の場合、シンボル解決直後に生 minidump バイナリをストレージから即時削除してプライバシーを保護します。",
  },
  {
    key: "aiExplainEnabled", title: "AI 自動要約を利用する",
    description: "OFF にすると、エラーデータを Workers AI に送信せずルールベースの要約のみ表示します。",
  },
] as const;
export function SetupView({ project, developerMode }: { project: DomainProject; developerMode: boolean }) {
  const { showToast } = useToast();
  const copyText = useCopyWithToast();
  const canManage = project.permissions.includes("clip.manage");

  const [setup, setSetup] = useState<ProjectSetup | null>(() => peekProjectSetup(project.id));
  const [loading, setLoading] = useState(() => !peekProjectSetup(project.id));
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [sampleEngine, setSampleEngine] = useState<EngineId>("rpgmaker");
  const [busy, setBusy] = useState<string | null>(null);
  const rotateDsnDialog = useDisclosure();
  const [promptOpen, setPromptOpen] = useState(false);
  const [devDetailsOpen, setDevDetailsOpen] = useState(false);
  const [devTab, setDevTab] = useState<DevTabId>("connection");
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [lastTestIssueId, setLastTestIssueId] = useState<string | null>(null);
  const [debugFiles, setDebugFiles] = useState<DebugFileSummary[]>([]);
  const [debugFilesLoading, setDebugFilesLoading] = useState(false);
  const [debugFilesAttempt, setDebugFilesAttempt] = useState(0);
  const [selectedSymbolFile, setSelectedSymbolFile] = useState<File | null>(null);
  const [symbolRelease, setSymbolRelease] = useState("");
  const [symbolUploadError, setSymbolUploadError] = useState<string | null>(null);
  const [spikeThresholdInput, setSpikeThresholdInput] = useState(() =>
    String(peekProjectSetup(project.id)?.spikeThresholdPerMin ?? SPIKE_THRESHOLD_DEFAULT),
  );
  const [spikeError, setSpikeError] = useState<string | null>(null);
  const [uploadTokenResult, setUploadTokenResult] = useState<SymbolUploadTokenResult | null>(null);
  const symbolFileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTokenBtnRef = useRef<HTMLButtonElement | null>(null);
  const tabRefs = useRef<Partial<Record<DevTabId, HTMLButtonElement | null>>>({});
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setPromptOpen(false);
    setDevTab("connection");
    setUploadTokenResult(null);
    setSpikeError(null);
    setSymbolUploadError(null);
    setSelectedSymbolFile(null);
    setLastTestIssueId(null);
    setDebugFiles([]);
  }, [project.id]);

  useEffect(() => {
    if (setup && typeof setup.spikeThresholdPerMin === "number") {
      setSpikeThresholdInput(String(setup.spikeThresholdPerMin));
    }
  }, [setup?.spikeThresholdPerMin]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const cached = attempt === 0 ? peekProjectSetup(project.id) : null;
    if (cached) {
      setSetup(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setError(null);
    void fetchProjectSetup(project.id, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setSetup(res);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : "導入設定を取得できませんでした。");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [project.id, attempt]);

  const showDeveloperPanel = developerMode || devDetailsOpen;

  useEffect(() => {
    if (!showDeveloperPanel || devTab !== "symbols") return;
    const controller = new AbortController();
    setDebugFilesLoading(true);
    void fetchDebugFiles(project.id, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setDebugFiles(res.files);
      })
      .catch(() => {
      })
      .finally(() => {
        if (!controller.signal.aborted) setDebugFilesLoading(false);
      });
    return () => controller.abort();
  }, [project.id, showDeveloperPanel, devTab, debugFilesAttempt]);

  const aiPrompt = useMemo(
    () =>
      buildAiSetupPrompt({
        circleName: project.circleName,
        projectName: project.name,
        mcpEndpoint: setup?.mcpEndpoint ?? DEFAULT_ARITO_MCP_URL,
      }),
    [project.circleName, project.name, setup?.mcpEndpoint],
  );
  const launcherUrls = useMemo(() => buildAiLauncherUrls(aiPrompt), [aiPrompt]);

  function handleDevTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex = -1;
    if (event.key === "ArrowRight") nextIndex = (index + 1) % DEV_TABS.length;
    else if (event.key === "ArrowLeft") nextIndex = (index - 1 + DEV_TABS.length) % DEV_TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = DEV_TABS.length - 1;
    if (nextIndex === -1) return;
    event.preventDefault();
    const nextTab = DEV_TABS[nextIndex]!.id;
    setDevTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  }

  async function runAction(key: string, fallback: string, action: () => Promise<void>, onError?: (message: string) => void) {
    setBusy(key);
    try {
      await action();
    } catch (error) {
      const message = error instanceof Error ? error.message : fallback;
      onError?.(message);
      showToast(message, "danger");
    } finally {
      setBusy(null);
    }
  }

  function toggleSetting(key: keyof typeof toggleMessages, value: boolean) {
    if (!setup) return;
    return runAction(key === "enabled" ? "toggle" : key, "設定を更新できませんでした", async () => {
      const change = { [key]: value };
      setSetup({ ...setup, ...change });
      setSetup(await saveProjectSettings(project.id, change));
      showToast(toggleMessages[key][value ? 0 : 1]);
    }, () => setSetup(setup));
  }

  function handleSymbolUpload(event: FormEvent) {
    event.preventDefault();
    if (!selectedSymbolFile) {
      const msg = "アップロードするシンボルファイルを選択してください";
      setSymbolUploadError(msg);
      showToast(msg, "danger");
      return;
    }
    setSymbolUploadError(null);
    return runAction("symbol-upload", "シンボルのアップロードに失敗しました", async () => {
      const uploaded = await uploadDebugFile(project.id, {
        file: selectedSymbolFile,
        release: symbolRelease.trim() || undefined,
      });
      setSelectedSymbolFile(null);
      if (symbolFileInputRef.current) symbolFileInputRef.current.value = "";
      setDebugFiles((prev) => [uploaded, ...prev.filter((item) => item.id !== uploaded.id)]);
      setDebugFilesAttempt((n) => n + 1);
      showToast(`デバッグシンボル「${uploaded.objectName}」を登録しました`);
    }, setSymbolUploadError);
  }

  function handleSaveSpikeThreshold(event: FormEvent) {
    event.preventDefault();
    const trimmed = spikeThresholdInput.trim();
    const parsed = Number(trimmed);
    if (!trimmed || !Number.isInteger(parsed) || parsed < SPIKE_THRESHOLD_MIN || parsed > SPIKE_THRESHOLD_MAX) {
      const msg = `スパイク保護閾値は ${SPIKE_THRESHOLD_MIN}〜${SPIKE_THRESHOLD_MAX} の整数で入力してください。`;
      setSpikeError(msg);
      showToast(msg, "danger");
      return;
    }
    setSpikeError(null);
    return runAction("spike-threshold", "スパイク保護閾値を保存できませんでした", async () => {
      const updated = await saveProjectSettings(project.id, { spikeThresholdPerMin: parsed });
      setSetup(updated);
      setSpikeThresholdInput(String(updated.spikeThresholdPerMin));
      showToast(`スパイク保護閾値を ${updated.spikeThresholdPerMin} 件/分に保存しました`);
    }, setSpikeError);
  }

  function handleCreateUploadToken() {
    return runAction("upload-token", "アップロードトークンを発行できませんでした", async () => {
      setUploadTokenResult(await createSymbolUploadToken(project.id));
      showToast("sentry-cli 用の一時アップロードトークンを発行しました（1時間有効）");
    });
  }

  function copyFullDsn() {
    return runAction("dsn-copy", "DSN をコピーできませんでした", async () => {
      const { dsn } = await fetchProjectDsn(project.id);
      await navigator.clipboard.writeText(dsn);
      showToast("Sentry DSN をコピーしました");
    });
  }

  function confirmRotateDsn() {
    return runAction("rotate-dsn", "DSN キーを再発行できませんでした", async () => {
      const rotated = await rotateProjectDsn(project.id);
      if (rotated.setup) setSetup(rotated.setup);
      rotateDsnDialog.onClose();
      showToast("Sentry DSN キーを再発行しました");
    });
  }

  function runSample(engine: EngineId) {
    return runAction("test", "サンプル送信に失敗しました", async () => {
      const res = await triggerTestError(project.id, engine);
      setLastTestIssueId(res.issueId);
      showToast("サンプルエラーを記録しました");
    });
  }

  async function copyAiPrompt() {
    const ok = await copyText("導入プロンプト", aiPrompt);
    if (!ok) return;
    setCopiedPrompt(true);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => {
      setCopiedPrompt(false);
      copyTimerRef.current = null;
    }, 2000);
  }

  async function launchGemini() {
    const copied = await writeClipboard(aiPrompt);
    window.open(launcherUrls.geminiUrl, "_blank", "noopener,noreferrer");
    if (copied) {
      showToast("プロンプトをコピーしました。開いた Gemini の入力欄に貼り付けて送信してください");
    } else {
      showToast("自動コピーできませんでした。下の「送信するプロンプトを確認」からコピーして Gemini に貼り付けてください", "danger");
    }
  }

  function copyRow(name: string, value: string, label: string, aria = label + " をコピー") {
    return (
      <DetailRow key={name} label={name} className="clip-inline-copy">
        <code className="clip-num">{value}</code>
        <Button variant="ghost" size="sm" aria-label={aria} onClick={() => void copyText(label, value)}>
          <Copy size={15} aria-hidden="true" />
        </Button>
      </DetailRow>
    );
  }

  const developerPanel = (
    <section className="clip-card clip-dev-card" aria-label="開発者向け設定">
      <div className="seg seg--block clip-dev-tabs" role="tablist" aria-label="開発者向け設定の切り替え">
        {DEV_TABS.map((tab, index) => {
          const selected = devTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(el) => { tabRefs.current[tab.id] = el; }}
              id={`clip-dev-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`clip-dev-panel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              className="seg__opt"
              onClick={() => setDevTab(tab.id)}
              onKeyDown={(e) => handleDevTabKeyDown(e, index)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div key={devTab} id={`clip-dev-panel-${devTab}`} role="tabpanel"
        aria-labelledby={`clip-dev-tab-${devTab}`} className="clip-dev-panel">
        {devTab === "connection" && (
          loading && !setup ? (
            <Skeleton variant="block" />
          ) : setup ? (
            <div className="clip-dev-rows">
              <div className="clip-dev-row">
                <dl className="clip-kv">
                  <DetailRow label="Sentry DSN" className="clip-dev-dsn-cell">
                    <code className="clip-num">{setup.dsnHint}</code>
                    <div className="clip-actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        busy={busy === "dsn-copy"}
                        onClick={() => void copyFullDsn()}
                      >
                        <Copy size={15} aria-hidden="true" />
                        DSN をコピー
                      </Button>
                      {canManage && (
                        <Button variant="danger" size="sm" onClick={rotateDsnDialog.show}>
                          <ArrowsClockwise size={15} aria-hidden="true" />
                          DSN キーを再発行
                        </Button>
                      )}
                    </div>
                    <span className="clip-muted">発行 {formatDateTime(setup.dsnRotatedAt)}</span>
                  </DetailRow>
                  {copyRow("Envelope URL", setup.envelopeEndpoint, "Envelope URL")}
                </dl>
              </div>
            </div>
          ) : null
        )}

        {devTab === "symbols" && (
          <div className="clip-dev-rows">
            {setup && (
              <>
                {symbolOptions.map(({ key, title, description }) => (
                  <div className="clip-dev-row" key={key}>
                    <label className="clip-dev-toggle">
                      <input type="checkbox" checked={setup[key]} disabled={!canManage || busy === key}
                        onChange={event => void toggleSetting(key, event.target.checked)} />
                      <span className="clip-dev-toggle__text">
                        <strong>{title}</strong>
                        <small className="clip-muted">{description}</small>
                      </span>
                    </label>
                  </div>
                ))}

                <div className="clip-dev-row">
                  {canManage ? (
                    <form className="clip-dev-spike" onSubmit={(e) => void handleSaveSpikeThreshold(e)}>
                      <div className="clip-field">
                        <label htmlFor="clip-spike-threshold">スパイク自動サンプリング閾値（件 / 分）</label>
                        <div className="clip-dev-spike__row">
                          <input
                            id="clip-spike-threshold"
                            type="number"
                            inputMode="numeric"
                            min={SPIKE_THRESHOLD_MIN}
                            max={SPIKE_THRESHOLD_MAX}
                            step={1}
                            required
                            value={spikeThresholdInput}
                            aria-describedby="clip-spike-threshold-hint"
                            aria-invalid={spikeError ? "true" : undefined}
                            onChange={(e) => {
                              setSpikeError(null);
                              setSpikeThresholdInput(e.target.value);
                            }}
                          />
                          <Button
                            type="submit"
                            variant="secondary"
                            size="sm"
                            busy={busy === "spike-threshold"}
                            disabled={busy === "spike-threshold"}
                          >
                            閾値を保存
                          </Button>
                        </div>
                      </div>
                      <p id="clip-spike-threshold-hint" className="clip-muted">
                        同一エラーが 1 分間にこの件数を超えると 1% サンプリングへ自動切替し、件数を正確に計上しつつストレージを保護します（{SPIKE_THRESHOLD_MIN}〜{SPIKE_THRESHOLD_MAX}、既定 {SPIKE_THRESHOLD_DEFAULT}）。
                      </p>
                      {spikeError && (
                        <Notice tone="danger" announce>{spikeError}</Notice>
                      )}
                    </form>
                  ) : (
                    <p className="clip-muted">
                      スパイク自動サンプリング閾値: <strong className="clip-num">{setup.spikeThresholdPerMin}</strong> 件 / 分
                    </p>
                  )}
                </div>
              </>
            )}

            {canManage && (
              <div className="clip-dev-row clip-dev-stack-sm">
                <h3>sentry-cli 用の一時アップロードトークン</h3>
                <p className="clip-muted">
                  Unity / Unreal / Godot のビルド後 CI や大容量 PDB のチャンク送信で <code>sentry-cli debug-files upload</code> を使う場合、1 時間だけ有効な一時トークンを発行できます。
                </p>
                <div className="clip-actions">
                  <button
                    ref={uploadTokenBtnRef}
                    type="button"
                    className={buttonClass({ variant: "secondary", size: "sm" })}
                    aria-busy={busy === "upload-token" || undefined}
                    disabled={busy === "upload-token"}
                    onClick={() => void handleCreateUploadToken()}
                  >
                    <Key size={15} aria-hidden="true" />
                    アップロードトークンを発行
                  </button>
                  {uploadTokenResult && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setUploadTokenResult(null);
                        uploadTokenBtnRef.current?.focus();
                      }}
                    >
                      表示を閉じる
                    </Button>
                  )}
                </div>
                {uploadTokenResult && (
                  <div className="clip-dev-token-box">
                    <span className="clip-muted">
                      有効期限: <strong className="clip-num">{formatDateTime(uploadTokenResult.expiresAt)}</strong>（1時間有効・再表示不可）
                    </span>
                    <dl className="clip-kv">
                      {copyRow("一時トークン", uploadTokenResult.token, "一時アップロードトークン", "一時アップロードトークンをコピー")}
                    </dl>
                    <CodeBlock label="sentry-cli コマンド例" text={uploadTokenResult.commandExample} />
                  </div>
                )}
              </div>
            )}

            {canManage && (
              <div className="clip-dev-row">
                <form className="clip-dev-upload" onSubmit={(e) => void handleSymbolUpload(e)}>
                  <h3>デバッグシンボルをアップロード</h3>
                  <p id="clip-symbol-file-hint" className="clip-muted">
                    Breakpad（.sym / .sym.gz）、PDB、dSYM、ELF、Unity IL2CPP（LineNumberMappings.json）、Source Map（.map）に対応（直接送信は圧縮後 50MiB まで、作品合計 200MiB 上限で旧リリースから自動ローテーション）。
                  </p>
                  <div className="clip-field">
                    <label htmlFor="clip-symbol-file">シンボルファイル</label>
                    <input
                      ref={symbolFileInputRef}
                      id="clip-symbol-file"
                      type="file"
                      accept=".map,.sym,.sym.gz,.gz,.pdb,.dsym,.so,.elf,.dll,.exe,.json,.txt"
                      aria-describedby="clip-symbol-file-hint"
                      onChange={(e) => {
                        setSymbolUploadError(null);
                        setSelectedSymbolFile(e.target.files?.[0] ?? null);
                      }}
                    />
                  </div>
                  <div className="clip-field">
                    <label htmlFor="clip-symbol-release">対象リリース（任意）</label>
                    <input
                      id="clip-symbol-release"
                      type="text"
                      maxLength={100}
                      placeholder="例: 1.0.0"
                      value={symbolRelease}
                      onChange={(e) => setSymbolRelease(e.target.value)}
                    />
                  </div>
                  {symbolUploadError && (
                    <Notice tone="danger" announce>{symbolUploadError}</Notice>
                  )}
                  <div className="clip-actions">
                    <Button
                      type="submit"
                      variant="secondary"
                      size="sm"
                      busy={busy === "symbol-upload"}
                      disabled={!selectedSymbolFile || busy === "symbol-upload"}
                    >
                      <UploadSimple size={15} aria-hidden="true" />
                      シンボルをアップロード
                    </Button>
                  </div>
                </form>
              </div>
            )}

            <div className="clip-dev-row clip-dev-stack-sm">
              <div className="clip-section__head">
                <h3>登録済みデバッグシンボル（{debugFiles.length}）</h3>
                {debugFilesLoading && <SavingIndicator label="読み込み中" />}
              </div>
              {debugFiles.length === 0 ? (
                <p className="clip-muted">
                  {debugFilesLoading ? "読み込み中…" : "登録済みのデバッグシンボルはまだありません。"}
                </p>
              ) : (
                <DocsTable label="登録済みデバッグシンボル一覧"
                  columns={["ファイル名", "種別", "Debug ID", "リリース", "サイズ", "登録日時"]}>
                  {debugFiles.map((file) => (
                    <tr key={file.id}>
                      <td><code>{file.objectName}</code></td>
                      <td><Tag tone="outline">{DEBUG_FILE_TYPE_LABELS[file.fileType] ?? file.fileType}</Tag></td>
                      <td><code className="clip-num">{file.debugId}</code></td>
                      <td className="clip-num">{file.release || "—"}</td>
                      <td className="clip-num">
                        {file.sizeBytes >= 1024 * 1024
                          ? `${(file.sizeBytes / (1024 * 1024)).toFixed(1)} MiB`
                          : file.sizeBytes >= 1024
                            ? `${(file.sizeBytes / 1024).toFixed(1)} KiB`
                            : `${file.sizeBytes} B`}
                      </td>
                      <td className="clip-num">{formatDateTime(file.uploadedAt)}</td>
                    </tr>
                  ))}
                </DocsTable>
              )}
            </div>
          </div>
        )}

        {devTab === "mcp" && (
          <div className="clip-dev-rows">
            <div className="clip-dev-row">
              <dl className="clip-kv">
                {([
                  ["Remote MCP", setup?.mcpEndpoint ?? DEFAULT_ARITO_MCP_URL, "MCP URL"],
                  ["サークル ID", project.circleId, "サークル ID"],
                  ["作品 ID", project.id, "作品 ID"],
                ] as const).map(([name, value, label]) => copyRow(name, value, label))}
              </dl>
            </div>

            <div className="clip-dev-row">
              <details className="clip-dev-subdetails">
                <summary>利用可能な MCP ツール（{CLIP_TOOL_NAMES.length}）</summary>
                <div className="clip-dev-subdetails__body">
                  <DocsTable label="利用可能な MCP ツール一覧"
                    columns={["ツール名", "概要"]}>
                    {CLIP_TOOL_NAMES.map((name) => (
                      <tr key={name}>
                        <td><code>clip_{name}</code></td>
                        <td>{CLIP_TOOL_CATALOG[name].title}</td>
                      </tr>
                    ))}
                  </DocsTable>
                </div>
              </details>
            </div>

            {canManage && (
              <div className="clip-dev-row clip-dev-stack-sm">
                <div className="clip-dev-test-row">
                  <span className="clip-dev-test-row__label">テスト送信</span>
                  <div className="clip-actions">
                    <InlineSelect className="inline-select clip-toolbar__select" icon={Cpu} iconSize={16}
                      label="サンプルエラーのエンジン" value={sampleEngine}
                      onChange={event => setSampleEngine(event.target.value as EngineId)}>
                      {ENGINES.map(id => <option key={id} value={id}>{ENGINE_LABELS[id]}</option>)}
                    </InlineSelect>
                    <Button
                      variant="secondary"
                      size="sm"
                      busy={busy === "test"}
                      disabled={!setup?.enabled}
                      onClick={() => void runSample(sampleEngine)}
                    >
                      <PaperPlaneTilt size={15} aria-hidden="true" />
                      サンプルエラーを送信
                    </Button>
                  </div>
                </div>
                {lastTestIssueId && (
                  <Notice tone="success" announce>
                    サンプルエラーを記録しました。{" "}
                    <Link to={`/app/clip/projects/${project.id}/issues/${lastTestIssueId}`}>エラー詳細を開く</Link>
                  </Notice>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );

  return (
    <div className="clip-setup-page">
      <header className="clip-head">
        <h1>セットアップ</h1>
        <div className="clip-head__actions">
          {setup ? (
            <>
              <span className="clip-state">
                <span className={`clip-dot ${setup.enabled ? "clip-dot--ok" : "clip-dot--off"}`} aria-hidden="true" />
                {setup.enabled ? "受付中" : "停止中"}
              </span>
              {busy === "toggle" && <SavingIndicator />}
              {canManage && (
                <Button
                  variant={setup.enabled ? "secondary" : "primary"}
                  size="sm"
                  disabled={busy === "toggle"}
                  onClick={() => void toggleSetting("enabled", !setup.enabled)}
                >
                  {setup.enabled ? "受付を停止" : "受付を再開"}
                </Button>
              )}
            </>
          ) : loading ? (
            <Skeleton variant="text" width="5em" />
          ) : null}
        </div>
      </header>

      {error && <PageFetchError message={error} onRetry={() => setAttempt((n) => n + 1)} />}

      <section className="clip-card clip-setup-card" aria-labelledby="clip-setup-ai-heading">
        <h2 id="clip-setup-ai-heading" className="clip-setup-card__title">AI に導入をまかせる</h2>

        <ol className="clip-setup-steps" aria-label="導入の流れ">
          {["AI を開く", "ReleaseKit MCP を承認", "自動導入・疎通確認・定期監視"].map((label, index) => (
            <li key={label}>
              <span className="clip-setup-steps__num num" aria-hidden="true">{String(index + 1).padStart(2, "0")}</span>
              <span>{label}</span>
            </li>
          ))}
        </ol>

        <div className="clip-ai-tiles" role="group" aria-label="AI セットアップを起動">
          {([["ChatGPT", launcherUrls.chatgptUrl], ["Claude", launcherUrls.claudeUrl]] as const).map(([name, href]) => (
            <a key={name} className="clip-ai-tile" href={href} target="_blank" rel="noopener noreferrer">
              <span className="clip-ai-tile__head">
                <span className="clip-ai-tile__name">{name}</span>
                <ArrowSquareOut size={15} className="clip-ai-tile__icon" aria-hidden="true" />
              </span>
              <span className="clip-ai-tile__sub">入力済みで開く</span>
              <span className="vh">（新しいタブで開く）</span>
            </a>
          ))}

          <button
            type="button"
            className="clip-ai-tile"
            onClick={() => void launchGemini()}
          >
            <span className="clip-ai-tile__head">
              <span className="clip-ai-tile__name">Gemini</span>
              <ArrowSquareOut size={15} className="clip-ai-tile__icon" aria-hidden="true" />
            </span>
            <span className="clip-ai-tile__sub">コピーして開く</span>
            <span className="vh">（プロンプトをコピーして新しいタブで開く）</span>
          </button>
        </div>

        <div className="clip-setup-footer">
          <button
            type="button"
            className="clip-setup-prompt-toggle"
            aria-expanded={promptOpen}
            aria-controls="clip-setup-prompt-panel"
            onClick={() => setPromptOpen((v) => !v)}
          >
            <CaretRight size={14} className={promptOpen ? "is-open" : undefined} aria-hidden="true" />
            <span>送信するプロンプトを確認</span>
          </button>

          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void copyAiPrompt()}
          >
            {copiedPrompt ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
            {copiedPrompt ? "コピーしました" : "プロンプトをコピー"}
          </Button>
        </div>

        {promptOpen && (
          <div id="clip-setup-prompt-panel" className="clip-setup-prompt-panel">
            <CodeBlock label="AI 導入プロンプト" text={aiPrompt} />
          </div>
        )}
      </section>

      <p className="clip-setup-meta">
        起動 URL にキーや内部 ID は含まれません。対応: Unity / Unreal / Godot / RPGツクール / ティラノ / Web
      </p>

      {developerMode ? (
        developerPanel
      ) : (
        <details
          className="clip-dev-disclosure"
          open={devDetailsOpen}
          onToggle={(event) => setDevDetailsOpen(event.currentTarget.open)}
        >
          <summary className="clip-dev-disclosure__summary">
            <span>開発者向け設定</span>
            <span className="clip-dev-disclosure__hint">DSN · シンボル · MCP</span>
          </summary>
          {devDetailsOpen && developerPanel}
        </details>
      )}

      <ConfirmAction {...rotateDsnDialog.props} title="Sentry DSN キーを再発行"
        busy={busy === "rotate-dsn"} action="再発行する" tone="warning" onConfirm={confirmRotateDsn}>
        旧 DSN が設定された SDK やプラグインからの送信は直ちに停止します。再発行後に新しい DSN を設定してください。
      </ConfirmAction>
    </div>
  );
}
