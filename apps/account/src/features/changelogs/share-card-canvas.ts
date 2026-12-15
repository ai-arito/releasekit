export type ShareTheme = "dark" | "light";

export type ShareCardData = {
  work: string;
  circle: string;
  version: string;
  updateType?: string | null;
  publishedAt: number | null;
  title?: string | null;
  content: string;
  locale: string;
  publicUrl: string | null;
};

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function palette(theme: ShareTheme) {
  const swatch = document.createElement("span");
  swatch.style.cssText = "display:none;color:var(--ink);background:var(--bg);border-color:var(--line);outline-color:var(--ink-2)";
  swatch.dataset.astryxTheme = "neutral";
  swatch.dataset.astryxMedia = theme;
  document.body.appendChild(swatch);
  const { color, backgroundColor, borderTopColor, outlineColor } = getComputedStyle(swatch);
  swatch.remove();
  return { ink: color, bg: backgroundColor, line: borderTopColor, secondary: outlineColor };
}

function lines(ctx: CanvasRenderingContext2D, text: string, width: number, limit: number) {
  const result: string[] = [];
  let line = "";
  for (const { segment } of graphemes.segment(text.replace(/\r\n?/g, "\n").trim())) {
    if (segment !== "\n" && ctx.measureText(line + segment).width <= width) {
      line += segment;
      continue;
    }
    if (result.length + 1 === limit) {
      const chars = Array.from(graphemes.segment(line), part => part.segment);
      while (chars.length && ctx.measureText(chars.join("") + "…").width > width) chars.pop();
      result.push(chars.join("").trimEnd() + "…");
      return result;
    }
    const space = line.lastIndexOf(" ");
    const split = segment !== "\n" && space > line.length / 2 && /[a-z0-9]/i.test(segment) ? space : line.length;
    result.push(line.slice(0, split).trimEnd());
    line = segment === "\n" ? "" : (line.slice(split) + segment).trimStart();
  }
  result.push(line);
  return result;
}

export function renderShareCardToCanvas(canvas: HTMLCanvasElement, data: ShareCardData, theme: ShareTheme) {
  canvas.width = 1200;
  canvas.height = 630;
  canvas.lang = data.locale;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("画像を作成できませんでした。");
  const colors = palette(theme);
  ctx.fillStyle = colors.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.textBaseline = "middle";
  const font = (weight: number, size: number) => {
    ctx.font = `${weight} ${size}px system-ui, sans-serif`;
  };
  const single = (text: string, x: number, y: number, width: number) => {
    const [value] = lines(ctx, text, width, 1);
    if (value) ctx.fillText(value, x, y);
  };

  ctx.fillStyle = colors.ink;
  for (let i = 0; i < 3; i++) {
    ctx.beginPath();
    ctx.roundRect(68 + i * 13, 53 + (2 - i) * 8, 9, 18 + i * 8, 4);
    ctx.fill();
  }
  font(700, 30);
  single(data.work, 124, 70, 650);
  ctx.fillStyle = colors.secondary;
  font(500, 25);
  ctx.textAlign = "right";
  single(data.circle, 1132, 70, 330);
  ctx.textAlign = "left";
  ctx.fillStyle = colors.line;
  ctx.fillRect(68, 119, 1064, 2);
  ctx.fillRect(68, 515, 1064, 2);

  ctx.fillStyle = colors.ink;
  font(750, 85);
  single(data.version, 64, 205, data.updateType ? 720 : 1064);
  if (data.updateType) {
    font(650, 25);
    const width = Math.min(310, ctx.measureText(data.updateType).width + 48);
    ctx.beginPath();
    ctx.roundRect(1132 - width, 177, width, 56, 28);
    ctx.fill();
    ctx.fillStyle = colors.bg;
    single(data.updateType, 1156 - width, 205, width - 48);
  }
  if (data.title) {
    ctx.fillStyle = colors.ink;
    font(700, 42);
    single(data.title, 68, 295, 1064);
  }

  font(450, 34);
  ctx.fillStyle = colors.ink;
  const body = lines(ctx, data.content, 1064, data.title ? 3 : 4);
  body.forEach((line, i) => ctx.fillText(line, 68, (data.title ? 363 : 304) + i * 52));

  font(550, 26);
  if (data.publicUrl) {
    const url = new URL(data.publicUrl);
    single(url.host + url.pathname, 68, 568, data.publishedAt === null ? 1064 : 805);
  }
  if (data.publishedAt !== null) {
    ctx.fillStyle = colors.secondary;
    ctx.textAlign = "right";
    const date = new Intl.DateTimeFormat("en-CA", {
      year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Tokyo",
    }).format(data.publishedAt);
    ctx.fillText(date, 1132, 568);
  }
}

export function renderShareCardPngBlob(data: ShareCardData, theme: ShareTheme): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    renderShareCardToCanvas(canvas, data, theme);
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("PNG を作成できませんでした。")), "image/png");
  });
}
