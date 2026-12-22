import { inflateRawSync, inflateSync } from 'node:zlib';

type ParsedSentryEnvelopeItem = {
  header: { type?: string; length?: number };
  payload: Buffer;
};

export function parseSentryEnvelope(envelope: Buffer): ParsedSentryEnvelopeItem[] {
  const firstLineEnd = envelope.indexOf(0x0a);
  if (firstLineEnd === -1) return [];
  let offset = firstLineEnd + 1;
  const items: ParsedSentryEnvelopeItem[] = [];
  while (offset < envelope.length) {
    const headerEnd = envelope.indexOf(0x0a, offset);
    if (headerEnd === -1) break;
    const headerLine = envelope.subarray(offset, headerEnd).toString('utf8').trim();
    offset = headerEnd + 1;
    if (!headerLine) continue;
    const header = JSON.parse(headerLine) as { type?: string; length?: number };
    let payload: Buffer;
    if (typeof header.length === 'number') {
      payload = envelope.subarray(offset, offset + header.length);
      offset += header.length;
      if (envelope[offset] === 0x0a) offset += 1;
    } else {
      const payloadEnd = envelope.indexOf(0x0a, offset);
      if (payloadEnd === -1) {
        payload = envelope.subarray(offset);
        offset = envelope.length;
      } else {
        payload = envelope.subarray(offset, payloadEnd);
        offset = payloadEnd + 1;
      }
    }
    items.push({ header, payload });
  }
  return items;
}

export function decodeReplayRecordingEvents(payload: Buffer): Array<Record<string, unknown>> {
  const newlineIndex = payload.indexOf(0x0a);
  const body = newlineIndex === -1 ? payload : payload.subarray(newlineIndex + 1);
  if (body.length === 0) return [];
  let jsonText: string;
  if (body[0] === 0x5b) {
    jsonText = body.toString('utf8');
  } else {
    try {
      jsonText = inflateSync(body).toString('utf8');
    } catch {
      jsonText = inflateRawSync(body).toString('utf8');
    }
  }
  return JSON.parse(jsonText) as Array<Record<string, unknown>>;
}
