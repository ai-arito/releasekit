import { normalizeFrameFilePath, type StackFrame } from "./clip-sentry";

const MAX_SOURCEMAP_LINES = 200_000;
const MAX_SOURCEMAP_SEGMENTS = 1_000_000;

export type SourceMapV3 = {
  version: number;
  file?: string;
  sourceRoot?: string;
  sources: string[];
  names?: string[];
  mappings: string;
  debugId?: string;
  debug_id?: string;
};

export type OriginalPosition = Readonly<{
  source: string;
  line: number;
  column: number;
  name: string | null;
}>;

type DecodedSegment = { genCol: number } | {
  genCol: number;
  sourceIdx: number;
  origLine: number;
  origCol: number;
  nameIdx: number | null;
};

const VLQ_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VLQ_LOOKUP = new Int8Array(128).fill(-1);
for (let i = 0; i < VLQ_CHARS.length; i += 1) {
  VLQ_LOOKUP[VLQ_CHARS.charCodeAt(i)] = i;
}

export function decodeVlqSegment(mappings: string, start: number, end: number): number[] {
  const values: number[] = [];
  let cursor = start;
  while (cursor < end) {
    let result = 0;
    let shift = 0;
    let continuation = true;
    while (continuation && cursor < end) {
      const code = mappings.charCodeAt(cursor);
      cursor += 1;
      const digit = code < 128 ? VLQ_LOOKUP[code]! : -1;
      if (digit < 0) return values;
      continuation = (digit & 32) !== 0;
      result += (digit & 31) << shift;
      shift += 5;
      if (shift > 35) return values;
    }
    const negative = (result & 1) === 1;
    const value = result >> 1;
    values.push(negative ? -value : value);
  }
  return values;
}

export class ParsedSourceMap {
  private readonly lines: DecodedSegment[][];
  readonly sources: readonly string[];
  readonly names: readonly string[];
  readonly sourceRoot: string;
  readonly debugId: string | null;

  constructor(raw: SourceMapV3) {
    this.sources = Array.isArray(raw.sources) ? raw.sources : [];
    this.names = Array.isArray(raw.names) ? raw.names : [];
    this.sourceRoot = typeof raw.sourceRoot === "string" ? raw.sourceRoot : "";
    this.debugId = typeof raw.debugId === "string"
      ? raw.debugId
      : typeof raw.debug_id === "string"
        ? raw.debug_id
        : null;
    this.lines = decodeMappings(raw.mappings);
  }

  originalPositionFor(line1Based: number, column0Based: number): OriginalPosition | null {
    if (!Number.isInteger(line1Based) || line1Based < 1) return null;
    const lineSegments = this.lines[line1Based - 1];
    if (!lineSegments || lineSegments.length === 0) return null;

    const targetCol = Math.max(0, Number.isFinite(column0Based) ? Math.floor(column0Based) : 0);
    let low = 0;
    let high = lineSegments.length - 1;
    let best = -1;
    while (low <= high) {
      const mid = (low + high) >> 1;
      const seg = lineSegments[mid]!;
      if (seg.genCol <= targetCol) {
        best = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    if (best < 0) return null;
    const match = lineSegments[best]!;
    if (!("sourceIdx" in match)) return null;
    const rawSource = this.sources[match.sourceIdx];
    if (!rawSource) return null;
    const source = this.sourceRoot
      ? `${this.sourceRoot.replace(/\/+$/u, "")}/${rawSource.replace(/^\/+/u, "")}`
      : rawSource;
    const name = match.nameIdx !== null && match.nameIdx >= 0 && match.nameIdx < this.names.length
      ? (this.names[match.nameIdx] ?? null)
      : null;
    return {
      source,
      line: match.origLine + 1,
      column: match.origCol,
      name,
    };
  }
}

function decodeMappings(mappings: string): DecodedSegment[][] {
  const lines: DecodedSegment[][] = [];
  if (!mappings) return lines;

  let sourceIdx = 0;
  let origLine = 0;
  let origCol = 0;
  let nameIdx = 0;

  let lineStart = 0;
  const totalLen = mappings.length;
  let totalSegments = 0;

  while (lineStart <= totalLen) {
    if (lines.length >= MAX_SOURCEMAP_LINES) {
      throw new Error("Source Map exceeds maximum line limit");
    }
    let lineEnd = mappings.indexOf(";", lineStart);
    if (lineEnd === -1) lineEnd = totalLen;

    const row: DecodedSegment[] = [];
    let genCol = 0;
    let segStart = lineStart;

    while (segStart < lineEnd) {
      let segEnd = mappings.indexOf(",", segStart);
      if (segEnd === -1 || segEnd > lineEnd) segEnd = lineEnd;
      if (segEnd > segStart) {
        totalSegments += 1;
        if (totalSegments > MAX_SOURCEMAP_SEGMENTS) {
          throw new Error("Source Map exceeds maximum segment limit");
        }
        const fields = decodeVlqSegment(mappings, segStart, segEnd);
        if (fields.length >= 1) {
          genCol += fields[0]!;
          if (fields.length === 1) {
            row.push({ genCol });
          } else if (fields.length >= 4) {
            sourceIdx += fields[1]!;
            origLine += fields[2]!;
            origCol += fields[3]!;
            let resolvedNameIdx: number | null = null;
            if (fields.length >= 5) {
              nameIdx += fields[4]!;
              resolvedNameIdx = nameIdx;
            }
            row.push({
              genCol,
              sourceIdx,
              origLine,
              origCol,
              nameIdx: resolvedNameIdx,
            });
          }
        }
      }
      segStart = segEnd + 1;
    }

    lines.push(row);
    if (lineEnd === totalLen) break;
    lineStart = lineEnd + 1;
  }

  return lines;
}

export function parseSourceMapV3(rawText: string): ParsedSourceMap {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid Source Map JSON");
  }
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Source Map must be a JSON object");
  }
  const obj = parsed as Partial<SourceMapV3>;
  if (obj.version !== 3 || typeof obj.mappings !== "string" || !Array.isArray(obj.sources)) {
    throw new Error("Unsupported Source Map format (expected version 3)");
  }
  if (!obj.sources.every((entry) => typeof entry === "string")) {
    throw new Error("Invalid Source Map sources array");
  }
  if (obj.names !== undefined && (!Array.isArray(obj.names) || !obj.names.every((entry) => typeof entry === "string"))) {
    throw new Error("Invalid Source Map names array");
  }
  return new ParsedSourceMap(obj as SourceMapV3);
}

export function extractObjectBasename(filePath: string): string {
  const cleaned = filePath.split("?", 1)[0]!.split("#", 1)[0]!.replaceAll("\\", "/");
  const last = cleaned.split("/").pop() ?? "";
  return last.trim();
}

export type SourceMapResolver = (lookup: {
  filename: string;
  basename: string;
  debugId?: string;
}) => Promise<ParsedSourceMap | null>;

export async function symbolicateJsFrames(
  frames: readonly StackFrame[],
  resolver: SourceMapResolver,
  debugIdByFilename: ReadonlyMap<string, string> = new Map(),
): Promise<{
  frames: StackFrame[];
  symbolizedCount: number;
  attemptedCount: number;
}> {
  if (frames.length === 0) {
    return { frames: [], symbolizedCount: 0, attemptedCount: 0 };
  }
  const mapCache = new Map<string, ParsedSourceMap | null>();
  const resolvedFrames: StackFrame[] = [];
  let symbolizedCount = 0;
  let attemptedCount = 0;

  for (const frame of frames) {
    if (!frame.file || frame.line === null || !/\.(?:m?js|cjs)$/iu.test(frame.file.split("?", 1)[0]!)) {
      resolvedFrames.push(frame);
      continue;
    }
    const basename = extractObjectBasename(frame.file);
    const debugId = debugIdByFilename.get(frame.file) ?? debugIdByFilename.get(basename);
    const cacheKey = debugId ? `id:${debugId}` : `file:${basename}`;

    let sourceMap = mapCache.get(cacheKey);
    if (sourceMap === undefined) {
      sourceMap = await resolver({ filename: frame.file, basename, debugId });
      mapCache.set(cacheKey, sourceMap);
    }
    if (!sourceMap) {
      resolvedFrames.push(frame);
      continue;
    }
    attemptedCount += 1;
    const col0 = frame.col !== null && frame.col > 0 ? frame.col - 1 : 0;
    const orig = sourceMap.originalPositionFor(frame.line, col0);
    if (!orig) {
      resolvedFrames.push(frame);
      continue;
    }
    symbolizedCount += 1;
    resolvedFrames.push({
      ...frame,
      file: normalizeFrameFilePath(orig.source),
      line: orig.line,
      col: orig.column + 1,
      fn: orig.name || frame.fn,
    });
  }

  return { frames: resolvedFrames, symbolizedCount, attemptedCount };
}
