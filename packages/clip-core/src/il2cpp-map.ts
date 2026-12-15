import {
  isInAppFrameForEngine,
  normalizeFrameFilePath,
  type StackFrame,
} from "./clip-sentry";

export type Il2CppMappingEntry = Readonly<{
  csFile: string;
  csLine: number;
}>;

export class ParsedIl2CppLineMap {
  private readonly byCppFile = new Map<string, Map<number, Il2CppMappingEntry>>();

  constructor(entries: Map<string, Map<number, Il2CppMappingEntry>>) {
    this.byCppFile = entries;
  }

  get fileCount(): number {
    return this.byCppFile.size;
  }

  lookup(cppFilePath: string, cppLine: number): Il2CppMappingEntry | null {
    if (!cppFilePath || !Number.isInteger(cppLine) || cppLine < 1) return null;
    const base = extractBasenameLower(cppFilePath);
    const lineMap = this.byCppFile.get(base);
    if (!lineMap || lineMap.size === 0) return null;

    const exact = lineMap.get(cppLine);
    if (exact) return exact;

    // Fallback: IL2CPP line info occasionally lands 1..5 lines below the emitted C# anchor
    for (let delta = 1; delta <= 5; delta += 1) {
      const prev = lineMap.get(cppLine - delta);
      if (prev) return prev;
    }
    return null;
  }
}

const MAX_CPP_FILES = 5_000;
const MAX_LINE_ENTRIES = 500_000;

function extractBasenameLower(filePath: string): string {
  const cleaned = filePath.replaceAll("\\", "/").split("?", 1)[0]!.trim();
  const base = cleaned.split("/").pop() ?? cleaned;
  return base.toLowerCase();
}

export function parseIl2CppLineMap(rawText: string): ParsedIl2CppLineMap {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("Invalid IL2CPP LineNumberMappings JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("IL2CPP LineNumberMappings must be a JSON object");
  }

  const root = parsed as Record<string, unknown>;
  const container = (
    root.LineNumberMappings && typeof root.LineNumberMappings === "object" && !Array.isArray(root.LineNumberMappings)
      ? root.LineNumberMappings
      : root.cppToCs && typeof root.cppToCs === "object" && !Array.isArray(root.cppToCs)
        ? root.cppToCs
        : root
  ) as Record<string, unknown>;

  const byCppFile = new Map<string, Map<number, Il2CppMappingEntry>>();
  let totalEntries = 0;

  for (const [cppPath, inner] of Object.entries(container)) {
    if (byCppFile.size >= MAX_CPP_FILES) break;
    if (!inner || typeof inner !== "object" || Array.isArray(inner)) continue;

    const cppKey = extractBasenameLower(cppPath);
    if (!cppKey) continue;
    let lineMap = byCppFile.get(cppKey);
    if (!lineMap) {
      lineMap = new Map<number, Il2CppMappingEntry>();
      byCppFile.set(cppKey, lineMap);
    }

    for (const [k, v] of Object.entries(inner as Record<string, unknown>)) {
      if (totalEntries >= MAX_LINE_ENTRIES) break;

      if (v && typeof v === "object" && !Array.isArray(v)) {
        const vObj = v as Record<string, unknown>;
        if (typeof vObj.file === "string" && typeof vObj.line === "number" && Number.isFinite(vObj.line)) {
          const cppLineNum = Number(k);
          if (Number.isInteger(cppLineNum) && cppLineNum > 0) {
            lineMap.set(cppLineNum, {
              csFile: normalizeFrameFilePath(vObj.file),
              csLine: Math.trunc(vObj.line),
            });
            totalEntries += 1;
          }
        } else {
          const csFile = normalizeFrameFilePath(k);
          for (const [cppLineStr, csLineVal] of Object.entries(vObj)) {
            if (totalEntries >= MAX_LINE_ENTRIES) break;
            const cppLineNum = Number(cppLineStr);
            const csLineNum = typeof csLineVal === "number" ? csLineVal : Number(csLineVal);
            if (Number.isInteger(cppLineNum) && cppLineNum > 0 && Number.isInteger(csLineNum) && csLineNum > 0) {
              lineMap.set(cppLineNum, { csFile, csLine: csLineNum });
              totalEntries += 1;
            }
          }
        }
      }
    }
  }

  if (totalEntries === 0) {
    throw new Error("IL2CPP LineNumberMappings contains no valid line mappings");
  }
  return new ParsedIl2CppLineMap(byCppFile);
}

export function applyIl2CppReverseMapping(
  frames: readonly StackFrame[],
  map: ParsedIl2CppLineMap,
): { frames: StackFrame[]; mappedCount: number } {
  let mappedCount = 0;
  const out = frames.map((frame) => {
    if (!frame.file || frame.line === null) return frame;
    const hit = map.lookup(frame.file, frame.line);
    if (!hit) return frame;
    mappedCount += 1;
    const raw = frame.fn
      ? `at ${frame.fn} (${hit.csFile}:${hit.csLine})`
      : `at ${hit.csFile}:${hit.csLine}`;
    return {
      ...frame,
      file: hit.csFile,
      line: hit.csLine,
      col: null,
      raw,
      inApp: isInAppFrameForEngine("unity", hit.csFile, frame.fn),
    };
  });
  return { frames: out, mappedCount };
}
