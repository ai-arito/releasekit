import { Copy, DownloadSimple } from "@phosphor-icons/react";
import { Button, Modal, Segments, useToast } from "@service-arito/ui";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { renderShareCardPngBlob, renderShareCardToCanvas, type ShareCardData, type ShareTheme } from "./share-card-canvas";
import { Select } from "./ui";

type Translation = Pick<ShareCardData, "locale" | "title" | "content">;
export type ShareEntry = {
  version: string;
  updateType?: string | null;
  publishedAt: number;
  status: "draft" | "published";
  localizations: Translation[];
  initial: Translation;
};

const languages = new Intl.DisplayNames(["ja"], { type: "language" });

export function ShareCardDialog({ entry, work, circle, publicUrl, onClose }: {
  entry: ShareEntry;
  work: string;
  circle: string;
  publicUrl: string | null;
  onClose: () => void;
}) {
  const { showToast } = useToast();
  const canvas = useRef<HTMLCanvasElement>(null);
  const [theme, setTheme] = useState<ShareTheme>("dark");
  const [translation, setTranslation] = useState(entry.initial);
  const [busy, setBusy] = useState<"copy" | "save" | null>(null);
  const data = useMemo<ShareCardData>(() => ({
    work, circle, publicUrl,
    version: entry.version,
    updateType: entry.updateType,
    publishedAt: entry.status === "draft" ? null : entry.publishedAt,
    locale: translation.locale,
    title: translation.title,
    content: translation.content,
  }), [work, circle, publicUrl, entry, translation]);
  useLayoutEffect(() => {
    if (canvas.current) renderShareCardToCanvas(canvas.current, data, theme);
  }, [data, theme]);

  async function exportImage(action: "copy" | "save") {
    setBusy(action);
    try {
      if (action === "copy") {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": renderShareCardPngBlob(data, theme) })]);
        showToast("画像をコピーしました。");
      } else {
        const link = document.createElement("a");
        link.href = URL.createObjectURL(await renderShareCardPngBlob(data, theme));
        link.download = `changelog-${data.version.replace(/[^\w.-]/g, "_")}-${data.locale}.png`;
        try {
          link.click();
        } finally {
          URL.revokeObjectURL(link.href);
        }
      }
    } catch {
      showToast(action === "copy" ? "画像をコピーできませんでした。" : "PNG を保存できませんでした。", "danger");
    } finally {
      setBusy(null);
    }
  }

  return <Modal open size="lg" title="告知画像" onClose={onClose}>
    <div className="share-card-tools">
      <Segments label="テーマ" value={theme} options={[{ id: "dark", label: "ダーク" }, { id: "light", label: "ライト" }]}
        onChange={value => { if (value === "dark" || value === "light") setTheme(value); }} />
      {entry.localizations.length > 1 && (
        <Select aria-label="言語" value={translation.locale} onChange={event => {
          const next = entry.localizations.find(item => item.locale === event.target.value);
          if (next) setTranslation(next);
        }}>
          {entry.localizations.map(item => <option key={item.locale} value={item.locale}>{languages.of(item.locale)}</option>)}
        </Select>
      )}
      <div className="button-row">
        <Button variant="secondary" busy={busy === "copy"} disabled={busy !== null} onClick={() => exportImage("copy")}>
          <Copy size={16} aria-hidden="true" />画像をコピー
        </Button>
        <Button busy={busy === "save"} disabled={busy !== null} onClick={() => exportImage("save")}>
          <DownloadSimple size={16} aria-hidden="true" />PNG を保存
        </Button>
      </div>
    </div>
    <canvas ref={canvas} className="share-card-preview" width={1200} height={630} role="img"
      aria-label={[work, data.version, data.title, data.content].filter(Boolean).join(" ")} />
  </Modal>;
}
