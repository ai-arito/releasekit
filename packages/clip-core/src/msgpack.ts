const MAX_DEPTH = 16;
const MAX_TOTAL_NODES = 10_000;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

type DecodeState = {
  bytes: Uint8Array;
  view: DataView;
  offset: number;
  nodes: number;
};

function ensureRemaining(state: DecodeState, needed: number): void {
  if (needed < 0 || needed > state.bytes.byteLength - state.offset) {
    throw new Error("MessagePack unexpected end of input");
  }
}

function take(state: DecodeState, size: number): number {
  ensureRemaining(state, size);
  const start = state.offset;
  state.offset += size;
  return start;
}

function readUint8(state: DecodeState): number {
  return state.view.getUint8(take(state, 1));
}

function readUint16(state: DecodeState): number {
  return state.view.getUint16(take(state, 2));
}

function readUint32(state: DecodeState): number {
  return state.view.getUint32(take(state, 4));
}

function readStr(state: DecodeState, len: number): string {
  const start = take(state, len);
  return utf8Decoder.decode(state.bytes.subarray(start, start + len));
}

function readBin(state: DecodeState, len: number): Uint8Array {
  const start = take(state, len);
  return state.bytes.slice(start, start + len);
}

function skipExt(state: DecodeState, len: number): null {
  take(state, 1 + len);
  return null;
}

function readArray(state: DecodeState, len: number, depth: number): unknown[] {
  ensureRemaining(state, len);
  const out: unknown[] = [];
  for (let i = 0; i < len; i += 1) {
    out.push(readValue(state, depth + 1));
  }
  return out;
}

function readMap(state: DecodeState, len: number, depth: number): Record<string, unknown> {
  ensureRemaining(state, len * 2);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < len; i += 1) {
    const rawKey = readValue(state, depth + 1);
    const val = readValue(state, depth + 1);
    const key = typeof rawKey === "string" ? rawKey : String(rawKey);
    if (key && !FORBIDDEN_KEYS.has(key)) {
      out[key] = val;
    }
  }
  return out;
}

function readValue(state: DecodeState, depth: number): unknown {
  if (depth > MAX_DEPTH) {
    throw new Error("MessagePack max nesting depth exceeded");
  }
  state.nodes += 1;
  if (state.nodes > MAX_TOTAL_NODES) {
    throw new Error("MessagePack max node count exceeded");
  }

  const b = readUint8(state);
  if (b <= 0x7f) return b;
  if (b <= 0x8f) return readMap(state, b & 0x0f, depth);
  if (b <= 0x9f) return readArray(state, b & 0x0f, depth);
  if (b <= 0xbf) return readStr(state, b & 0x1f);
  if (b >= 0xe0) return b - 256;

  switch (b) {
    case 0xc0:
      return null;
    case 0xc2:
      return false;
    case 0xc3:
      return true;
    case 0xc4:
      return readBin(state, readUint8(state));
    case 0xc5:
      return readBin(state, readUint16(state));
    case 0xc6:
      return readBin(state, readUint32(state));
    case 0xc7:
      return skipExt(state, readUint8(state));
    case 0xc8:
      return skipExt(state, readUint16(state));
    case 0xc9:
      return skipExt(state, readUint32(state));
    case 0xca:
      return state.view.getFloat32(take(state, 4));
    case 0xcb:
      return state.view.getFloat64(take(state, 8));
    case 0xcc:
      return readUint8(state);
    case 0xcd:
      return readUint16(state);
    case 0xce:
      return readUint32(state);
    case 0xcf:
      return Number(state.view.getBigUint64(take(state, 8)));
    case 0xd0:
      return state.view.getInt8(take(state, 1));
    case 0xd1:
      return state.view.getInt16(take(state, 2));
    case 0xd2:
      return state.view.getInt32(take(state, 4));
    case 0xd3:
      return Number(state.view.getBigInt64(take(state, 8)));
    case 0xd4:
      return skipExt(state, 1);
    case 0xd5:
      return skipExt(state, 2);
    case 0xd6:
      return skipExt(state, 4);
    case 0xd7:
      return skipExt(state, 8);
    case 0xd8:
      return skipExt(state, 16);
    case 0xd9:
      return readStr(state, readUint8(state));
    case 0xda:
      return readStr(state, readUint16(state));
    case 0xdb:
      return readStr(state, readUint32(state));
    case 0xdc:
      return readArray(state, readUint16(state), depth);
    case 0xdd:
      return readArray(state, readUint32(state), depth);
    case 0xde:
      return readMap(state, readUint16(state), depth);
    case 0xdf:
      return readMap(state, readUint32(state), depth);
    default:
      throw new Error(`Unsupported MessagePack tag: 0x${b.toString(16)}`);
  }
}

function decodeState(bytes: Uint8Array): DecodeState {
  return {
    bytes,
    view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    offset: 0,
    nodes: 0,
  };
}

export function decodeMsgpackValue(bytes: Uint8Array): unknown {
  const state = decodeState(bytes);
  return readValue(state, 0);
}

export function decodeMsgpackSequence(bytes: Uint8Array, maxObjects = 200): unknown[] {
  const state = decodeState(bytes);
  const out: unknown[] = [];
  while (state.offset < bytes.byteLength && out.length < maxObjects) {
    try {
      out.push(readValue(state, 0));
    } catch {
      // Crashpad ring-buffer files can have a partially written trailing breadcrumb
      break;
    }
  }
  return out;
}
