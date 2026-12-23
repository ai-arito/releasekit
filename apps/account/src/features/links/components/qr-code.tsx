import { Button, Modal } from "@service-arito/ui";
import { DownloadSimple } from "@phosphor-icons/react";
import QRCode, { type QRCodeRenderersOptions } from "qrcode";
import { useEffect, useState } from "react";
import type { ManagedLink } from "../lib/types";
import { Notice } from "./notice";

const QR_OPTIONS: QRCodeRenderersOptions = { errorCorrectionLevel: "M", margin: 4, color: { dark: "#000000", light: "#ffffff" } };
const PNG_WIDTH = 1_024;

function save(href: string, filename: string) {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.download = filename;
  anchor.click();
}

export function QrCodePanel({ link }: { link: ManagedLink }) {
  const [svgUrl, setSvgUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let url: string | undefined;
    setSvgUrl(null);
    setError(null);
    QRCode.toString(link.fixedUrl, { ...QR_OPTIONS, type: "svg" })
      .then((svg) => {
        if (!alive) return;
        url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
        setSvgUrl(url);
      })
      .catch(() => { if (alive) setError("QR コードを作成できませんでした。"); });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [link.fixedUrl]);

  const filename = `li1-${link.code}`;
  function downloadSvg() {
    if (svgUrl) save(svgUrl, `${filename}.svg`);
  }
  async function downloadPng() {
    setError(null);
    try {
      save(await QRCode.toDataURL(link.fixedUrl, { ...QR_OPTIONS, width: PNG_WIDTH }), `${filename}.png`);
    } catch {
      setError("PNG を作成できませんでした。");
    }
  }

  return (
    <div className="qr-panel">
      <figure className="qr-code">
        {svgUrl
          ? <img className="qr-code__image" src={svgUrl} alt={`${link.fixedUrl} の QR コード`} />
          : <div className="qr-code__image" />}
        <figcaption>{link.fixedUrl.replace(/^https?:\/\//u, "")}</figcaption>
      </figure>
      <div className="qr-panel__actions">
        <Button variant="secondary" size="sm" disabled={!svgUrl} onClick={downloadSvg}>
          <DownloadSimple size={16} aria-hidden="true" />SVG
        </Button>
        <Button size="sm" disabled={!svgUrl} onClick={() => void downloadPng()}>
          <DownloadSimple size={16} aria-hidden="true" />PNG（{PNG_WIDTH}px）
        </Button>
      </div>
      {error && <Notice>{error}</Notice>}
    </div>
  );
}

export function QrCodeDialog({ link, onClose }: { link: ManagedLink; onClose: () => void }) {
  return (
    <Modal open title="QR コード" onClose={onClose}>
      <QrCodePanel link={link} />
    </Modal>
  );
}
