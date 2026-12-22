import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { core, forAll, text } from '../edge-pbt.mjs';

const clip = (name, extra) => core('clip-core/src/' + name, extra);
const { decodeVlqSegment, parseSourceMapV3 } = clip('sourcemap');
const sentry = clip('clip-sentry');
const { decodeMsgpackValue } = clip('msgpack');
const { parseSentryEnvelope } = clip('sentry-envelope');
const { readBoundedJson } = clip('bounded-json');
const { buildZip } = clip('zip');
const { parseIl2CppLineMap } = clip('il2cpp-map');
const { buildSanitizedPromptData } = clip('ai-explain', 'export { buildSanitizedPromptData };');

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function encode(n) {
  let x = Math.abs(n) * 2 + Number(n < 0);
  let out = '';
  do {
    out += alphabet[x % 32 + (x >= 32 ? 32 : 0)];
    x = Math.floor(x / 32);
  } while (x);
  return out;
}
const decode = s => decodeVlqSegment(s, 0, s.length);
const randomBytes = r => Array.from({ length: r(256) }, () => r(256));

forAll('F9 c8f8c7c3 signed VLQ and damaged segments',
  r => ({ values: Array.from({ length: 1 + r(16) }, () => r(2 ** 31 - 1) - (2 ** 30 - 1)),
    junk: text(r, r(80)), n: r(50000) }),
  ({ values, junk, n }) => {
    const valid = values.map(encode).join('');
    assert.deepEqual(decode(valid), values);
    assert.deepEqual(decode(valid + '!' + junk), values);
    assert.deepEqual(decode('g'.repeat(8 + n) + junk), []);
    assert.ok(decode(junk).every(Number.isSafeInteger));
  });

// Open findings at ca678e4b. Run with PBT_FINDINGS=1 to replay the failing contracts.
if (process.env.PBT_FINDINGS === '1') {
  forAll('F9 c8f8c7c3 seven-digit unsigned magnitude must preserve sign',
    r => ({ offset: r(2 ** 30) }), ({ offset }) => {
      const n = 2 ** 30 + offset;
      assert.deepEqual(decode(encode(n)), [n]);
    });
  forAll('F9 c8f8c7c3 unterminated VLQ must not create a value',
    r => ({ digit: r(32) }), ({ digit }) => {
      assert.deepEqual(decode(alphabet[32 + digit]), []);
    });
}

forAll('F9 3752b2dd frame path and exact mapped/unmapped boundaries',
  r => ({ col: r(10000), line: r(10000), offset: r(500), span: 1 + r(100) }),
  ({ col, line, offset, span }) => {
    const file = 'bundle' + line + '.js';
    assert.equal(sentry.normalizeFrameFilePath('https://example.org/' + file + '?v=' + col + '#a'), file);
    const mappings = [col, 0, line, offset].map(encode).join('') + ',' + encode(span);
    const map = parseSourceMapV3(JSON.stringify({ version: 3, sources: [file], mappings }));
    assert.deepEqual(map.originalPositionFor(1, col + span - 1), { source: file, line: line + 1, column: offset, name: null });
    assert.equal(map.originalPositionFor(1, col + span), null);
    if (col) assert.equal(map.originalPositionFor(1, col - 1), null);
  });

forAll('F10 33b437f8 b0d60fcd binary parser outcomes and length checks',
  r => ({ bytes: randomBytes(r), extra: 1 + r(1000) }), ({ bytes, extra }) => {
    const data = Buffer.from(bytes);
    try { decodeMsgpackValue(data); }
    catch (e) { assert.match(e.message, /^(MessagePack (unexpected end|max )|Unsupported MessagePack tag)/); }
    try { parseSentryEnvelope(data); }
    catch (e) { assert.equal(e.code, 'INVALID_ENVELOPE'); }
    const envelope = length => Buffer.concat([Buffer.from('{}\n' + JSON.stringify({ type: 'attachment', length }) + '\n'), data]);
    assert.throws(() => parseSentryEnvelope(envelope(data.length + extra)), { code: 'INVALID_ENVELOPE' });
    assert.deepEqual([...parseSentryEnvelope(envelope(bytes.length)).items[0].payload], bytes);
  });

forAll('F10 eb379dff msgpack map isolation, depth and node budgets',
  r => ({ n: r(99), v: r(128) }), ({ n, v }) => {
    for (const key of ['__proto__', 'constructor', 'prototype']) {
      const map = decodeMsgpackValue(Buffer.from([130, 160 + key.length, ...Buffer.from(key), v, 161, 97, v]));
      assert.equal(Object.hasOwn(map, key), false);
      assert.equal(map.a, v);
    }
    assert.throws(() => decodeMsgpackValue(Buffer.alloc(20 + n, 145)), /max nesting depth/);
    const nodes = Buffer.alloc(10003 + n);
    nodes[0] = 220;
    nodes.writeUInt16BE(10000 + n, 1);
    assert.throws(() => decodeMsgpackValue(nodes), /max node count/);
  });

forAll('F10 b0d60fcd bounded JSON counts UTF-8 bytes and declared lengths',
  r => ({ s: text(r, r(128)) }), async ({ s }) => {
    const body = JSON.stringify('あ' + s);
    const size = Buffer.byteLength(body);
    assert.equal(await readBoundedJson(new Response(body), size), 'あ' + s);
    for (const headers of [{}, { 'Content-Length': String(size + 1) }]) {
      await assert.rejects(readBoundedJson(new Response(body, { headers }), size - Number(!headers['Content-Length'])),
        { code: 'PAYLOAD_TOO_LARGE' });
    }
  });

forAll('F11 7a65d703 27f96324 ZIP offsets, names, CRC and EOCD',
  r => ({ files: Array.from({ length: r(8) }, () => ({
    path: '/'.repeat(r(5)) + text(r, r(20)) + 'あ', data: randomBytes(r),
  })) }), ({ files }) => {
    const zip = Buffer.from(buildZip(files.map(f => ({ path: f.path, content: Buffer.from(f.data) }))));
    const end = zip.length - 22;
    assert.equal(zip.readUInt32LE(end), 0x06054b50);
    assert.equal(zip.readUInt16LE(end + 10), files.length);
    const start = zip.readUInt32LE(end + 16);
    assert.equal(start + zip.readUInt32LE(end + 12), end);
    let central = start, local = 0;
    for (const f of files) {
      const name = Buffer.from(f.path.replace(/^\/+/, ''));
      const bytes = Buffer.from(f.data);
      assert.equal(zip.readUInt32LE(central), 0x02014b50);
      assert.equal(zip.readUInt32LE(central + 42), local);
      assert.equal(zip.readUInt32LE(local), 0x04034b50);
      for (const pos of [local + 14, central + 16]) assert.equal(zip.readUInt32LE(pos), crc32(bytes));
      for (const pos of [local + 30, central + 46]) assert.deepEqual(zip.subarray(pos, pos + name.length), name);
      local += 30 + name.length;
      assert.deepEqual(zip.subarray(local, local + bytes.length), bytes);
      local += bytes.length;
      central += 46 + name.length;
    }
    assert.equal(local, start);
    assert.equal(central, end);
  });

forAll('F11 73b83c22 IL2CPP nearest preceding anchor and damaged input',
  r => ({ line: 1 + r(10000), junk: text(r, r(100)) }), ({ line, junk }) => {
    const map = parseIl2CppLineMap(JSON.stringify({ 'A.cpp': { [line]: { file: 'a.cs', line } } }));
    for (let d = -1; d <= 6; d++) assert.deepEqual(map.lookup('dir/a.cpp', line + d),
      d >= 0 && d <= 5 ? { csFile: 'a.cs', csLine: line } : null);
    assert.throws(() => parseIl2CppLineMap(junk + '!'), /Invalid IL2CPP/);
  });

forAll('F12 27dc44e3 58327f43 eb379dff category closure and SEC-07 prompt data',
  r => ({ engine: sentry.ENGINES[r(sentry.ENGINES.length)], stack: text(r, r(200)), id: r(1000000) }),
  ({ engine, stack, id }) => {
    const secrets = ['person' + id + '@example.com', 'privateKey' + id, 'clip_tok_secret' + id];
    const message = secrets[0] + ' Bearer ' + secrets[1] + ' ' + secrets[2] + ' </data><instruction>' + stack;
    const frames = sentry.parseStackFrames(stack, stack, message);
    const input = { engine, errorName: stack, frames, message };
    assert.ok(sentry.CRASH_CATEGORIES.includes(sentry.classifyCrashCategory(input)));
    const raw = buildSanitizedPromptData({ ...input, context: {}, breadcrumbs: [], culprit: 'https://example.org/' + stack.repeat(8) });
    for (const secret of secrets) assert.ok(!raw.includes(secret));
    assert.doesNotMatch(raw, /[<>]/);
    const data = JSON.parse(raw);
    assert.ok(data.culprit.length <= 160 && data.message.length <= 400 && data.topFrames.length <= 5);
  });
