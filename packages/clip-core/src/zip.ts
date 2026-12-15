const encoder = new TextEncoder();

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export type ZipEntryInput = Readonly<{
  path: string;
  content: string | Uint8Array;
}>;

const PKZIP_LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
const PKZIP_CENTRAL_DIR_HEADER_SIGNATURE = 0x02014b50;
const PKZIP_EOCD_SIGNATURE = 0x06054b50;
const PKZIP_VERSION_20 = 20;
const PKZIP_FLAG_UTF8 = 0x0800;
const PKZIP_COMPRESSION_STORE = 0;
const PKZIP_DEFAULT_DOS_TIME = 0;
const PKZIP_DEFAULT_DOS_DATE = 0x5421;
const PKZIP_LOCAL_HEADER_FIXED_BYTES = 30;
const PKZIP_CENTRAL_HEADER_FIXED_BYTES = 46;
const PKZIP_EOCD_BYTES = 22;

export function buildZip(entries: readonly ZipEntryInput[]): Uint8Array<ArrayBuffer> {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.path.replace(/^\/+/u, ""));
    const dataBytes = typeof entry.content === "string" ? encoder.encode(entry.content) : entry.content;
    const crc = crc32(dataBytes);

    const localHeader = new Uint8Array(PKZIP_LOCAL_HEADER_FIXED_BYTES + nameBytes.length);
    const localView = new DataView(localHeader.buffer);
    localView.setUint32(0, PKZIP_LOCAL_FILE_HEADER_SIGNATURE, true);
    localView.setUint16(4, PKZIP_VERSION_20, true);
    localView.setUint16(6, PKZIP_FLAG_UTF8, true);
    localView.setUint16(8, PKZIP_COMPRESSION_STORE, true);
    localView.setUint16(10, PKZIP_DEFAULT_DOS_TIME, true);
    localView.setUint16(12, PKZIP_DEFAULT_DOS_DATE, true);
    localView.setUint32(14, crc, true);
    localView.setUint32(18, dataBytes.length, true);
    localView.setUint32(22, dataBytes.length, true);
    localView.setUint16(26, nameBytes.length, true);
    localView.setUint16(28, 0, true);
    localHeader.set(nameBytes, PKZIP_LOCAL_HEADER_FIXED_BYTES);

    localParts.push(localHeader, dataBytes);

    const centralHeader = new Uint8Array(PKZIP_CENTRAL_HEADER_FIXED_BYTES + nameBytes.length);
    const centralView = new DataView(centralHeader.buffer);
    centralView.setUint32(0, PKZIP_CENTRAL_DIR_HEADER_SIGNATURE, true);
    centralView.setUint16(4, PKZIP_VERSION_20, true);
    centralView.setUint16(6, PKZIP_VERSION_20, true);
    centralView.setUint16(8, PKZIP_FLAG_UTF8, true);
    centralView.setUint16(10, PKZIP_COMPRESSION_STORE, true);
    centralView.setUint16(12, PKZIP_DEFAULT_DOS_TIME, true);
    centralView.setUint16(14, PKZIP_DEFAULT_DOS_DATE, true);
    centralView.setUint32(16, crc, true);
    centralView.setUint32(20, dataBytes.length, true);
    centralView.setUint32(24, dataBytes.length, true);
    centralView.setUint16(28, nameBytes.length, true);
    centralView.setUint16(30, 0, true);
    centralView.setUint16(32, 0, true);
    centralView.setUint16(34, 0, true);
    centralView.setUint16(36, 0, true);
    centralView.setUint32(38, 0, true);
    centralView.setUint32(42, offset, true);
    centralHeader.set(nameBytes, PKZIP_CENTRAL_HEADER_FIXED_BYTES);

    centralParts.push(centralHeader);
    offset += localHeader.length + dataBytes.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const eocd = new Uint8Array(PKZIP_EOCD_BYTES);
  const eocdView = new DataView(eocd.buffer);
  eocdView.setUint32(0, PKZIP_EOCD_SIGNATURE, true);
  eocdView.setUint16(4, 0, true);
  eocdView.setUint16(6, 0, true);
  eocdView.setUint16(8, entries.length, true);
  eocdView.setUint16(10, entries.length, true);
  eocdView.setUint32(12, centralSize, true);
  eocdView.setUint32(16, offset, true);
  eocdView.setUint16(20, 0, true);

  const totalSize = offset + centralSize + eocd.length;
  const output = new Uint8Array(new ArrayBuffer(totalSize));
  let cursor = 0;
  for (const part of localParts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  for (const part of centralParts) {
    output.set(part, cursor);
    cursor += part.length;
  }
  output.set(eocd, cursor);
  return output;
}
