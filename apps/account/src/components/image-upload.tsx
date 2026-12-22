import { Spinner } from '@service-arito/ui';
import { ImageSquare, MagnifyingGlassMinus, MagnifyingGlassPlus } from "@phosphor-icons/react";
import { lazy, Suspense, useEffect, useId, useState, type ChangeEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Area, Point } from "react-easy-crop";
import "react-easy-crop/react-easy-crop.css";
import {
  IMAGE_FILE_ACCEPT,
  IMAGE_INPUT_CONTENT_TYPES,
  IMAGE_INPUT_MAX_BYTES,
  IMAGE_OUTPUT_CONTENT_TYPE,
  IMAGE_OUTPUT_MAX_BYTES,
  IMAGE_OUTPUT_MAX_DIMENSION,
} from "../../shared/media";
import { Button, Modal, Notice } from "./ui";

const Cropper = lazy(() => import("react-easy-crop"));

type ImageUploadProps = {
  children?: ReactNode;
  disabled?: boolean;
  onError: (message: string) => void;
  onCrop: (image: Blob) => void;
};

export function useStagedImage() {
  const [image, setImage] = useState<Blob | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!image) { setPreviewUrl(null); return; }
    const url = URL.createObjectURL(image);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [image]);
  return { image, previewUrl: image ? previewUrl : null, stage: setImage, clear: () => setImage(null) };
}

const INITIAL_CROP: Point = { x: 0, y: 0 };
const HEIC_EXTENSIONS = [".heic", ".heif"];
const ENCODE_QUALITIES = [0.84, 0.76, 0.68, 0.6, 0.52, 0.44];

export function ImageUpload({ children, disabled = false, onError, onCrop }: ImageUploadProps) {
  const zoomId = useId();
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  const [crop, setCrop] = useState<Point>(INITIAL_CROP);
  const [zoom, setZoom] = useState(1);
  const [croppedArea, setCroppedArea] = useState<Area | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [dialogError, setDialogError] = useState<string | null>(null);

  useEffect(() => () => {
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
  }, [sourceUrl]);

  function resetDialog() {
    setSourceUrl(null);
    setCrop(INITIAL_CROP);
    setZoom(1);
    setCroppedArea(null);
    setDialogError(null);
  }

  function close() {
    resetDialog();
  }

  async function selectImage(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > IMAGE_INPUT_MAX_BYTES) {
      onError("画像は10MB以下にしてください。");
      return;
    }
    if (!isSupportedImage(file)) {
      onError("JPEG、PNG、WebP、HEIC画像を選択してください。");
      return;
    }

    setPreparing(true);
    setDialogError(null);
    try {
      const displayBlob = isHeic(file) ? await decodeHeic(file) : file;
      setCrop(INITIAL_CROP);
      setZoom(1);
      setCroppedArea(null);
      setSourceUrl(URL.createObjectURL(displayBlob));
    } catch {
      onError("画像を読み込めませんでした。別の画像を選択してください。");
    } finally {
      setPreparing(false);
    }
  }

  async function confirmCrop() {
    if (!sourceUrl || !croppedArea) return;
    setSubmitting(true);
    setDialogError(null);
    try {
      const image = await cropAndEncode(sourceUrl, croppedArea);
      onCrop(image);
      setSubmitting(false);
      resetDialog();
    } catch (error) {
      const message = error instanceof Error ? error.message : "画像を処理できませんでした。";
      setDialogError(message);
    } finally {
      setSubmitting(false);
    }
  }

  const unavailable = disabled || preparing || submitting;
  return (
    <>
      <label className={`btn btn--secondary btn--sm image-upload${unavailable ? " is-disabled" : ""}`}>
        {preparing
          ? <><Spinner className="spinner" aria-hidden="true" />画像を準備中</>
          : children ?? <><ImageSquare size={16} aria-hidden="true" />画像を選択</>}
        <input
          className="vh"
          type="file"
          accept={IMAGE_FILE_ACCEPT}
          disabled={unavailable}
          onChange={(event) => void selectImage(event)}
        />
      </label>
      {sourceUrl && createPortal(
        <Modal
          open
          title="画像を切り抜く"
          onClose={close}
          footer={<>
            <Button variant="secondary" disabled={submitting} onClick={close}>キャンセル</Button>
            <Button busy={submitting} disabled={!croppedArea} onClick={() => void confirmCrop()}>この範囲を使用</Button>
          </>}
        >
          {dialogError && <Notice announce tone="danger">{dialogError}</Notice>}
          <div className="image-crop-stage">
            <Suspense fallback={null}>
              <Cropper
                image={sourceUrl}
                crop={crop}
                zoom={zoom}
                aspect={1}
                cropShape="rect"
                objectFit="cover"
                roundCropAreaPixels
                disableAutomaticStylesInjection
                keyboardStep={4}
                onCropChange={setCrop}
                onZoomChange={setZoom}
                onCropComplete={(_area, pixels) => setCroppedArea(pixels)}
                mediaProps={{ alt: "切り抜く画像" }}
                cropperProps={{
                  "aria-label": "画像の切り抜き位置。矢印キーでも移動できます。",
                }}
              />
            </Suspense>
          </div>
          <div className="image-crop-zoom">
            <MagnifyingGlassMinus size={18} aria-hidden="true" />
            <label htmlFor={zoomId}>拡大率</label>
            <input
              id={zoomId}
              type="range"
              min={1}
              max={3}
              step={0.01}
              value={zoom}
              disabled={submitting}
              onChange={(event) => setZoom(Number(event.target.value))}
            />
            <MagnifyingGlassPlus size={18} aria-hidden="true" />
          </div>
        </Modal>,
        document.body,
      )}
    </>
  );
}

function isSupportedImage(file: File): boolean {
  const contentType = file.type.toLowerCase();
  if ((IMAGE_INPUT_CONTENT_TYPES as readonly string[]).includes(contentType)) return true;
  const name = file.name.toLowerCase();
  return [".jpg", ".jpeg", ".png", ".webp", ...HEIC_EXTENSIONS].some((extension) => name.endsWith(extension));
}

function isHeic(file: File): boolean {
  const contentType = file.type.toLowerCase();
  return contentType === "image/heic"
    || contentType === "image/heif"
    || HEIC_EXTENSIONS.some((extension) => file.name.toLowerCase().endsWith(extension));
}

async function decodeHeic(file: File): Promise<Blob> {
  const { decode } = await import("@discourse/heic");
  const imageData = await decode(await file.arrayBuffer());
  const canvas = document.createElement("canvas");
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("画像を処理できませんでした。");
  context.putImageData(imageData, 0, 0);
  return canvasToBlob(canvas, "image/png");
}

async function cropAndEncode(sourceUrl: string, area: Area): Promise<Blob> {
  const image = await loadImage(sourceUrl);
  const outputSize = Math.max(1, Math.min(
    IMAGE_OUTPUT_MAX_DIMENSION,
    Math.floor(area.width),
    Math.floor(area.height),
  ));
  const canvas = document.createElement("canvas");
  canvas.width = outputSize;
  canvas.height = outputSize;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("画像を処理できませんでした。");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(
    image,
    area.x,
    area.y,
    area.width,
    area.height,
    0,
    0,
    outputSize,
    outputSize,
  );

  for (const quality of ENCODE_QUALITIES) {
    const blob = await canvasToBlob(canvas, IMAGE_OUTPUT_CONTENT_TYPE, quality);
    if (blob.size <= IMAGE_OUTPUT_MAX_BYTES) return blob;
  }
  throw new Error("画像を250KB以下に圧縮できませんでした。別の画像を選択してください。");
}

function loadImage(sourceUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("画像を読み込めませんでした。"));
    image.src = sourceUrl;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("画像を処理できませんでした。"));
    }, type, quality);
  });
}
