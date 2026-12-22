import { useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from "react";
import { Image, Warning, WarningCircle } from "@phosphor-icons/react";
import { IMAGE_CONTENT_TYPES, MAX_MEDIA_BYTES, VIDEO_CONTENT_TYPES } from "@service-arito/banner-core/browser";
import type { ManagedBannerVariant, MediaGuidance } from "../lib/types";

const MEDIA_CONTENT_TYPES: ReadonlySet<string> = new Set([...Object.keys(IMAGE_CONTENT_TYPES), ...Object.keys(VIDEO_CONTENT_TYPES)]);
export const MEDIA_ACCEPT = [...MEDIA_CONTENT_TYPES].join(",");
const MEDIA_FORMAT_LABEL = `${Object.values(IMAGE_CONTENT_TYPES).join("・")} / ${Object.values(VIDEO_CONTENT_TYPES).join("・")}`;

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/u, "")}MB`;
}

export const MEDIA_RULES_LABEL = `${MEDIA_FORMAT_LABEL} / 合計 ≤${formatBytes(MAX_MEDIA_BYTES)}`;

export function mediaSelectionError(file: File, otherBytes: number): string | null {
  if (!MEDIA_CONTENT_TYPES.has(file.type.toLowerCase())) {
    return `${file.name} は対応していない形式です。${MEDIA_FORMAT_LABEL} を選んでください。`;
  }
  if (file.size === 0) return `${file.name} は空のファイルです。`;
  if (file.size > MAX_MEDIA_BYTES) {
    return `${file.name} は ${formatBytes(file.size)} です。${formatBytes(MAX_MEDIA_BYTES)}以下にしてください。`;
  }
  if (file.size + otherBytes > MAX_MEDIA_BYTES) {
    return `ほかの言語のファイルと合わせて ${formatBytes(file.size + otherBytes)} になります。1回の保存で送れるのは合計${formatBytes(MAX_MEDIA_BYTES)}までなので、先に保存してから選んでください。`;
  }
  return null;
}

export function formatDuration(duration: number): string | null {
  if (!Number.isFinite(duration)) return null;
  const seconds = Math.round(duration);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function greatestCommonDivisor(left: number, right: number): number {
  return right === 0 ? left : greatestCommonDivisor(right, left % right);
}

export function aspectRatioLabel(width: number, height: number): string | null {
  if (width <= 0 || height <= 0) return null;
  const divisor = greatestCommonDivisor(width, height);
  const [ratioWidth, ratioHeight] = [width / divisor, height / divisor];
  if (ratioWidth <= 32 && ratioHeight <= 32) return `${ratioWidth}:${ratioHeight}`;
  return `約${(width / height).toFixed(2).replace(/\.?0+$/u, "")}:1`;
}

export function formatGuidanceText(guidance: MediaGuidance): string {
  const base = guidance.mode === "pixels"
    ? `${guidance.width}×${guidance.height}px`
    : `${guidance.width}:${guidance.height}`;
  const ratio = aspectRatioLabel(guidance.width, guidance.height);
  return guidance.mode === "pixels" && ratio ? `${base}（比率 ${ratio}）` : base;
}

function mediaDetails(event: SyntheticEvent<HTMLImageElement | HTMLVideoElement>): string {
  const element = event.currentTarget;
  const [width, height] = element instanceof HTMLImageElement
    ? [element.naturalWidth, element.naturalHeight]
    : [element.videoWidth, element.videoHeight];
  const ratio = aspectRatioLabel(width, height);
  const size = `${width}×${height}px${ratio ? `（${ratio}）` : ""}`;
  if (element instanceof HTMLImageElement) return size;
  const duration = formatDuration(element.duration);
  return duration ? `${size}・${duration}` : size;
}

export function MediaPreview({ src, mediaType, controls = true, onDetails, onDuration, onDimensions }: {
  src?: string;
  mediaType?: "image" | "video";
  controls?: boolean;
  onDetails?: (details: string) => void;
  onDimensions?: (width: number, height: number) => void;
  onDuration?: (duration: string | null) => void;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [loadedSrc, setLoadedSrc] = useState<string>();
  useEffect(() => {
    const element = video.current;
    if (!element || !src || loadedSrc === src) return;
    if (typeof IntersectionObserver === "undefined") {
      setLoadedSrc(src);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setLoadedSrc(src);
        observer.disconnect();
      }
    }, { rootMargin: "200px" });
    observer.observe(element);
    return () => observer.disconnect();
  }, [src, mediaType, loadedSrc]);

  if (!src || !mediaType) {
    return <Image className="media-placeholder" size={26} aria-hidden="true" />;
  }
  if (failed === src) {
    return <span className="media-failed" role="img" aria-label="読み込めませんでした"><WarningCircle size={22} aria-hidden="true" />読み込めませんでした</span>;
  }
  if (mediaType === "image") {
    return <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(src)} onLoad={(event) => { onDetails?.(mediaDetails(event)); onDimensions?.(event.currentTarget.naturalWidth, event.currentTarget.naturalHeight); }} />;
  }
  // 操作部の無い一覧のプレビューでは、再生しないと何も描かないブラウザ（Safari など）があるため、
  // 0.1秒の位置を指定して先頭のフレームを出させる
  const visible = loadedSrc === src;
  return <video ref={video} src={visible ? (controls ? src : `${src}#t=0.1`) : undefined} controls={controls} muted={!controls} playsInline preload={visible ? "metadata" : "none"} aria-label="バナー動画"
    onError={() => setFailed(src)}
    onLoadedMetadata={(event) => {
      onDetails?.(mediaDetails(event));
      onDimensions?.(event.currentTarget.videoWidth, event.currentTarget.videoHeight);
      onDuration?.(formatDuration(event.currentTarget.duration));
    }} />;
}

function useDraftPreviewUrl(file: File | null): string | null {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return previewUrl;
}

export function DraftMediaPreview({ file, existing, linked = false, guidance, children }: {
  file: File | null;
  existing?: ManagedBannerVariant;
  linked?: boolean;
  guidance?: MediaGuidance | null;
  children?: ReactNode;
}) {
  const previewUrl = useDraftPreviewUrl(file);
  const src = previewUrl ?? existing?.previewUrl;
  const mediaType = previewUrl
    ? file?.type.startsWith("video/") ? "video" : "image"
    : existing?.mediaType;
  const [dimensions, setDimensions] = useState<{ src: string; width: number; height: number } | null>(null);
  const [details, setDetails] = useState<{ src: string; text: string } | null>(null);
  const fileName = file ? file.name : existing?.fileName;
  const byteSize = file ? file.size : existing?.byteSize;
  const facts = fileName !== undefined && byteSize !== undefined
    ? [formatBytes(byteSize), ...(details && details.src === src ? [details.text] : [])].join("・")
    : null;
  const ratioMismatch = Boolean(
    guidance &&
      dimensions &&
      dimensions.src === src &&
      dimensions.width > 0 &&
      dimensions.height > 0 &&
      dimensions.width * guidance.height !== dimensions.height * guidance.width,
  );
  return (
    <div className="media-preview">
      <div className={`media-frame${linked ? " media-frame--linked" : ""}`}>
        <MediaPreview src={src} mediaType={mediaType} onDimensions={src ? (width, height) => setDimensions({ src, width, height }) : undefined} onDetails={src ? (text) => setDetails({ src, text }) : undefined} />
      </div>
      {ratioMismatch && guidance && (
        <p className="media-preview__warn" role="status">
          <Warning size={16} aria-hidden="true" />
          <span>推奨比率と不一致（推奨: {formatGuidanceText(guidance)}）</span>
        </p>
      )}
      {(facts || children) && (
        <div className="media-preview__meta">
          {facts && <p className="media-preview__facts"><span title={fileName}>{fileName}</span><span>{facts}</span></p>}
          {children}
        </div>
      )}
    </div>
  );
}
