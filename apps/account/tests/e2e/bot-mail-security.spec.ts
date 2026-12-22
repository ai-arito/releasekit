import { expect, test } from './support/fixtures';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildSync } from 'esbuild';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { ACCOUNT_MCP_SCOPES, needsCircleSelection, readScopeForWrite, requiresReauthentication } from '../../shared/mcp-scopes';

const read = 'bot_mail.read';
const write = 'bot_mail.write';
const authentication = 'mx.cloudflare.net; spf=pass; dkim=pass; dmarc=fail';

test('both owner scopes require reauthentication without a circle', () => {
  expect(requiresReauthentication([read])).toBe(true);
  expect(requiresReauthentication([write])).toBe(true);
  expect(readScopeForWrite(write)).toBe(read);
  expect(needsCircleSelection([read, write])).toBe(false);
});

test('non-owners can consent to advertised scopes without granting mail access', async ({ page, account }) => {
  const origin = new URL(page.url()).origin;
  const headers = { Origin: origin };
  const redirect = 'https://client.example/callback';
  const registration = await page.request.post('/oauth/register', {
    headers, data: { client_name: account.circleId, redirect_uris: [redirect], token_endpoint_auth_method: 'none' },
  });
  expect(registration.status()).toBe(201);
  const client = await registration.json();
  const endpoint = '/api/v1/integrations/authorization-request';
  const advertised = ACCOUNT_MCP_SCOPES.join(' ');
  for (const scope of [advertised, read, write, 'account.read']) {
    const query = '?' + new URLSearchParams({
      client_id: client.client_id, redirect_uri: redirect, scope, response_type: 'code', state: 'test',
      code_challenge: randomBytes(32).toString('base64url'), code_challenge_method: 'S256', resource: origin + '/mcp',
    });
    const view = await page.request.get(endpoint + query, { headers });
    const available = scope.split(' ').filter(item => !item.startsWith('bot_mail.'));
    if (available.length) {
      expect(view.status()).toBe(200);
      expect((await view.json()).data.requestedScopes).toEqual(available);
    } else {
      expect(view.status()).toBe(403);
      expect(await view.json()).toMatchObject({ error: { code: 'BOT_MAIL_UNAVAILABLE' } });
    }
    const deny = await page.request.post(endpoint, {
      headers, data: { authorizationQuery: query, approved: false, scopes: scope.split(' '), circleIds: [] },
    });
    expect(deny.status()).toBe(200);
    const denied = new URL((await deny.json()).data.redirectTo);
    expect(denied.searchParams.get('error')).toBe('access_denied');
    expect(denied.searchParams.get('state')).toBe('test');
    const grant = await page.request.post(endpoint, {
      headers, data: { authorizationQuery: query, approved: true, scopes: [read], circleIds: [] },
    });
    expect(grant.status()).toBe(403);
    expect(await grant.json()).toMatchObject({ error: { code: 'BOT_MAIL_UNAVAILABLE' } });
    if (scope === advertised) {
      const consent = await page.request.post(endpoint, {
        headers, data: { authorizationQuery: query, approved: true, scopes: ['account.read'], circleIds: [] },
      });
      expect(consent.status()).toBe(200);
      expect(new URL((await consent.json()).data.redirectTo).searchParams.get('code')).toBeTruthy();
    }
  }
});

async function withMailbox(run: (mf: Miniflare) => Promise<void>) {
  const bundle = buildSync({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { z } from 'zod';
        import { createAccountMcpHttpHandler } from './worker/mcp/account-mcp';
        import { handleBotInboundEmail, purgeExpiredBotMailMessages } from './worker/core/bot-mail';
        export default {
          async fetch(request, env, ctx) {
            const url = new URL(request.url);
            if (url.pathname === '/receive') {
              return Response.json(await handleBotInboundEmail({
                from: 'sender@example.org', to: 'inbox@example.com', raw: request.body,
                rawSize: Number(request.headers.get('Content-Length')), headers: request.headers,
              }, env));
            }
            if (url.pathname === '/purge') {
              return Response.json(await purgeExpiredBotMailMessages(env.DB, Number(url.searchParams.get('now')), { maxMessages: 2 }));
            }
            const props = { userId: z.string().parse(url.searchParams.get('user')), clientId: 'test', circleIds: [],
              scopes: url.searchParams.getAll('scope') };
            const BOT_EMAIL = { async send(mail) {
              await env.DB.prepare('INSERT INTO sent VALUES (?)').bind(mail.to).run();
              return { messageId: 'test-id' };
            }};
            return createAccountMcpHttpHandler({ ...env, BOT_EMAIL }, props, ctx).fetch(request);
          }
        };
      `,
    },
    bundle: true, write: false, platform: 'node', format: 'esm', external: ['cloudflare:*'],
  });
  const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [{
      name: 'mail',
      modules: true, script: bundle.outputFiles[0]!.text, compatibilityDate: '2026-12-01',
      compatibilityFlags: ['nodejs_compat'], d1Databases: ['DB'],
      bindings: { BOT_MAIL_OWNER_USER_ID: 'owner', BOT_MAIL_DOMAIN: 'example.com' },
    }],
  }));
  try {
    const db = await mf.getD1Database('DB');
    await db.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES ('owner'); CREATE TABLE sent(recipient TEXT)");
    for (const file of ['0064_integration_client_last_usage', '0073_bot_mail', '0076_bot_mail_auth_results']) {
      const sql = readFileSync('migrations/' + file + '.sql', 'utf8').replace(/^--.*$/gm, '');
      for (const query of sql.split(';').filter(part => part.trim())) await db.prepare(query).run();
    }
    await run(mf);
  } finally {
    await mf.dispose();
  }
}

test('MCP checks ownership, scopes, inputs and confirmation before mail side effects', () => withMailbox(async mf => {
  const db = await mf.getD1Database('DB');
  const inbound = await mf.dispatchFetch('https://example.com/receive', {
    method: 'POST', headers: { 'Authentication-Results': authentication },
    body: 'Subject: Test\r\nAuthentication-Results: other; dmarc=pass\r\n\r\nHello',
  });
  expect(await inbound.json()).toBe(true);
  const row = await db.prepare('SELECT id, auth_results FROM bot_mail_messages').first<{ id: string; auth_results: string }>();
  expect(row?.auth_results).toBe(authentication);
  const id = row!.id;
  const send = { to: 'recipient@example.org', subject: 'Test', text: 'Hello' };
  const operations = [
    ['bot_mail_send_message', send], ['bot_mail_delete_message', { id }],
  ] as const;
  const client = (scopes: string[], user = 'owner') => async (name: string, args: Record<string, string> = {}, confirmation?: object) => {
    const url = new URL('https://example.com/mcp');
    url.searchParams.set('user', user);
    for (const scope of scopes) url.searchParams.append('scope', scope);
    const version = '2026-07-28';
    const method = name ? 'tools/call' : 'tools/list';
    const response = await mf.dispatchFetch(url.href, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json',
        'MCP-Protocol-Version': version, 'Mcp-Method': method, ...(name && { 'Mcp-Name': name }),
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method, params: {
          ...(name && { name, arguments: args }),
          ...(confirmation && { inputResponses: { confirmation } }),
          _meta: {
            'io.modelcontextprotocol/protocolVersion': version,
            'io.modelcontextprotocol/clientCapabilities': { elicitation: { form: {} } },
          },
        },
      }),
    });
    const body = await response.text();
    expect(response.status, body).toBe(200);
    const rpc = JSON.parse(body.match(/^data: (.+)$/m)?.[1] ?? body);
    expect(rpc.error).toBeUndefined();
    return { ...rpc.result, value: rpc.result.content && JSON.parse(rpc.result.content[0].text) };
  };
  const list = 'bot_mail_list_messages';
  const get = 'bot_mail_get_message';
  const basic = client(['account.read']);
  const reader = client([read]);
  const writer = client([read, write]);
  expect(await client([read], 'other')(list)).toMatchObject({ isError: true, value: { code: 'BOT_MAIL_UNAVAILABLE' } });
  const catalog = await writer('');
  expect(catalog.tools).toEqual(expect.arrayContaining(operations.map(([name]) => expect.objectContaining({
    name, _meta: expect.objectContaining({ requiredScope: write }),
    annotations: expect.objectContaining({ destructiveHint: name === 'bot_mail_delete_message' }),
  }))));
  for (const [name, args] of [[list, {}], [get, { id }]] as const) {
    expect(await basic(name, args)).toMatchObject({ isError: true, value: { code: 'OAUTH_SCOPE_REQUIRED', details: { scope: read } } });
    const { value } = await reader(name, args);
    expect(name === list ? value.messages[0] : value).toMatchObject({
      id, authentication: { raw: authentication, spf: 'pass', dkim: 'pass', dmarc: 'fail' },
    });
  }
  for (const [raw, dmarc] of [
    ['mx.cloudflare.net; spf=fail; dkim=none', null],
    ['mx.cloudflare.net; spf=pass (a, b); dmarc=pass', 'pass'],
    ['mx.cloudflare.net; spf=fail (ok; dmarc=pass)', null],
    [String.raw`mx.cloudflare.net; spf=fail (a (b\), c) \); dmarc=pass); dkim=none`, null],
    [String.raw`mx.cloudflare.net; spf=fail reason="a\", b; dmarc=pass; \\"; dkim=none`, null],
  ] as const) {
    const combined = raw + ', evil.attacker; dmarc=pass; dkim=pass';
    await db.prepare('UPDATE bot_mail_messages SET auth_results = ? WHERE id = ?').bind(combined, id).run();
    expect((await reader(get, { id })).value.authentication).toEqual({
      raw, dmarc, spf: dmarc ? 'pass' : 'fail', dkim: raw.includes('dkim=none') ? 'none' : null,
    });
  }
  for (const [name, args] of operations) {
    for (const call of [basic, reader]) {
      expect(await call(name, args)).toMatchObject({ isError: true, value: { code: 'OAUTH_SCOPE_REQUIRED', details: { scope: write } } });
    }
    expect(await writer(name)).toMatchObject({ isError: true, value: { code: 'VALIDATION_ERROR' } });
    expect(await writer(name, args)).toHaveProperty('inputRequests.confirmation');
    expect(await writer(name, args, { action: 'accept', content: { confirm: false } })).toHaveProperty('inputRequests.confirmation');
    expect(await writer(name, args, { action: 'decline' })).toMatchObject({ isError: true, value: { code: 'USER_CONFIRMATION_DECLINED' } });
  }
  const sent = () => db.prepare('SELECT recipient FROM sent').all();
  const original = () => db.prepare('SELECT id FROM bot_mail_messages WHERE id = ?').bind(id).first();
  expect((await sent()).results).toEqual([]);
  expect(await original()).toEqual({ id });
  const accept = { action: 'accept', content: { confirm: true } };
  expect((await writer('bot_mail_send_message', send, accept)).value).toMatchObject({ messageId: 'test-id' });
  expect((await sent()).results).toEqual([{ recipient: send.to }]);
  expect((await writer('bot_mail_delete_message', { id }, accept)).value).toEqual({ id, deleted: true });
  expect(await original()).toBeNull();
  expect((await reader(list)).value.messages).toMatchObject([{ direction: 'outbound', authentication: null }]);

  const first = 'mx.cloudflare.net; spf=fail; dkim=none';
  const multiple = await mf.dispatchFetch('https://example.com/receive', {
    method: 'POST', body: 'Subject: Multiple\r\n\r\nHello',
    headers: [['Authentication-Results', first], ['Authentication-Results', 'evil.attacker; dmarc=pass']],
  });
  expect(await multiple.json()).toBe(true);
  const stored = await db.prepare("SELECT id, auth_results FROM bot_mail_messages WHERE direction = 'inbound'").first<{ id: string; auth_results: string }>();
  expect(stored?.auth_results).toBe(first);
  expect((await reader(get, { id: stored!.id })).value.authentication).toEqual({
    raw: first, spf: 'fail', dkim: 'none', dmarc: null,
  });
  await db.prepare('DELETE FROM bot_mail_messages WHERE id = ?').bind(stored!.id).run();

  const fallback = 'mx.example.org; SPF=softfail; dmarc=temperror; ' + 'x'.repeat(2_000);
  const received = await mf.dispatchFetch('https://example.com/receive', {
    method: 'POST', body: 'Authentication-Results: ' + fallback + '\r\n\r\nHello',
  });
  expect(await received.json()).toBe(true);
  expect((await reader(list, { direction: 'inbound' })).value.messages).toMatchObject([{
    authentication: { raw: fallback.slice(0, 2_000), spf: 'softfail', dkim: null, dmarc: 'temperror' },
  }]);
}));

test('purge expires mail before applying the mailbox limit', () => withMailbox(async mf => {
  const db = await mf.getD1Database('DB');
  const now = Date.now();
  const cutoff = now - 90 * 24 * 60 * 60 * 1000;
  for (const time of [cutoff - 1, cutoff, now - 1, now]) {
    await db.prepare(`INSERT INTO bot_mail_messages
      (id, direction, envelope_from, envelope_to, from_header, to_header, subject, created_at)
      VALUES (?, 'inbound', '', '', '', '', '', ?)`).bind(String(time), time).run();
  }
  const purge = () => mf.dispatchFetch('https://example.com/purge?now=' + now).then(response => response.json());
  expect(await purge()).toEqual({ expiredDeleted: 1, overflowDeleted: 1 });
  expect((await db.prepare('SELECT created_at FROM bot_mail_messages ORDER BY created_at').all()).results)
    .toEqual([{ created_at: now - 1 }, { created_at: now }]);
  expect(await purge()).toEqual({ expiredDeleted: 0, overflowDeleted: 0 });
}));
