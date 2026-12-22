import { readFileSync } from 'node:fs';
import { decodeImage } from '../../worker/core/media';
import { expect, test } from './support/fixtures';

const png = readFileSync('public/favicon.png');
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
const heic = Buffer.from('00000010667479706865696300000000', 'hex');
const avatar = '/api/v1/account/me/avatar';

test('media magic bytes reject disguised uploads without replacing any of the three images', async ({ page, account }) => {
  const circle = '/api/v1/circles/' + account.circleId;
  const put = (path: string, data: Buffer, contentType = 'image/png') => page.request.put(path, {
    data, headers: { Origin: new URL(page.url()).origin, 'Content-Type': contentType },
  });
  for (const path of [avatar, circle + '/icon', circle + '/works/' + account.workId + '/icon']) {
    expect((await put(path, png)).status()).toBe(200);
    const rejected = await put(path, svg);
    expect(rejected.status()).toBe(422);
    expect(await rejected.json()).toMatchObject({ error: { code: 'INVALID_IMAGE_TYPE' } });
    const previous = await page.request.get(path);
    expect(previous.status()).toBe(200);
    expect(await previous.body()).toEqual(png);
  }

  const [jpeg, webp] = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    return [canvas.toDataURL('image/jpeg'), canvas.toDataURL('image/webp')] as const;
  });
  const fromUrl = (url: string) => Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  for (const invalid of [fromUrl(jpeg), Buffer.alloc(0), png.subarray(0, 7)]) {
    const response = await put(avatar, invalid);
    expect(response.status()).toBe(422);
    expect(await response.json()).toMatchObject({ error: { code: 'INVALID_IMAGE_TYPE' } });
  }
  for (const [type, data] of [
    ['image/jpeg', fromUrl(jpeg)], ['image/webp', fromUrl(webp)], ['image/heic', heic], ['image/heif', heic],
  ] as const) {
    expect((await put(avatar, data, type)).status()).toBe(200);
    const saved = await page.request.get(avatar);
    expect(saved.status()).toBe(200);
    expect(saved.headers()['content-type']).toBe(type);
    expect(await saved.body()).toEqual(data);
  }
});

test('media magic bytes validate Base64 content and ftyp boundaries', () => {
  const decode = (data: Buffer, contentType = 'image/png') => decodeImage({ contentType, dataBase64: data.toString('base64') });
  expect(decode(png).bytes).toEqual(new Uint8Array(png));
  const invalid = expect.objectContaining({ status: 422, code: 'INVALID_IMAGE_TYPE' });
  for (const data of [svg, Buffer.from('<html>'), Buffer.from('GIF89a'), Buffer.from('text'), Buffer.alloc(0), heic]) {
    expect(() => decode(data)).toThrow(invalid);
  }
  const compatible = Buffer.from('\x00\x00\x00\x14ftypisom0000mif1');
  expect(decode(compatible, 'image/heif').bytes).toEqual(new Uint8Array(compatible));
  for (const data of [
    compatible.subarray(0, 19), Buffer.from('\x00\x00\x00\x10ftypmp420000heic'),
    Buffer.from('\x00\x00\x00\x10ftypmp42heic'), Buffer.from('\x00\x00\x00\x11ftypheic00000'),
  ]) {
    expect(() => decode(data, 'image/heic')).toThrow(invalid);
  }
});
