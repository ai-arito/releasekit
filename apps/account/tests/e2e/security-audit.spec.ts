import { registerHooks } from 'node:module';
import { Hono } from 'hono';
import type { AppEnv, Bindings } from '../../worker/types';
import { errorResponse, isTransientD1Error } from '../../worker/core/http';
import { authenticateIntegrationAccessToken, touchCircleIntegrationLastUsed } from '../../worker/core/integration-access';
import { readBuiltVars, sha256Base64Url } from './support/account-worker';
import { workerModules } from './support/worker-modules';
import { scopeFilteredServicePermissions } from '../../worker/core/hub-authorization';
import { isAccountMcpScope } from '../../shared/mcp-scopes';
import { buildSync } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { setImmediate as yieldToIO } from 'node:timers/promises';
import path from 'node:path';
import { parseSentryEnvelope, decodeReplayRecordingEvents } from './support/telemetry';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, openTestDatabase, test } from './support/fixtures';
import {
  redactSensitivePath,
  redactSensitiveText,
  redactSensitiveUrl,
  sanitizeBreadcrumbData,
  sanitizeReplaySpanData,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
} from '../../shared/tracking';

async function parseMcpFetchResponse(response: { headers: { get(name: string): string | null }; text(): Promise<string> }): Promise<Record<string, unknown>> {
  const contentType = response.headers.get('content-type') ?? '';
  const text = await response.text();
  if (contentType.includes('text/event-stream')) {
    const dataLine = text
      .split(/\r?\n/u)
      .find((line) => line.startsWith('data: '));
    if (!dataLine) throw new Error(`Unexpected SSE response: ${text}`);
    return JSON.parse(dataLine.slice(6)) as Record<string, unknown>;
  }
  return JSON.parse(text) as Record<string, unknown>;
}

async function callMcpToolViaMiniflare(
  mf: Miniflare,
  accessToken: string,
  name: string,
  input: Record<string, string | number>,
  id: number,
) {
  const response = await mf.dispatchFetch('https://releasekit.app/mcp', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': '2026-07-28',
      'Mcp-Method': 'tools/call',
      'Mcp-Name': name,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method: 'tools/call',
      params: {
        name,
        arguments: input,
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    }),
  });
  expect(response.status, `MCP call ${name} failed: ${response.status} ${response.status !== 200 ? await response.clone().text() : ''}`).toBe(200);
  const rpc = await parseMcpFetchResponse(response) as {
    result?: { isError?: boolean; content?: Array<{ type: string; text?: string }> };
    error?: unknown;
  };
  expect(rpc.error).toBeUndefined();
  const text = rpc.result?.content?.[0]?.text ?? '';
  return {
    isError: Boolean(rpc.result?.isError),
    payload: JSON.parse(text) as Record<string, unknown>,
  };
}

test('Remote MCP /oauth/token binds the ReleaseKit audience and narrows scopes for paged reads', () =>
  withAccountWorker('mcp-audit-state', async ({ mf, accountDb, logsetDb }) => {
    const userId = randomUUID();
    const circleId = randomUUID();
    const now = Date.now();
    const rawSessionToken = await seedSession(accountDb, now, userId, 'MCP 検証ユーザー');
    await accountDb.prepare(
      "INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, 'MCP 検証サークル', 'active', ?, ?)",
    ).bind(circleId, now, now).run();
    await accountDb.prepare(
      "INSERT INTO circle_entitlements(circle_id, external_integrations_enabled, updated_at) VALUES(?, 1, ?)",
    ).bind(circleId, now).run();
    await accountDb.prepare(
      "INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, 'owner', ?)",
    ).bind(circleId, userId, now).run();


    const ipHeader = { 'CF-Connecting-IP': '198.51.100.42' };
    const redirectUri = `${origin}/oauth/e2e-callback`;

    const regRes = await mf.dispatchFetch(`${origin}/oauth/register`, {
      method: 'POST',
      headers: { ...ipHeader, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'E2E Scope Audit Client',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    });
    expect(regRes.status).toBe(201);
    const registered = await regRes.json() as { client_id: string };

    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = sha256Base64Url(codeVerifier);
    const requestedScopes = ['account.read', 'clip.read', 'clip.raw.read', 'links.read', 'changelogs.read'];
    const authParams = new URLSearchParams({
      client_id: registered.client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: requestedScopes.join(' '),
      state: 'audit-state-1',
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      resource: `${origin}/mcp`,
    });

    const foreign = new URLSearchParams(authParams);
    foreign.set('resource', 'https://example.org/mcp');
    const rejected = await mf.dispatchFetch(`${origin}/api/v1/integrations/authorization-request?${foreign}`, {
      headers: { Cookie: `__Host-account_session=${rawSessionToken}` },
    });
    expect(rejected.status).toBe(422);

    const consentRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/authorization-request`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `__Host-account_session=${rawSessionToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        authorizationQuery: `?${authParams.toString()}`,
        approved: true,
        scopes: requestedScopes,
        circleIds: [circleId],
      }),
    });
    expect(consentRes.status, await consentRes.clone().text()).toBe(200);
    const { data: consentData } = await consentRes.json() as { data: { redirectTo: string } };
    expect(new URL(consentData.redirectTo).searchParams.get('iss')).toBe(origin);
    const code = new URL(consentData.redirectTo).searchParams.get('code');
    expect(code).toBeTruthy();

    // Exchange authorization code with downscoped scope="clip.read" (excludes clip.raw.read & links.read)
    const tokenRes1 = await mf.dispatchFetch(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { ...ipHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: registered.client_id,
        code: code!,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
        scope: 'clip.read',
        resource: `${origin}/mcp`,
      }).toString(),
    });
    expect(tokenRes1.status, await tokenRes1.clone().text()).toBe(200);
    const token1 = await tokenRes1.json() as { access_token: string; refresh_token: string; scope: string };
    expect(token1.scope).toBe('clip.read');

    for (const browserOrigin of [origin, 'https://releasekit.app.example.org']) {
      const init = await mf.dispatchFetch(`${origin}/mcp`, {
        method: 'POST',
        headers: {
          Origin: browserOrigin,
          Authorization: `Bearer ${token1.access_token}`,
          Accept: 'application/json, text/event-stream',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          jsonrpc: '2.0', id: 1, method: 'initialize',
          params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'browser', version: '1' } },
        }),
      });
      if (browserOrigin === origin) {
        expect(init.status, browserOrigin).toBe(200);
        expect(init.headers.get('Mcp-Session-Id')).toBeTruthy();
      } else {
        expect(init.status).toBe(403);
      }
    }

    const permissions = (service: 'clip' | 'li1', scope: string) =>
      scopeFilteredServicePermissions(service, new Set(scope.split(' ').filter(isAccountMcpScope))).sort();
    const clipReadOnly = await callMcpToolViaMiniflare(mf, token1.access_token, 'clip_list_projects', { circleId }, 1);
    expect(clipReadOnly.isError).toBe(false);
    expect(clipReadOnly.payload).toMatchObject({ circleId, projects: [] });
    expect(permissions('clip', token1.scope)).toEqual(['clip.view']);

    const deniedLi1 = await callMcpToolViaMiniflare(mf, token1.access_token, 'li1_list_links', { circleId }, 2);
    expect(deniedLi1.isError).toBe(true);
    expect(deniedLi1.payload.code).toBe('OAUTH_SCOPE_REQUIRED');

    const deniedClipWrite = await callMcpToolViaMiniflare(mf, token1.access_token, 'clip_update_project_settings', { circleId }, 3);
    expect(deniedClipWrite.isError).toBe(true);
    expect(deniedClipWrite.payload.code).toBe('OAUTH_SCOPE_REQUIRED');

    // Refresh token with "clip.read clip.raw.read" — grant retained original scopes, now includes clip.raw.view only
    const tokenRes2 = await mf.dispatchFetch(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { ...ipHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: registered.client_id,
        refresh_token: token1.refresh_token,
        scope: 'clip.read clip.raw.read',
        resource: `${origin}/mcp`,
      }).toString(),
    });
    expect(tokenRes2.status, await tokenRes2.clone().text()).toBe(200);
    const token2 = await tokenRes2.json() as { access_token: string; refresh_token: string; scope: string };
    expect(token2.scope.split(' ').sort()).toEqual(['clip.raw.read', 'clip.read']);

    const clipWithRaw = await callMcpToolViaMiniflare(mf, token2.access_token, 'clip_list_projects', { circleId }, 4);
    expect(clipWithRaw.isError).toBe(false);
    expect(clipWithRaw.payload).toMatchObject({ circleId, projects: [] });
    expect(permissions('clip', token2.scope)).toEqual(['clip.raw.view', 'clip.view']);

    const tokenRes3 = await mf.dispatchFetch(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { ...ipHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: registered.client_id,
        refresh_token: token2.refresh_token,
        scope: 'links.read changelogs.read',
        resource: `${origin}/mcp`,
      }).toString(),
    });
    expect(tokenRes3.status, await tokenRes3.clone().text()).toBe(200);
    const token3 = await tokenRes3.json() as { access_token: string; scope: string };
    expect(token3.scope.split(' ').sort()).toEqual(['changelogs.read', 'links.read']);

    const li1ReadOnly = await callMcpToolViaMiniflare(mf, token3.access_token, 'li1_list_links', { circleId }, 5);
    expect(li1ReadOnly.isError).toBe(false);
    expect(li1ReadOnly.payload).toEqual([]);
    expect(permissions('li1', token3.scope)).toEqual(['link.view']);
    const deniedCreate = await callMcpToolViaMiniflare(mf, token3.access_token, 'li1_create_link', { circleId }, 6);
    expect(deniedCreate.payload.code).toBe('OAUTH_SCOPE_REQUIRED');

    const { ids, lastWork } = await seedLogsetOutputs(accountDb, logsetDb, circleId, userId);
    const list = async (input: { offset?: number; workId?: string }, id: number) => {
      const result = await callMcpToolViaMiniflare(mf, token3.access_token, 'logset_list_changelog_outputs', { circleId, ...input }, id);
      expect(result.isError).toBe(false);
      return result.payload;
    };
    expect(await list({}, 7)).toMatchObject(ids.slice(0, 100).map(id => ({ id })));
    expect(await list({ offset: 100 }, 8)).toMatchObject(ids.slice(100).map(id => ({ id })));
    expect(await list({ workId: lastWork }, 9)).toMatchObject([{ id: ids.at(-1) }]);
  }));

test('POST /oauth/token enforces per-IP rate limit via SSO_TOKEN_IP_LIMITER with security headers', async ({ request }) => {
  const headers = {
    'CF-Connecting-IP': '203.0.113.77',
    'Content-Type': 'application/x-www-form-urlencoded',
  };
  for (let sent = 0; sent < 120; sent++) {
    const res = await request.post('/oauth/token', { headers, data: 'grant_type=authorization_code' });
    expect(res.status(), `Request ${sent + 1} failed`).toBe(401);
  }
  const limited = await request.post('/oauth/token', { headers, data: 'grant_type=authorization_code' });
  expect(limited.status()).toBe(429);
  expect(limited.headers()['retry-after']).toBeTruthy();
  expect(limited.headers()['x-content-type-options']).toBe('nosniff');
  const body = await limited.json() as { error: { code: string } };
  expect(body.error.code).toBe('RATE_LIMITED');
});

test('GA4 and Sentry redaction helpers mask invitation tokens and OAuth query secrets while preserving /invite/pending', () => {
  expect(redactSensitivePath('/invite/pending')).toBe('/invite/pending');
  expect(redactSensitivePath('/api/v1/invitations/pending/icon')).toBe('/api/v1/invitations/pending/icon');
  expect(redactSensitivePath('/invite/secret-inv-token-123')).toBe('/invite/[redacted]');
  expect(redactSensitivePath('/invite/pending-secret')).toBe('/invite/[redacted]');
  expect(redactSensitivePath('/api/v1/invitations/secret-inv-token-123')).toBe('/api/v1/invitations/[redacted]');
  expect(redactSensitivePath('/api/v1/invitations/secret-inv-token-123/accept')).toBe('/api/v1/invitations/[redacted]/accept');

  expect(redactSensitiveUrl('https://releasekit.app/oauth/callback?code=secCode&state=secState&foo=bar#frag'))
    .toBe('https://releasekit.app/oauth/callback?code=[redacted]&state=[redacted]&foo=bar#frag');
  expect(redactSensitiveUrl('https://releasekit.app/login?next=%2Finvite%2FsecretTok&token=mailTok'))
    .toBe('https://releasekit.app/login?next=%2Finvite%2F%5Bredacted%5D&token=[redacted]');

  const sanitizedEvent = sanitizeSentryEvent({
    message: 'Failed GET https://releasekit.app/invite/tokABC?token=qTok&code=qCode&state=qState',
    transaction: 'GET /api/v1/invitations/tokABC/accept',
    request: {
      url: 'https://releasekit.app/invite/tokABC?token=qTok&state=qState&keep=1',
      query_string: 'code=secretCode&token=secretToken&safe=ok',
      headers: {
        referer: 'https://releasekit.app/invite/tokABC?code=refCode',
      },
    },
    breadcrumbs: [
      {
        message: 'Navigated to /invite/tokABC?invitation=tokABC',
        data: {
          from: 'https://releasekit.app/invite/pending',
          to: 'https://releasekit.app/invite/tokABC?state=s1',
          url: 'https://releasekit.app/api/v1/invitations/tokABC?token=t1',
          'url.query': '?code=c1&other=ok',
        },
      },
    ],
  });

  expect(sanitizedEvent.message).not.toContain('tokABC');
  expect(sanitizedEvent.message).not.toContain('qTok');
  expect(sanitizedEvent.message).not.toContain('qCode');
  expect(sanitizedEvent.message).not.toContain('qState');
  expect(sanitizedEvent.transaction).toBe('GET /api/v1/invitations/[redacted]/accept');
  expect(sanitizedEvent.request?.url).toBe('https://releasekit.app/invite/[redacted]?token=[redacted]&state=[redacted]&keep=1');
  expect(sanitizedEvent.request?.query_string).toBe('code=[redacted]&token=[redacted]&safe=ok');
  expect(sanitizedEvent.request?.headers?.referer).toBe('https://releasekit.app/invite/[redacted]?code=[redacted]');
  expect(sanitizedEvent.breadcrumbs?.[0]?.message).toBe('Navigated to /invite/[redacted]?invitation=[redacted]');
  expect(sanitizedEvent.breadcrumbs?.[0]?.data?.from).toBe('https://releasekit.app/invite/pending');
  expect(sanitizedEvent.breadcrumbs?.[0]?.data?.to).toBe('https://releasekit.app/invite/[redacted]?state=[redacted]');
  expect(sanitizedEvent.breadcrumbs?.[0]?.data?.url).toBe('https://releasekit.app/api/v1/invitations/[redacted]?token=[redacted]');
  expect(sanitizedEvent.breadcrumbs?.[0]?.data?.['url.query']).toBe('?code=[redacted]&other=ok');

  const crumbTupleCheck = sanitizeSentryBreadcrumb({
    data: { 'url.full': 'https://releasekit.app/invite/tokXYZ?code=c2' },
  });
  expect(crumbTupleCheck.data?.['url.full']).toBe('https://releasekit.app/invite/[redacted]?code=[redacted]');

  // Case-insensitive invitation paths and fragment secret parameters
  expect(redactSensitivePath('/INVITE/pending')).toBe('/INVITE/pending');
  expect(redactSensitivePath('/invite/PENDING')).toBe('/invite/PENDING');
  expect(redactSensitivePath('/api/v1/invitations/PENDING/icon')).toBe('/api/v1/invitations/PENDING/icon');
  expect(redactSensitivePath('/INVITE/secret-inv-token-123')).toBe('/invite/[redacted]');
  expect(redactSensitivePath('/API/V1/INVITATIONS/secret-inv-token-123/accept')).toBe('/api/v1/invitations/[redacted]/accept');
  expect(redactSensitiveText('Visited /INVITE/secretTok and /API/V1/INVITATIONS/secretTok2 while keeping /INVITE/PENDING'))
    .toBe('Visited /invite/[redacted] and /api/v1/invitations/[redacted] while keeping /INVITE/PENDING');
  expect(redactSensitiveText('Redirected to https://releasekit.app/callback#token=fragTok&code=fragCode&state=fragState&invitation=fragInv&keep=1'))
    .toBe('Redirected to https://releasekit.app/callback#token=[redacted]&code=[redacted]&state=[redacted]&invitation=[redacted]&keep=1');
  expect(redactSensitiveUrl('https://releasekit.app/INVITE/secretTok#code=fragCode&token=fragTok&keep=ok'))
    .toBe('https://releasekit.app/invite/[redacted]#code=[redacted]&token=[redacted]&keep=ok');

  // Replay event urls[], feedback contexts.feedback.url, and exception message/stackframes
  const replayAndExceptionEvent = sanitizeSentryEvent({
    type: 'replay_event',
    urls: [
      'https://releasekit.app/invite/tokReplay1?code=rCode1#token=rFrag1',
      'https://releasekit.app/invite/pending',
      'https://releasekit.app/INVITE/tokReplay2#state=rState2',
    ],
    request: {
      url: 'https://releasekit.app/invite/tokReq#invitation=rInv',
    },
    exception: {
      values: [
        {
          value: 'Failure at https://releasekit.app/INVITE/tokErr#token=errFrag&code=errCode',
          stacktrace: {
            frames: [
              {
                filename: 'https://releasekit.app/invite/tokFrame?state=frameState#code=frameCode',
                abs_path: 'https://releasekit.app/api/v1/invitations/tokFrame2?token=frameTok',
              },
            ],
          },
        },
      ],
    },
    contexts: {
      trace: {
        data: {
          url: 'https://releasekit.app/invite/tokTrace?code=tCode',
        },
      },
      feedback: {
        url: 'https://releasekit.app/invite/tokFb?token=fbTok#state=fbState',
      },
    },
  });

  expect(replayAndExceptionEvent.urls).toEqual([
    'https://releasekit.app/invite/[redacted]?code=[redacted]#token=[redacted]',
    'https://releasekit.app/invite/pending',
    'https://releasekit.app/invite/[redacted]#state=[redacted]',
  ]);
  expect(replayAndExceptionEvent.request?.url).toBe('https://releasekit.app/invite/[redacted]#invitation=[redacted]');
  expect(replayAndExceptionEvent.exception?.values?.[0]?.value)
    .toBe('Failure at https://releasekit.app/invite/[redacted]#token=[redacted]&code=[redacted]');
  expect(replayAndExceptionEvent.exception?.values?.[0]?.stacktrace?.frames?.[0]?.filename)
    .toBe('https://releasekit.app/invite/[redacted]?state=[redacted]#code=[redacted]');
  expect(replayAndExceptionEvent.exception?.values?.[0]?.stacktrace?.frames?.[0]?.abs_path)
    .toBe('https://releasekit.app/api/v1/invitations/[redacted]?token=[redacted]');
  expect((replayAndExceptionEvent.contexts?.trace as { data?: { url?: string } })?.data?.url)
    .toBe('https://releasekit.app/invite/[redacted]?code=[redacted]');
  expect((replayAndExceptionEvent.contexts?.feedback as { url?: string })?.url)
    .toBe('https://releasekit.app/invite/[redacted]?token=[redacted]#state=[redacted]');

  // Replay beforeAddRecordingEvent helpers
  expect(sanitizeReplaySpanData({ other: 'ok' })).toBeUndefined();
  expect(sanitizeReplaySpanData({ previous: 'https://releasekit.app/INVITE/tokPrev?code=pCode#token=pFrag' }))
    .toEqual({ previous: 'https://releasekit.app/invite/[redacted]?code=[redacted]#token=[redacted]' });
  expect(sanitizeBreadcrumbData({
    from: 'https://releasekit.app/invite/tokFrom?state=sFrom',
    to: 'https://releasekit.app/invite/pending',
    arguments: ['Opened /invite/tokArg#code=argCode'],
    node: { tagName: 'a', attributes: { href: '/invite/tokHref?token=hrefTok' } },
  })).toEqual({
    from: 'https://releasekit.app/invite/[redacted]?state=[redacted]',
    to: 'https://releasekit.app/invite/pending',
    arguments: ['Opened /invite/[redacted]#code=[redacted]'],
    node: { tagName: 'a', attributes: { href: '/invite/[redacted]?token=[redacted]' } },
  });
});

test('Production telemetry redacts GA4 page_referrer and Sentry feedback, replay_event, and recording events', async ({ browser, account }) => {
  const db = openTestDatabase('users');
  const now = Date.now();
  const ownerRow = db.prepare('SELECT user_id FROM circle_members WHERE circle_id = ? LIMIT 1')
    .get(account.circleId) as { user_id: string };
  const revokedToken = randomBytes(32).toString('base64url');
  db.prepare(
    `INSERT INTO invitations
      (id, circle_id, token_hash, target_email, role, permission_group_id, max_uses, use_count, expires_at, revoked_at, created_by, created_at)
     VALUES (?, ?, ?, NULL, 'member', NULL, 1, 0, ?, ?, ?, ?)`,
  ).run(randomUUID(), account.circleId, sha256Base64Url(revokedToken), now + 86_400_000, now - 1_000, ownerRow.user_id, now - 10_000);
  db.close();

  const sentryEnvelopes: Buffer[] = [];
  const anonContext = await browser.newContext();
  const anonPage = await anonContext.newPage();
  const pageErrors: string[] = [];
  anonPage.on('pageerror', (err) => pageErrors.push(err.message));

  await anonPage.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === 'localhost' || url.hostname === '127.0.0.1') {
      return route.continue();
    }
    if (url.origin === 'https://clip.releasekit.example.com' && url.pathname.endsWith('/envelope/')) {
      const body = route.request().postDataBuffer();
      if (body) sentryEnvelopes.push(body);
      return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    return route.abort('blockedbyclient');
  });

  const origin = process.env.E2E_BASE_URL ?? 'http://localhost:8797';
  const refSecret = 'refCodeSecret999';
  await anonPage.goto(`/register?invitation=${revokedToken}`, {
    referer: `${origin}/invite/${revokedToken}?code=${refSecret}`,
    waitUntil: 'domcontentloaded',
  });
  await expect(anonPage.getByRole('heading', { name: 'アカウントを作成', exact: true })).toBeVisible();

  expect(await anonPage.evaluate(() => typeof Reflect.get(window, 'gtag'))).toBe('undefined');
  await expect(anonPage.locator('script[src*="googletagmanager.com"]')).toHaveCount(0);
  await anonPage.goto('/', { referer: `${origin}/invite/${revokedToken}?code=${refSecret}` });
  const dataLayerEntries = await anonPage.evaluate(() => {
    const win = window as unknown as { dataLayer?: Array<ArrayLike<unknown>> };
    return (win.dataLayer ?? []).map((entry) => Array.from(entry));
  });
  const configEntry = dataLayerEntries.find((entry) => entry[0] === 'config');
  expect(configEntry).toBeTruthy();
  const configParams = configEntry?.[2] as { page_location?: string; page_referrer?: string } | undefined;
  expect(configParams?.page_referrer).toBe(`${origin}/invite/[redacted]?code=[redacted]`);
  expect(JSON.stringify(dataLayerEntries)).not.toContain(revokedToken);
  expect(JSON.stringify(dataLayerEntries)).not.toContain(refSecret);

  const qSecret1 = 'querySecOne';
  const qSecret2 = 'querySecTwo';
  const fragSecret1 = 'fragSecOne';
  const fragSecret2 = 'fragSecTwo';
  const fragSecret3 = 'fragSecThree';
  const secrets = [revokedToken, refSecret, qSecret1, qSecret2, fragSecret1, fragSecret2, fragSecret3];

  await anonPage.goto(`/invite/${revokedToken}?code=${qSecret1}#token=${fragSecret1}`, { waitUntil: 'load' });
  await expect(anonPage.getByRole('heading', { name: 'この招待は使えません', exact: true })).toBeVisible();

  await anonPage.evaluate(({ token, q2, f2, f3 }) => {
    history.pushState({}, '', '/invite/pending');
    history.pushState({}, '', `/invite/${token}?code=${q2}#state=${f2}`);
    console.info(`telemetry check /invite/${token}#invitation=${f3}`);
  }, { token: revokedToken, q2: qSecret2, f2: fragSecret2, f3: fragSecret3 });

  await anonPage.getByRole('button', { name: '不具合の報告・ご意見', exact: true }).click();
  await anonPage.getByLabel('内容').fill('E2E telemetry redaction check');
  await anonPage.getByRole('button', { name: '送信', exact: true }).click();
  await expect(anonPage.getByRole('dialog')).toHaveCount(0);

  let feedbackEvents: Array<Record<string, unknown>> = [];
  let replayEvents: Array<Record<string, unknown>> = [];
  let replayRecordings: Array<Array<Record<string, unknown>>> = [];
  await expect.poll(() => {
    feedbackEvents = [];
    replayEvents = [];
    replayRecordings = [];
    for (const envelope of sentryEnvelopes) {
      for (const item of parseSentryEnvelope(envelope)) {
        if (item.header.type === 'feedback') {
          feedbackEvents.push(JSON.parse(item.payload.toString('utf8')) as Record<string, unknown>);
        } else if (item.header.type === 'replay_event') {
          replayEvents.push(JSON.parse(item.payload.toString('utf8')) as Record<string, unknown>);
        } else if (item.header.type === 'replay_recording') {
          replayRecordings.push(decodeReplayRecordingEvents(item.payload));
        }
      }
    }
    return feedbackEvents.length > 0 && replayEvents.length > 0 && replayRecordings.length > 0;
  }).toBe(true);

  const feedbackJson = JSON.stringify(feedbackEvents);
  for (const secret of secrets) {
    expect(feedbackJson).not.toContain(secret);
  }
  const feedbackContext = (feedbackEvents[0]?.contexts as { feedback?: { url?: string } } | undefined)?.feedback;
  expect(feedbackContext?.url).toBe(`${origin}/invite/[redacted]?code=[redacted]#state=[redacted]`);

  const replayEventJson = JSON.stringify(replayEvents);
  for (const secret of secrets) {
    expect(replayEventJson).not.toContain(secret);
  }
  const replayUrls = replayEvents.flatMap((event) => (Array.isArray(event.urls) ? (event.urls as string[]) : []));
  expect(replayUrls.length).toBeGreaterThan(0);
  expect(replayUrls.some((url) => url.includes('/invite/[redacted]'))).toBe(true);

  const customReplayEvents = replayRecordings.flat().filter((event) => event.type === 5);
  const customReplayJson = JSON.stringify(customReplayEvents);
  for (const secret of secrets) {
    expect(customReplayJson).not.toContain(secret);
  }
  const navSpans = customReplayEvents.filter((event) => {
    const data = event.data as { tag?: string; payload?: { op?: string } } | undefined;
    return data?.tag === 'performanceSpan' && data.payload?.op === 'navigation.push';
  });
  expect(navSpans.length).toBeGreaterThan(0);
  const navSpanJson = JSON.stringify(navSpans);
  expect(navSpanJson).toContain('/invite/[redacted]');

  const breadcrumbEvents = customReplayEvents.filter((event) => {
    const data = event.data as { tag?: string } | undefined;
    return data?.tag === 'breadcrumb';
  });
  expect(breadcrumbEvents.length).toBeGreaterThan(0);

  expect(pageErrors).toEqual([]);
  await anonContext.close();
});

test('accepting an invitation preserves the joined notice across the CSP reload once', async ({ page, account }) => {
  const circle = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const now = Date.now();
  const db = openTestDatabase('users');
  try {
    db.prepare("INSERT INTO circles(id,name,status,created_at,updated_at) VALUES(?,'参加先','active',?,?)").run(circle, now, now);
    db.prepare('INSERT INTO circle_entitlements(circle_id,updated_at) VALUES(?,?)').run(circle, now);
    db.prepare(`INSERT INTO invitations(id,circle_id,token_hash,role,max_uses,use_count,expires_at,created_by,created_at)
      SELECT ?,?,?,'member',1,0,?,user_id,? FROM circle_members WHERE circle_id=?`)
      .run(randomUUID(), circle, sha256Base64Url(token), now + 86_400_000, now, account.circleId);
  } finally {
    db.close();
  }
  await page.goto('/invite/' + token);
  const accept = page.getByRole('button', { name: '招待を受けて参加' });
  await expect(accept).toBeVisible();
  await accept.click();
  const notice = page.getByText('参加先に参加しました。');
  await expect(notice).toBeVisible();
  await page.reload();
  await expect(page.getByRole('region', { name: '制作ツール' })).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test('Closed invitations redact circle details for non-members and render safely in public UI', async ({ page, browser, request, account }) => {
  const db = openTestDatabase('users');
  const groupId = randomUUID();
  const now = Date.now();
  const ownerRow = db.prepare('SELECT user_id FROM circle_members WHERE circle_id = ? LIMIT 1')
    .get(account.circleId) as { user_id: string };
  db.prepare('INSERT INTO circle_email_domains (circle_id, domain) VALUES (?, ?)')
    .run(account.circleId, 'secret-domain.example');
  db.prepare('INSERT INTO permission_groups (id, circle_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(groupId, account.circleId, '極秘グループ', now, now);

  const mkToken = () => randomBytes(32).toString('base64url');
  const revokedToken = mkToken();
  const expiredToken = mkToken();
  const usedToken = mkToken();
  const limitReachedToken = mkToken();

  const insertInv = db.prepare(
    `INSERT INTO invitations
      (id, circle_id, token_hash, target_email, role, permission_group_id, max_uses, use_count, expires_at, revoked_at, created_by, created_at)
     VALUES (?, ?, ?, ?, 'member', ?, ?, ?, ?, ?, ?, ?)`,
  );
  insertInv.run(randomUUID(), account.circleId, sha256Base64Url(revokedToken), 'hidden@secret-domain.example', groupId, 1, 0, now + 86_400_000, now - 1_000, ownerRow.user_id, now - 10_000);
  insertInv.run(randomUUID(), account.circleId, sha256Base64Url(expiredToken), 'hidden2@secret-domain.example', groupId, 1, 0, now - 1_000, null, ownerRow.user_id, now - 10_000);
  insertInv.run(randomUUID(), account.circleId, sha256Base64Url(usedToken), null, groupId, 1, 1, now + 86_400_000, null, ownerRow.user_id, now - 10_000);
  insertInv.run(randomUUID(), account.circleId, sha256Base64Url(limitReachedToken), null, groupId, 2, 2, now + 86_400_000, null, ownerRow.user_id, now - 10_000);
  db.close();

  for (const [token, expectedReason] of [
    [revokedToken, 'revoked'],
    [expiredToken, 'expired'],
    [usedToken, 'used'],
    [limitReachedToken, 'usage_limit_reached'],
  ] as const) {
    const res = await request.get(`/api/v1/invitations/${token}`);
    expect(res.status()).toBe(200);
    const raw = await res.text();
    const { data } = JSON.parse(raw) as {
      data: {
        circle: unknown;
        inviterName: unknown;
        role: unknown;
        permissionGroup: unknown;
        grantGroups: unknown[];
        targetEmail: unknown;
        allowedEmailDomains: unknown[];
        expiresAt: unknown;
        remainingUses: unknown;
        alreadyMember: boolean;
        canAccept: boolean;
        unavailableReason: string;
      };
    };
    expect(data.unavailableReason).toBe(expectedReason);
    expect(data.circle).toBeNull();
    expect(data.inviterName).toBeNull();
    expect(data.role).toBeNull();
    expect(data.permissionGroup).toBeNull();
    expect(data.grantGroups).toEqual([]);
    expect(data.targetEmail).toBeNull();
    expect(data.allowedEmailDomains).toEqual([]);
    expect(data.expiresAt).toBeNull();
    expect(data.remainingUses).toBeNull();
    expect(data.alreadyMember).toBe(false);
    expect(data.canAccept).toBe(false);
    expect(raw).not.toContain('UI 検証サークル');
    expect(raw).not.toContain('UI 検証ユーザー');
    expect(raw).not.toContain('極秘グループ');
    expect(raw).not.toContain('secret-domain.example');
    expect(raw).not.toContain('hidden');
  }

  // Existing circle member still sees already_member state
  const memberRes = await page.request.get(`/api/v1/invitations/${revokedToken}`);
  expect(memberRes.status()).toBe(200);
  const { data: memberData } = await memberRes.json() as {
    data: { alreadyMember: boolean; unavailableReason: string; circle: { name: string } };
  };
  expect(memberData.alreadyMember).toBe(true);
  expect(memberData.unavailableReason).toBe('already_member');
  expect(memberData.circle.name).toBe('UI 検証サークル');

  // Unauthenticated public UI renders closed invitation and register pages without crashing or leaking circle info
  const anonContext = await browser.newContext();
  const anonPage = await anonContext.newPage();
  await anonPage.route('**/*', (route) => {
    const host = new URL(route.request().url()).hostname;
    return host === 'localhost' || host === '127.0.0.1' ? route.continue() : route.abort('blockedbyclient');
  });
  const pageErrors: string[] = [];
  anonPage.on('pageerror', (err) => pageErrors.push(err.message));

  await anonPage.goto(`/invite/${revokedToken}`, { waitUntil: 'domcontentloaded' });
  await expect(anonPage.getByRole('heading', { name: 'この招待は使えません', exact: true })).toBeVisible();
  await expect(anonPage.getByText(/この招待は無効になっています。/u)).toBeVisible();
  await expect(anonPage.getByText('UI 検証サークル')).toHaveCount(0);
  await expect(anonPage.getByText('UI 検証ユーザー')).toHaveCount(0);
  const trackedLocations = await anonPage.evaluate(() => {
    const win = window as unknown as { dataLayer?: Array<ArrayLike<unknown>> };
    return (win.dataLayer ?? []).map((entry) => Array.from(entry));
  });
  const serializedDataLayer = JSON.stringify(trackedLocations);
  expect(serializedDataLayer).toContain('/invite/[redacted]');
  expect(serializedDataLayer).not.toContain(revokedToken);

  await anonPage.goto(`/register?invitation=${revokedToken}`, { waitUntil: 'domcontentloaded' });
  await expect(anonPage.getByRole('heading', { name: 'アカウントを作成', exact: true })).toBeVisible();
  await expect(anonPage.getByText('UI 検証サークル')).toHaveCount(0);
  await expect(anonPage.getByText('UI 検証ユーザー')).toHaveCount(0);
  expect(pageErrors).toEqual([]);

  await anonContext.close();
});

test('Circle integration management prevents privilege escalation and limits links and banners to granted works', () =>
  withAccountWorker('circle-integration-audit-state', async ({ mf, accountDb: db, li1Db }) => {
    const now = Date.now();
    const circleId = randomUUID();
    const workA = randomUUID();
    const workB = randomUUID();
    const ownerId = randomUUID();
    const adminId = randomUUID();
    const memberId = randomUUID();
    const groupId = randomUUID();
    const ownerSessionToken = await seedSession(db, now, ownerId, 'Circle Owner');
    const adminSessionToken = await seedSession(db, now, adminId, 'Circle Admin');
    const memberSessionToken = await seedSession(db, now, memberId, 'Scoped Member');

    await db.prepare(
      "INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, 'Integration Security Circle', 'active', ?, ?)",
    ).bind(circleId, now, now).run();
    await db.prepare(
      "INSERT INTO circle_entitlements(circle_id, external_integrations_enabled, external_integration_limit, updated_at) VALUES(?, 1, NULL, ?)",
    ).bind(circleId, now).run();

    const insertMember = db.prepare(
      "INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, ?, ?)",
    );
    await insertMember.bind(circleId, ownerId, 'owner', now).run();
    await insertMember.bind(circleId, adminId, 'admin', now).run();
    await insertMember.bind(circleId, memberId, 'member', now).run();

    await db.prepare(
      "INSERT INTO permission_groups(id, circle_id, name, description, is_default, is_system, created_at, updated_at) VALUES(?, ?, 'Integrations Only', '', 0, 0, ?, ?)",
    ).bind(groupId, circleId, now, now).run();
    await db.prepare("INSERT INTO permission_group_permissions(group_id, permission) VALUES(?, ?)").bind(groupId, 'circle.view').run();
    await db.prepare("INSERT INTO permission_group_permissions(group_id, permission) VALUES(?, ?)").bind(groupId, 'integration.manage').run();
    await db.prepare("INSERT INTO member_permission_groups(circle_id, user_id, group_id, assigned_at) VALUES(?, ?, ?, ?)").bind(circleId, memberId, groupId, now).run();

    const insertWork = db.prepare(
      "INSERT INTO works(id, circle_id, name, status, created_at, updated_at) VALUES(?, ?, ?, 'active', ?, ?)",
    );
    await insertWork.bind(workA, circleId, 'Work Alpha', now, now).run();
    await insertWork.bind(workB, circleId, 'Work Beta', now, now).run();
    for (const [work, code] of [[workA, 'worka01'], [workB, 'workb01']] as const) {
      await li1Db.prepare(
        "INSERT INTO links(id, circle_id, work_id, code, destination_url, forward_query, memo, source, created_by_user_id, created_at, updated_at) VALUES(?, ?, ?, ?, 'https://example.org/', 0, '', 'manual', ?, ?, ?)",
      ).bind(randomUUID(), circleId, work, code, ownerId, now, now).run();
    }


    async function httpCall(sessionToken: string, method: string, pathname: string, body?: unknown) {
      const response = await mf.dispatchFetch(`${origin}${pathname}`, {
        method,
        headers: {
          Origin: origin,
          Cookie: `__Host-account_session=${sessionToken}`,
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const json = await response.json() as {
        data?: Record<string, unknown>;
        error?: { code: string; message: string };
      };
      return { status: response.status, json };
    }

    async function createIntegration(
      sessionToken: string,
      payload: { name: string; permissions: string[]; workIds: string[] },
    ) {
      const res = await httpCall(sessionToken, 'POST', `/api/v1/integrations/circles/${circleId}/clients`, {
        name: payload.name,
        description: '',
        mode: 'service_account',
        memberOnly: false,
        permissions: payload.permissions,
        workIds: payload.workIds,
        redirectUris: [],
      });
      expect(res.status, JSON.stringify(res.json)).toBe(201);
      return res.json.data as { id: string; clientId: string; clientSecret: string };
    }

    let tokenIpCounter = 1;
    async function exchangeServiceToken(clientId: string, clientSecret: string) {
      const response = await mf.dispatchFetch(`${origin}/integration/v1/token`, {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': `198.51.101.${tokenIpCounter++}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: clientId,
          client_secret: clientSecret,
        }).toString(),
      });
      const json = await response.json() as { access_token?: string; error?: { code: string } };
      return { status: response.status, json };
    }

    async function callIntegrationTool(accessToken: string, name: string, input: Record<string, unknown>) {
      const response = await mf.dispatchFetch(`${origin}/integration/v1/tools/call`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ name, input }),
      });
      const json = await response.json() as {
        data?: Record<string, unknown>;
        error?: { code: string; message: string };
      };
      return { status: response.status, json };
    }

    const ownerSecretIntegration = await createIntegration(ownerSessionToken, {
      name: 'Owner Secret',
      permissions: ['circle.delete', 'work.view', 'integration.manage'],
      workIds: [],
    });
    const ownerDisabledIntegration = await createIntegration(ownerSessionToken, {
      name: 'Owner Disabled',
      permissions: ['circle.delete'],
      workIds: [],
    });
    const ownerDisableRes = await httpCall(
      ownerSessionToken,
      'POST',
      `/api/v1/integrations/circles/${circleId}/clients/${ownerDisabledIntegration.id}/disable`,
    );
    expect(ownerDisableRes.status).toBe(200);

    const adminManageableIntegration = await createIntegration(ownerSessionToken, {
      name: 'Admin Manageable',
      permissions: ['work.view', 'link.view'],
      workIds: [],
    });
    const scopedManagerIntegration = await createIntegration(ownerSessionToken, {
      name: 'Scoped Manager',
      permissions: ['integration.manage', 'work.view', 'link.view', 'banner.view'],
      workIds: [workA],
    });
    const workAIntegration = await createIntegration(ownerSessionToken, {
      name: 'Work A Target',
      permissions: ['work.view', 'link.view'],
      workIds: [workA],
    });
    const workABIntegration = await createIntegration(ownerSessionToken, {
      name: 'Work AB Target',
      permissions: ['work.view', 'link.view'],
      workIds: [workA, workB],
    });
    const allWorksTargetIntegration = await createIntegration(ownerSessionToken, {
      name: 'All Works Target',
      permissions: ['work.view', 'link.view', 'banner.view'],
      workIds: [],
    });

    // 1. Admin via HTTP cannot rotate/disable/update/enable/delete Owner-privileged integrations
    const adminRotateEscalated = await httpCall(
      adminSessionToken,
      'POST',
      `/api/v1/integrations/circles/${circleId}/clients/${ownerSecretIntegration.id}/credentials/rotate`,
    );
    expect(adminRotateEscalated.status).toBe(403);
    expect(adminRotateEscalated.json.error?.code).toBe('PERMISSION_ESCALATION');

    const ownerOriginalTokenCheck = await exchangeServiceToken(
      ownerSecretIntegration.clientId,
      ownerSecretIntegration.clientSecret,
    );
    expect(ownerOriginalTokenCheck.status).toBe(200);
    expect(ownerOriginalTokenCheck.json.access_token).toBeTruthy();

    const adminDisableEscalated = await httpCall(
      adminSessionToken,
      'POST',
      `/api/v1/integrations/circles/${circleId}/clients/${ownerSecretIntegration.id}/disable`,
    );
    expect(adminDisableEscalated.status).toBe(403);
    expect(adminDisableEscalated.json.error?.code).toBe('PERMISSION_ESCALATION');

    const adminUpdateEscalated = await httpCall(
      adminSessionToken,
      'PUT',
      `/api/v1/integrations/circles/${circleId}/clients/${ownerSecretIntegration.id}`,
      {
        name: 'Downgraded',
        description: '',
        memberOnly: false,
        permissions: ['work.view'],
        workIds: [],
        redirectUris: [],
      },
    );
    expect(adminUpdateEscalated.status).toBe(403);
    expect(adminUpdateEscalated.json.error?.code).toBe('PERMISSION_ESCALATION');

    const adminEnableEscalated = await httpCall(
      adminSessionToken,
      'POST',
      `/api/v1/integrations/circles/${circleId}/clients/${ownerDisabledIntegration.id}/enable`,
    );
    expect(adminEnableEscalated.status).toBe(403);
    expect(adminEnableEscalated.json.error?.code).toBe('PERMISSION_ESCALATION');

    const adminDeleteEscalated = await httpCall(
      adminSessionToken,
      'DELETE',
      `/api/v1/integrations/circles/${circleId}/clients/${ownerDisabledIntegration.id}`,
    );
    expect(adminDeleteEscalated.status).toBe(403);
    expect(adminDeleteEscalated.json.error?.code).toBe('PERMISSION_ESCALATION');

    const missingIntegrationRotate = await httpCall(
      adminSessionToken,
      'POST',
      `/api/v1/integrations/circles/${circleId}/clients/${randomUUID()}/credentials/rotate`,
    );
    expect(missingIntegrationRotate.status).toBe(404);
    expect(missingIntegrationRotate.json.error?.code).toBe('INTEGRATION_NOT_FOUND');

    // Admin can manage integrations within Admin's permissions
    const adminRotateOk = await httpCall(
      adminSessionToken,
      'POST',
      `/api/v1/integrations/circles/${circleId}/clients/${adminManageableIntegration.id}/credentials/rotate`,
    );
    expect(adminRotateOk.status).toBe(200);
    const adminUpdateOk = await httpCall(
      adminSessionToken,
      'PUT',
      `/api/v1/integrations/circles/${circleId}/clients/${adminManageableIntegration.id}`,
      {
        name: 'Admin Managed Updated',
        description: 'ok',
        memberOnly: false,
        permissions: ['work.view', 'link.view'],
        workIds: [],
        redirectUris: [],
      },
    );
    expect(adminUpdateOk.status).toBe(200);
    expect((await httpCall(adminSessionToken, 'POST', `/api/v1/integrations/circles/${circleId}/clients/${adminManageableIntegration.id}/disable`)).status).toBe(200);
    expect((await httpCall(adminSessionToken, 'POST', `/api/v1/integrations/circles/${circleId}/clients/${adminManageableIntegration.id}/enable`)).status).toBe(200);
    expect((await httpCall(adminSessionToken, 'POST', `/api/v1/integrations/circles/${circleId}/clients/${adminManageableIntegration.id}/disable`)).status).toBe(200);
    expect((await httpCall(adminSessionToken, 'DELETE', `/api/v1/integrations/circles/${circleId}/clients/${adminManageableIntegration.id}`)).status).toBe(200);

    // 2. Member with only integration.manage cannot rotate or disable integrations with link.view
    const memberRotateDenied = await httpCall(
      memberSessionToken,
      'POST',
      `/api/v1/integrations/circles/${circleId}/clients/${allWorksTargetIntegration.id}/credentials/rotate`,
    );
    expect(memberRotateDenied.status).toBe(403);
    expect(memberRotateDenied.json.error?.code).toBe('PERMISSION_ESCALATION');

    const memberDisableDenied = await httpCall(
      memberSessionToken,
      'POST',
      `/api/v1/integrations/circles/${circleId}/clients/${allWorksTargetIntegration.id}/disable`,
    );
    expect(memberDisableDenied.status).toBe(403);
    expect(memberDisableDenied.json.error?.code).toBe('PERMISSION_ESCALATION');

    // 3. Work-scoped service_account via /integration/v1/tools/call enforces work scope & permissions
    const scopedTokenRes = await exchangeServiceToken(
      scopedManagerIntegration.clientId,
      scopedManagerIntegration.clientSecret,
    );
    expect(scopedTokenRes.status).toBe(200);
    const scopedToken = scopedTokenRes.json.access_token!;

    for (const [toolName, targetId, expectedCode, extraInput] of [
      ['rotate_circle_integration_secret', allWorksTargetIntegration.id, 'WORK_SCOPE_RESTRICTED', {}],
      ['set_circle_integration_status', allWorksTargetIntegration.id, 'WORK_SCOPE_RESTRICTED', { status: 'disabled' }],
      ['delete_circle_integration', allWorksTargetIntegration.id, 'WORK_SCOPE_RESTRICTED', {}],
      [
        'update_circle_integration',
        allWorksTargetIntegration.id,
        'WORK_SCOPE_RESTRICTED',
        { name: 'Attempt', description: '', memberOnly: false, permissions: ['work.view'], workIds: [workA], redirectUris: [] },
      ],
      ['rotate_circle_integration_secret', workABIntegration.id, 'WORK_NOT_GRANTED', {}],
      ['set_circle_integration_status', workABIntegration.id, 'WORK_NOT_GRANTED', { status: 'disabled' }],
      ['delete_circle_integration', workABIntegration.id, 'WORK_NOT_GRANTED', {}],
      [
        'update_circle_integration',
        workABIntegration.id,
        'WORK_NOT_GRANTED',
        { name: 'Attempt', description: '', memberOnly: false, permissions: ['work.view'], workIds: [workA], redirectUris: [] },
      ],
      ['rotate_circle_integration_secret', ownerSecretIntegration.id, 'PERMISSION_ESCALATION', {}],
      ['set_circle_integration_status', ownerSecretIntegration.id, 'PERMISSION_ESCALATION', { status: 'disabled' }],
      ['delete_circle_integration', ownerSecretIntegration.id, 'PERMISSION_ESCALATION', {}],
      [
        'update_circle_integration',
        ownerSecretIntegration.id,
        'PERMISSION_ESCALATION',
        { name: 'Attempt', description: '', memberOnly: false, permissions: ['work.view'], workIds: [workA], redirectUris: [] },
      ],
    ] as const) {
      const res = await callIntegrationTool(scopedToken, toolName, {
        circleId,
        integrationId: targetId,
        ...extraInput,
      });
      expect(res.status, `${toolName} on ${targetId}`).toBe(403);
      expect(res.json.error?.code, `${toolName} on ${targetId}`).toBe(expectedCode);
    }

    // Work-scoped service_account CAN manage workAIntegration
    expect((await callIntegrationTool(scopedToken, 'rotate_circle_integration_secret', {
      circleId,
      integrationId: workAIntegration.id,
    })).status).toBe(200);
    expect((await callIntegrationTool(scopedToken, 'update_circle_integration', {
      circleId,
      integrationId: workAIntegration.id,
      name: 'Work A Updated',
      description: 'scoped ok',
      memberOnly: false,
      permissions: ['work.view', 'link.view'],
      workIds: [workA],
      redirectUris: [],
    })).status).toBe(200);
    expect((await callIntegrationTool(scopedToken, 'set_circle_integration_status', {
      circleId,
      integrationId: workAIntegration.id,
      status: 'disabled',
    })).status).toBe(200);
    expect((await callIntegrationTool(scopedToken, 'set_circle_integration_status', {
      circleId,
      integrationId: workAIntegration.id,
      status: 'active',
    })).status).toBe(200);
    expect((await callIntegrationTool(scopedToken, 'set_circle_integration_status', {
      circleId,
      integrationId: workAIntegration.id,
      status: 'disabled',
    })).status).toBe(200);
    expect((await callIntegrationTool(scopedToken, 'delete_circle_integration', {
      circleId,
      integrationId: workAIntegration.id,
    })).status).toBe(200);

    // 4. HubCircle.workScoped propagation via li1 and banner hub calls
    const allWorksTokenRes = await exchangeServiceToken(
      allWorksTargetIntegration.clientId,
      allWorksTargetIntegration.clientSecret,
    );
    expect(allWorksTokenRes.status).toBe(200);
    const allWorksToken = allWorksTokenRes.json.access_token!;

    for (const [token, workIds] of [[scopedToken, [workA]], [allWorksToken, [workA, workB]]] as const) {
      for (const toolName of ['li1_list_links', 'banner_list_works']) {
        const result = await callIntegrationTool(token, toolName, { circleId });
        expect(result.status, JSON.stringify(result.json)).toBe(200);
        expect(result.json.data).toHaveLength(workIds.length);
        for (const id of workIds) {
          expect(result.json.data).toContainEqual(expect.objectContaining(
            toolName === 'li1_list_links' ? { work: expect.objectContaining({ id }) } : { id },
          ));
        }
      }
    }
  }));

async function seedAllFiveD1Schemas(
  d1Map: Record<'account' | 'banner' | 'li1' | 'logset' | 'clip', Awaited<ReturnType<Miniflare['getD1Database']>>>,
  stateDir: string,
  outputDir: string,
) {
  for (const [tag, db] of Object.entries(d1Map)) {
    await db.prepare(`CREATE TABLE __seed_marker_${tag} (id INTEGER)`).run();
  }
  const sqliteDir = path.join(stateDir, 'd1/miniflare-D1DatabaseObject');
  const files = readdirSync(sqliteDir).filter((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite');
  const schemaByTag: Record<string, string> = {
    account: 'schema.sql',
    banner: 'banner-schema.sql',
    li1: 'li1-schema.sql',
    logset: 'logset-schema.sql',
    clip: 'clip-schema.sql',
  };
  for (const file of files) {
    const sqlite = new DatabaseSync(path.join(sqliteDir, file));
    try {
      for (const [tag, schemaFile] of Object.entries(schemaByTag)) {
        const hit = sqlite.prepare(
          "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        ).get(`__seed_marker_${tag}`);
        if (hit) {
          sqlite.exec(`DROP TABLE __seed_marker_${tag};`);
          sqlite.exec(readFileSync(path.join(outputDir, schemaFile), 'utf8'));
        }
      }
    } finally {
      sqlite.close();
    }
    await yieldToIO();
  }
}

const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
const origin = 'https://releasekit.app';

type AccountWorker = Awaited<ReturnType<typeof createInProcessAccountMiniflare>>;

async function seedSession(
  db: AccountWorker['accountDb'],
  now: number,
  id: string,
  name: string,
  email = `${id}@example.com`,
  developerMode = 0,
) {
  const token = randomBytes(32).toString('base64url');
  const expires = now + 86_400_000;
  await db.prepare(
    "INSERT INTO users(id, email, email_verified_at, display_name, theme, developer_mode, status, webauthn_user_id, created_at, updated_at) VALUES(?, ?, ?, ?, 'dark', ?, 'active', ?, ?, ?)",
  ).bind(id, email, now, name, developerMode, id, now, now).run();
  await db.prepare(
    "INSERT INTO sessions(id, user_id, token_hash, device_name, user_agent, country, created_at, last_used_at, expires_at, absolute_expires_at, revoked_at, authentication_method) VALUES(?, ?, ?, 'E2E', 'Playwright', NULL, ?, ?, ?, ?, NULL, 'passkey')",
  ).bind(randomUUID(), id, sha256Base64Url(token), now, now, expires, expires).run();
  return token;
}

async function withAccountWorker(state: string, run: (worker: AccountWorker) => Promise<void>) {
  const worker = await createInProcessAccountMiniflare(path.join(outputDir, state));
  try {
    await run(worker);
  } finally {
    await worker.mf.dispose();
  }
}

async function createInProcessAccountMiniflare(stateDir: string, authLimit = 200) {
  rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(stateDir, { recursive: true });
  const vars = readBuiltVars();

  const mf = new Miniflare(convertV4MiniflareOptions({
    resourcePersistencePath: stateDir,
    logRequests: false,
    workers: [
      {
        name: 'releasekit-account',
        ...workerModules(),
        compatibilityDate: '2026-12-01',
        compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
        bindings: {
          ...vars,
          INTENT_NAVIGATION_ENABLED: 'false',
          LI1_AI_SEARCH_ENABLED: 'true',
        },
        kvNamespaces: { OAUTH_KV: 'pr2-oauth-kv' },
        d1Databases: {
          DB: 'pr2-account-db',
          BANNER_DB: 'pr2-banner-db',
          LI1_DB: 'pr2-li1-db',
          LOGSET_DB: 'pr2-logset-db',
          CLIP_DB: 'pr2-clip-db',
        },
        r2Buckets: ['MEDIA', 'BANNER_MEDIA', 'CLIP_EVENTS', 'CLIP_SYMBOLS'],
        versionMetadata: 'CF_VERSION_METADATA',
        wrappedBindings: {
          AI: { scriptName: 'ai-spy' },
        },
        ratelimits: {
          AUTH_IP_LIMITER: { namespace_id: '1', simple: { limit: authLimit, period: 60 } },
          OAUTH_REGISTER_IP_LIMITER: { namespace_id: '2', simple: { limit: 200, period: 60 } },
          OAUTH_REGISTER_GLOBAL_LIMITER: { namespace_id: '3', simple: { limit: 200, period: 60 } },
          SSO_TOKEN_IP_LIMITER: { namespace_id: '4', simple: { limit: 200, period: 60 } },
          INTEGRATION_TOKEN_IP_LIMITER: { namespace_id: '5', simple: { limit: 200, period: 60 } },
          INTENT_NAV_USER_LIMITER: { namespace_id: '6', simple: { limit: 200, period: 60 } },
          LOGSET_OPERATION_LIMITER: { namespace_id: '7', simple: { limit: 200, period: 60 } },
          BANNER_OPERATION_LIMITER: { namespace_id: '8', simple: { limit: 200, period: 60 } },
          LI1_OPERATION_LIMITER: { namespace_id: '9', simple: { limit: 200, period: 60 } },
          LI1_READ_LIMITER: { namespace_id: '10', simple: { limit: 200, period: 60 } },
          LI1_AI_SEARCH_LIMITER: { namespace_id: '11', simple: { limit: 200, period: 60 } },
          CLIP_SYMBOL_UPLOAD_LIMITER: { namespace_id: '12', simple: { limit: 200, period: 60 } },
        },
      },
      {
        name: 'ai-spy',
        modules: true,
        compatibilityDate: '2026-12-01',
        script: `
          const prompts = [];
          export default function () {
            return {
              async run(_model, payload) {
                const serialized = JSON.stringify(payload);
                prompts.push(serialized);
                if (serialized.includes('__READ_SPY__')) {
                  return { prompts };
                }
                return {
                  response: JSON.stringify({
                    link: {
                      choice: 'c0',
                      confidence: 0.95,
                      probabilities: { c0: 0.95, none: 0.05 },
                    },
                  }),
                  usage: { prompt_tokens: 42, completion_tokens: 10, total_tokens: 52 },
                };
              }
            };
          }
        `,
      },
    ],
  }));

  const [accountDb, bannerDb, li1Db, logsetDb, clipDb] = await Promise.all([
    mf.getD1Database('DB'),
    mf.getD1Database('BANNER_DB'),
    mf.getD1Database('LI1_DB'),
    mf.getD1Database('LOGSET_DB'),
    mf.getD1Database('CLIP_DB'),
  ]);
  await seedAllFiveD1Schemas(
    { account: accountDb, banner: bannerDb, li1: li1Db, logset: logsetDb, clip: clipDb },
    stateDir,
    outputDir,
  );
  return { mf, accountDb, bannerDb, li1Db, logsetDb, clipDb };
}

test('account logout preserves the session on invalid input and rejects cookie replay after successful logout', () =>
  withAccountWorker('logout-state', async ({ mf, accountDb }) => {
    const now = Date.now();
    const user = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await accountDb.prepare("INSERT INTO users(id,email,email_verified_at,display_name,status,webauthn_user_id,created_at,updated_at) VALUES(?,'logout@example.com',?,'Logout','active',?,?,?)")
      .bind(user, now, user, now, now).run();
    await accountDb.prepare("INSERT INTO sessions(id,user_id,token_hash,device_name,user_agent,created_at,last_used_at,expires_at,absolute_expires_at) VALUES(?,?,?,'test','test',?,?,?,?)")
      .bind(randomUUID(), user, sha256Base64Url(token), now, now, now + 600_000, now + 600_000).run();
    const headers = { Origin: origin, Cookie: '__Host-account_session=' + token, 'Content-Type': 'application/json' };
    const me = () => mf.dispatchFetch(origin + '/api/v1/account/me', { headers });
    expect((await me()).status).toBe(200);
    const logout = (body: string) => mf.dispatchFetch(origin + '/api/v1/auth/logout', {
      method: 'POST', headers, body,
    });
    for (const body of ['', '{}', '{"scope":"local"}', '{"scope":"all","extra":true}']) {
      const rejected = await logout(body);
      expect(rejected.status, body).toBe(body === '' ? 400 : 422);
      expect(await rejected.json()).toMatchObject({
        error: { code: body === '' ? 'INVALID_JSON' : 'VALIDATION_ERROR' },
      });
      expect(rejected.headers.has('Set-Cookie')).toBe(false);
      expect((await me()).status).toBe(200);
    }
    const accepted = await logout(JSON.stringify({ scope: 'all' }));
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get('Set-Cookie')).toContain('__Host-account_session=');
    expect((await me()).status).toBe(401);
  }));

test('[PR2-1] user_authorized circle integration redacts unconsented account PII and revokes tokens on member departure', () =>
  withAccountWorker('pr2-1-state', async ({ mf, accountDb }) => {
    const now = Date.now();
    const circleId = randomUUID();
    const ownerId = randomUUID();
    const targetId = randomUUID();
    const leaverId = randomUUID();
    const ownerSession = await seedSession(accountDb, now, ownerId, 'Owner Name', 'owner@circle.example');
    const targetSession = await seedSession(accountDb, now, targetId, 'Target Private Name', 'private-target@secret-pii.example', 1);
    const leaverSession = await seedSession(accountDb, now, leaverId, 'Leaver Private Name', 'private-leaver@secret-pii.example');

    await accountDb.prepare(
      "INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, 'Consent Circle', 'active', ?, ?)",
    ).bind(circleId, now, now).run();
    await accountDb.prepare(
      "INSERT INTO circle_entitlements(circle_id, external_integrations_enabled, updated_at) VALUES(?, 1, ?)",
    ).bind(circleId, now).run();
    for (const [uid, role] of [[ownerId, 'owner'], [targetId, 'member'], [leaverId, 'member']] as const) {
      await accountDb.prepare(
        "INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, ?, ?)",
      ).bind(circleId, uid, role, now).run();
    }

    const redirectUri = 'https://thirdparty.example/oauth/callback';
    const createRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/circles/${circleId}/clients`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `__Host-account_session=${ownerSession}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: 'Third-Party App',
        description: '',
        mode: 'user_authorized',
        memberOnly: false,
        permissions: ['circle.view'],
        workIds: [],
        redirectUris: [redirectUri],
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json() as { data: { id: string; clientId: string; clientSecret: string } }).data;

    async function authorizeUserToken(sessionTok: string, ipOctet: number) {
      const verifier = randomBytes(32).toString('base64url');
      const challenge = sha256Base64Url(verifier);
      const state = randomBytes(16).toString('hex');
      const authQuery = `?response_type=code&client_id=${encodeURIComponent(created.clientId)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${state}&code_challenge=${challenge}&code_challenge_method=S256`;

      const infoRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/managed-authorization-request${authQuery}`, {
        headers: { Cookie: `__Host-account_session=${sessionTok}` },
      });
      expect(infoRes.status).toBe(200);
      const info = (await infoRes.json() as { data: { configurationUpdatedAt: number } }).data;

      const approveRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/managed-authorization-request`, {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: `__Host-account_session=${sessionTok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          authorizationQuery: authQuery,
          approved: true,
          configurationUpdatedAt: info.configurationUpdatedAt,
        }),
      });
      expect(approveRes.status).toBe(200);
      const redirectTo = (await approveRes.json() as { data: { redirectTo: string } }).data.redirectTo;
      const code = new URL(redirectTo).searchParams.get('code')!;

      const tokRes = await mf.dispatchFetch(`${origin}/integration/v1/token`, {
        method: 'POST',
        headers: {
          'CF-Connecting-IP': `198.51.100.${ipOctet}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: created.clientId,
          client_secret: created.clientSecret,
          code,
          redirect_uri: redirectUri,
          code_verifier: verifier,
        }).toString(),
      });
      expect(tokRes.status).toBe(200);
      return await tokRes.json() as { access_token: string; refresh_token: string };
    }

    const catalog = await mf.dispatchFetch(origin + '/integration/v1/tools/list');
    expect(catalog.status).toBe(200);
    const { data } = await catalog.json() as { data: { tools: Array<{ name: string }> } };
    expect(data.tools.find(tool => tool.name === 'get_account')).toMatchObject({
      requiredScope: 'circles.read', requiredPermissions: { allOf: ['circle.view'] },
    });
    for (const name of ['clip_get_dsn_setup', 'clip_get_plugin_bundle']) {
      expect(data.tools.find(tool => tool.name === name)).toMatchObject({
        requiredScope: 'clip.write', requiredPermissions: { allOf: ['clip.view', 'clip.manage'] },
      });
    }

    const targetTokens = await authorizeUserToken(targetSession, 10);
    const leaverTokens = await authorizeUserToken(leaverSession, 11);

    const getAccount = () => mf.dispatchFetch(`${origin}/integration/v1/tools/call`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${targetTokens.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'get_account', input: {} }),
    });
    expect((await getAccount()).status).toBe(403);
    const groupId = randomUUID();
    await accountDb.batch([
      accountDb.prepare("INSERT INTO permission_groups(id,circle_id,name,description,is_default,is_system,created_at,updated_at) VALUES(?,?,'Viewer','',0,0,?,?)").bind(groupId, circleId, now, now),
      accountDb.prepare("INSERT INTO permission_group_permissions(group_id,permission) VALUES(?,'circle.view')").bind(groupId),
      accountDb.prepare("INSERT INTO member_permission_groups(circle_id,user_id,group_id,assigned_at) VALUES(?,?,?,?)").bind(circleId, targetId, groupId, now),
    ]);
    const getAccRes = await getAccount();
    expect(getAccRes.status).toBe(200);
    const getAccRaw = await getAccRes.text();
    const getAccJson = JSON.parse(getAccRaw) as { data: Record<string, unknown> };
    expect(getAccJson.data).toEqual({ id: targetId });
    expect(getAccRaw).not.toContain('private-target@secret-pii.example');
    expect(getAccRaw).not.toContain('Target Private Name');
    expect(getAccRaw).not.toContain('developerMode');

    const removeRes = await mf.dispatchFetch(`${origin}/api/v1/circles/${circleId}/members/${targetId}`, {
      method: 'DELETE',
      headers: {
        Origin: origin,
        Cookie: `__Host-account_session=${ownerSession}`,
      },
    });
    expect(removeRes.status).toBe(200);

    const postRemoveCall = await mf.dispatchFetch(`${origin}/integration/v1/tools/call`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${targetTokens.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'get_account', input: {} }),
    });
    expect(postRemoveCall.status).toBe(401);

    const postRemoveRefresh = await mf.dispatchFetch(`${origin}/integration/v1/token`, {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': '198.51.100.12',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: created.clientId,
        client_secret: created.clientSecret,
        refresh_token: targetTokens.refresh_token,
      }).toString(),
    });
    expect(postRemoveRefresh.status).toBe(400);

    const leaveRes = await mf.dispatchFetch(`${origin}/api/v1/circles/${circleId}/leave`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `__Host-account_session=${leaverSession}`,
      },
    });
    expect(leaveRes.status).toBe(200);

    const postLeaveRefresh = await mf.dispatchFetch(`${origin}/integration/v1/token`, {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': '198.51.100.13',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: created.clientId,
        client_secret: created.clientSecret,
        refresh_token: leaverTokens.refresh_token,
      }).toString(),
    });
    expect(postLeaveRefresh.status).toBe(400);
  }));

test('[PR2-2] Remote MCP enforces external_integrations_enabled = 1 on consent and live tool execution without breaking WebMCP', () =>
  withAccountWorker('pr2-2-state', async ({ mf, accountDb, li1Db }) => {
    const now = Date.now();
    const userId = randomUUID();
    const enabledCircleId = randomUUID();
    const disabledCircleId = randomUUID();

    const sessionToken = await seedSession(accountDb, now, userId, 'MCP Owner', 'mcp-owner@example.com');

    for (const [cid, cname, extEnabled] of [
      [enabledCircleId, 'Enabled Circle', 1],
      [disabledCircleId, 'Disabled Circle', 0],
    ] as const) {
      await accountDb.prepare(
        "INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, ?, 'active', ?, ?)",
      ).bind(cid, cname, now, now).run();
      await accountDb.prepare(
        "INSERT INTO circle_entitlements(circle_id, external_integrations_enabled, updated_at) VALUES(?, ?, ?)",
      ).bind(cid, extEnabled, now).run();
      await accountDb.prepare(
        "INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, 'owner', ?)",
      ).bind(cid, userId, now).run();
    }

    await li1Db.prepare(
      "INSERT INTO links(id, circle_id, work_id, code, destination_url, forward_query, memo, source, created_by_user_id, created_at, updated_at) VALUES(?, ?, NULL, 'sec1234', 'https://secret.example/after-disable', 0, 'Secret memo', 'manual', ?, ?, ?)",
    ).bind(randomUUID(), enabledCircleId, userId, now, now).run();

    const redirectUri = `${origin}/oauth/e2e-callback`;
    const regRes = await mf.dispatchFetch(`${origin}/oauth/register`, {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.20', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: 'MCP Entitlement Audit',
        redirect_uris: [redirectUri],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      }),
    });
    expect(regRes.status).toBe(201);
    const { client_id: clientId } = await regRes.json() as { client_id: string };

    const verifier = randomBytes(32).toString('base64url');
    const authParams = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUri,
      scope: 'account.read account.write circles.read links.read',
      state: randomBytes(16).toString('hex'),
      code_challenge: sha256Base64Url(verifier),
      code_challenge_method: 'S256',
      resource: `${origin}/mcp`,
    });

    const getConsentRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/authorization-request?${authParams.toString()}`, {
      headers: { Cookie: `__Host-account_session=${sessionToken}` },
    });
    expect(getConsentRes.status).toBe(200);
    const consentData = (await getConsentRes.json() as { data: { circles: Array<{ id: string }> } }).data;
    expect(consentData.circles.map((c) => c.id)).toEqual([enabledCircleId]);

    const deniedDisabledSelect = await mf.dispatchFetch(`${origin}/api/v1/integrations/authorization-request`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `__Host-account_session=${sessionToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        authorizationQuery: `?${authParams.toString()}`,
        approved: true,
        scopes: ['account.read', 'account.write', 'circles.read', 'links.read'],
        circleIds: [disabledCircleId],
      }),
    });
    expect(deniedDisabledSelect.status).toBe(422);

    const authorization = randomBytes(32).toString('base64url');
    await accountDb.prepare(`INSERT INTO sensitive_action_authorizations
      (token_hash,user_id,session_id,action,method,created_at,expires_at)
      SELECT ?,user_id,id,'mcp_authorize','passkey',?,? FROM sessions WHERE token_hash=?`)
      .bind(sha256Base64Url(authorization), now, now + 120_000, sha256Base64Url(sessionToken)).run();
    const approveRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/authorization-request`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `__Host-account_session=${sessionToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        authorizationQuery: `?${authParams.toString()}`,
        approved: true,
        scopes: ['account.read', 'account.write', 'circles.read', 'links.read'],
        circleIds: [enabledCircleId],
        authorization,
      }),
    });
    expect(approveRes.status).toBe(200);
    const code = new URL((await approveRes.json() as { data: { redirectTo: string } }).data.redirectTo).searchParams.get('code')!;

    const tokRes = await mf.dispatchFetch(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.21', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        client_id: clientId,
        code,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: `${origin}/mcp`,
      }).toString(),
    });
    expect(tokRes.status).toBe(200);
    const { access_token: mcpToken } = await tokRes.json() as { access_token: string };

    const home = await callMcpToolViaMiniflare(mf, mcpToken, 'update_account', { defaultHomeService: 'clip' }, 10);
    expect(home.payload).toMatchObject({ updated: true, defaultHomeService: 'clip' });
    const profile = await callMcpToolViaMiniflare(mf, mcpToken, 'get_account', {}, 11);
    expect(profile.payload.defaultHomeService).toBe('clip');

    const beforeDisableLinks = await callMcpToolViaMiniflare(mf, mcpToken, 'li1_list_links', { circleId: enabledCircleId }, 1);
    expect(beforeDisableLinks.isError).toBe(false);

    await accountDb.prepare(
      'UPDATE circle_entitlements SET external_integrations_enabled = 0, updated_at = ? WHERE circle_id = ?',
    ).bind(now + 1000, enabledCircleId).run();

    const listCirclesRes = await mf.dispatchFetch(`${origin}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${mcpToken}`,
        Accept: 'application/json, text/event-stream',
        'Content-Type': 'application/json',
        'MCP-Protocol-Version': '2026-07-28',
        'Mcp-Method': 'tools/call',
        'Mcp-Name': 'list_circles',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'list_circles',
          arguments: {},
          _meta: {
            'io.modelcontextprotocol/protocolVersion': '2026-07-28',
            'io.modelcontextprotocol/clientCapabilities': {},
          },
        },
      }),
    });
    expect(listCirclesRes.status).toBe(200);
    const listCirclesRpc = await parseMcpFetchResponse(listCirclesRes) as {
      result?: { isError?: boolean; content?: Array<{ text?: string }> };
    };
    expect(JSON.parse(listCirclesRpc.result?.content?.[0]?.text ?? '[]')).toEqual([]);

    const afterDisableCircle = await callMcpToolViaMiniflare(mf, mcpToken, 'get_circle', { circleId: enabledCircleId }, 3);
    expect(afterDisableCircle.isError).toBe(true);

    const afterDisableLinks = await callMcpToolViaMiniflare(mf, mcpToken, 'li1_list_links', { circleId: enabledCircleId }, 4);
    expect(afterDisableLinks.isError).toBe(true);
    expect(JSON.stringify(afterDisableLinks.payload)).not.toContain('https://secret.example/after-disable');

    const webMcpRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/webmcp/call`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `__Host-account_session=${sessionToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'list_circles', input: {} }),
    });
    expect(webMcpRes.status).toBe(200);
    const webMcpCircles = (await webMcpRes.json() as { data: Array<{ id: string }> }).data;
    expect(webMcpCircles.map((c) => c.id).sort()).toEqual([disabledCircleId, enabledCircleId].sort());
  }));

test('[PR2-3] Work-scoped and least-privilege integration.manage callers cannot leak out-of-scope integrations, guides, member usage PII, or mutate circle settings', () =>
  withAccountWorker('pr2-3-state', async ({ mf, accountDb }) => {
    const now = Date.now();
    const circleId = randomUUID();
    const workA = randomUUID();
    const workB = randomUUID();
    const ownerId = randomUUID();
    const limitedMemberId = randomUUID();
    const groupId = randomUUID();
    const ownerSession = await seedSession(accountDb, now, ownerId, 'Confidential Owner Name', 'owner-secret@circle.example');
    const limitedSession = await seedSession(accountDb, now, limitedMemberId, 'Limited Integration Manager', 'limited@circle.example');

    await accountDb.prepare(
      "INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, 'Scope Circle', 'active', ?, ?)",
    ).bind(circleId, now, now).run();
    await accountDb.prepare(
      "INSERT INTO circle_entitlements(circle_id, external_integrations_enabled, monthly_api_mcp_request_limit, updated_at) VALUES(?, 1, 5000, ?)",
    ).bind(circleId, now).run();
    await accountDb.prepare("INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, 'owner', ?)").bind(circleId, ownerId, now).run();
    await accountDb.prepare("INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, 'member', ?)").bind(circleId, limitedMemberId, now).run();
    await accountDb.prepare(
      "INSERT INTO permission_groups(id, circle_id, name, description, is_default, is_system, created_at, updated_at) VALUES(?, ?, 'Integration Only', '', 0, 0, ?, ?)",
    ).bind(groupId, circleId, now, now).run();
    await accountDb.prepare("INSERT INTO permission_group_permissions(group_id, permission) VALUES(?, 'circle.view')").bind(groupId).run();
    await accountDb.prepare("INSERT INTO permission_group_permissions(group_id, permission) VALUES(?, 'integration.manage')").bind(groupId).run();
    await accountDb.prepare("INSERT INTO member_permission_groups(circle_id, user_id, group_id, assigned_at) VALUES(?, ?, ?, ?)").bind(circleId, limitedMemberId, groupId, now).run();

    await accountDb.prepare("INSERT INTO works(id, circle_id, name, status, created_at, updated_at) VALUES(?, ?, 'Work A', 'active', ?, ?)").bind(workA, circleId, now, now).run();
    await accountDb.prepare("INSERT INTO works(id, circle_id, name, status, created_at, updated_at) VALUES(?, ?, 'Work B Secret', 'active', ?, ?)").bind(workB, circleId, now, now).run();

    async function createIntegration(name: string, permissions: string[], workIds: string[], mode: 'service_account' | 'user_authorized' = 'service_account') {
      const res = await mf.dispatchFetch(`${origin}/api/v1/integrations/circles/${circleId}/clients`, {
        method: 'POST',
        headers: {
          Origin: origin,
          Cookie: `__Host-account_session=${ownerSession}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name,
          description: '',
          mode,
          memberOnly: false,
          permissions,
          workIds,
          redirectUris: mode === 'user_authorized' ? ['https://example.com/cb'] : [],
        }),
      });
      expect(res.status).toBe(201);
      return (await res.json() as { data: { id: string; clientId: string; clientSecret: string } }).data;
    }

    const ownerWide = await createIntegration('Owner Wide Secret', ['circle.delete', 'circle.manage', 'work.view'], []);
    const workBOnly = await createIntegration('Work B Secret Integration', ['work.view', 'link.view'], [workB]);
    const workAManager = await createIntegration(
      'Work A Scoped Manager',
      ['integration.manage', 'circle.manage', 'circle.delete', 'member.view', 'member.invite', 'member.manage', 'permission.manage', 'work.view', 'link.view'],
      [workA],
    );
    const workAChild = await createIntegration('Work A Child', ['work.view'], [workA]);
    const manageable = await createIntegration('Integration Manager', ['integration.manage'], [], 'user_authorized');

    function expectHiddenCreators(raw: string, expectedIds: string[]) {
      expect(raw).not.toContain(ownerId);
      expect(raw).not.toContain('Confidential Owner Name');
      expect(raw).not.toContain('isFormerMember');
      const { data } = JSON.parse(raw);
      expect(data).toHaveLength(expectedIds.length);
      for (const id of expectedIds) expect(data).toContainEqual(expect.objectContaining({ id, createdBy: null }));
    }

    const period = new Date(now + 9 * 3600_000).toISOString().slice(0, 7);
    await accountDb.prepare(
      "INSERT INTO circle_api_mcp_usage(circle_id, period, actor_kind, actor_id, transport, request_count) VALUES(?, ?, 'user', ?, 'remote_mcp', 17)",
    ).bind(circleId, period, ownerId).run();
    await accountDb.prepare(
      "INSERT INTO circle_api_mcp_usage(circle_id, period, actor_kind, actor_id, transport, request_count) VALUES(?, ?, 'integration', ?, 'integration_api', 23)",
    ).bind(circleId, period, ownerWide.id).run();
    await accountDb.prepare(
      "INSERT INTO circle_api_mcp_usage(circle_id, period, actor_kind, actor_id, transport, request_count) VALUES(?, ?, 'integration', ?, 'integration_api', 5)",
    ).bind(circleId, period, workAChild.id).run();

    const tokRes = await mf.dispatchFetch(`${origin}/integration/v1/token`, {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.30', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: workAManager.clientId,
        client_secret: workAManager.clientSecret,
      }).toString(),
    });
    expect(tokRes.status).toBe(200);
    const scopedToken = (await tokRes.json() as { access_token: string }).access_token;

    async function callScopedTool(name: string, input: Record<string, unknown>, token = scopedToken) {
      const res = await mf.dispatchFetch(`${origin}/integration/v1/tools/call`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, input }),
      });
      const raw = await res.text();
      return { status: res.status, raw, json: JSON.parse(raw) as { data?: unknown; error?: { code: string } } };
    }

    const scopedList = await callScopedTool('list_circle_integrations', { circleId });
    expect(scopedList.status).toBe(200);
    expect(scopedList.raw).not.toContain(ownerWide.clientId);
    expect(scopedList.raw).not.toContain(workBOnly.clientId);
    expect(scopedList.raw).not.toContain(workB);
    expectHiddenCreators(scopedList.raw, [workAChild.id, workAManager.id]);

    const scopedClients = await mf.dispatchFetch(`${origin}/api/v1/integrations/circles/${circleId}/clients`, {
      headers: { Authorization: `Bearer ${scopedToken}` },
    });
    expect(scopedClients.status).toBe(401);
    const denied = await scopedClients.text();
    expect(denied).not.toContain(ownerId);
    expect(denied).not.toContain('Confidential Owner Name');

    expect((await callScopedTool('get_circle_integration_guide', { circleId, integrationId: ownerWide.id })).status).toBe(403);
    expect((await callScopedTool('get_circle_integration_guide', { circleId, integrationId: workBOnly.id })).status).toBe(403);
    expect((await callScopedTool('get_circle_integration_guide', { circleId, integrationId: workAChild.id })).status).toBe(200);

    const memberClientsRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/circles/${circleId}/clients`, {
      headers: { Cookie: `__Host-account_session=${limitedSession}` },
    });
    expect(memberClientsRes.status).toBe(200);
    const memberClientsRaw = await memberClientsRes.text();
    expect(memberClientsRaw).not.toContain(ownerWide.clientId);
    expect(memberClientsRaw).not.toContain(workBOnly.clientId);
    expectHiddenCreators(memberClientsRaw, [manageable.id]);

    const grantId = randomUUID();
    const memberToken = randomBytes(32).toString('base64url');
    await accountDb.prepare(
      'INSERT INTO circle_integration_user_grants(id,integration_id,user_id,created_at,member_only,all_works) VALUES(?,?,?,?,0,1)',
    ).bind(grantId, manageable.id, limitedMemberId, now).run();
    await accountDb.prepare(
      'INSERT INTO circle_integration_user_grant_permissions(grant_id,permission) SELECT ?,permission FROM circle_integration_permissions WHERE integration_id=?',
    ).bind(grantId, manageable.id).run();
    await accountDb.prepare(
      'INSERT INTO circle_integration_tokens(token_hash,integration_id,grant_id,user_id,created_at,expires_at) VALUES(?,?,?,?,?,?)',
    ).bind(sha256Base64Url(memberToken), manageable.id, grantId, limitedMemberId, now, now + 600_000).run();
    const memberList = await callScopedTool('list_circle_integrations', { circleId }, memberToken);
    expect(memberList.status).toBe(200);
    expectHiddenCreators(memberList.raw, [manageable.id]);

    const memberEscalatedGuide = await mf.dispatchFetch(
      `${origin}/api/v1/integrations/circles/${circleId}/clients/${ownerWide.id}/guide`,
      { headers: { Cookie: `__Host-account_session=${limitedSession}` } },
    );
    expect(memberEscalatedGuide.status).toBe(403);

    const scopedUsage = await callScopedTool('get_circle_api_mcp_usage', { circleId });
    expect(scopedUsage.status).toBe(200);
    expect(scopedUsage.raw).not.toContain(ownerId);
    expect(scopedUsage.raw).not.toContain('Confidential Owner Name');
    expect(scopedUsage.raw).not.toContain(ownerWide.id);
    expect(scopedUsage.raw).not.toContain('Owner Wide Secret');
    expect(scopedUsage.raw).toContain(workAChild.id);

    const limitedUsageRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/circles/${circleId}/usage`, {
      headers: { Cookie: `__Host-account_session=${limitedSession}` },
    });
    expect(limitedUsageRes.status).toBe(200);
    const limitedUsageRaw = await limitedUsageRes.text();
    expect(limitedUsageRaw).not.toContain(ownerId);
    expect(limitedUsageRaw).not.toContain('Confidential Owner Name');

    const ownerUsageRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/circles/${circleId}/usage`, {
      headers: { Cookie: `__Host-account_session=${ownerSession}` },
    });
    expect(ownerUsageRes.status).toBe(200);
    expect(await ownerUsageRes.text()).toContain('Confidential Owner Name');

    const updCircle = await callScopedTool('update_circle', { circleId, name: 'Hijacked Circle Name' });
    expect(updCircle.status).toBe(403);
    expect(updCircle.json.error?.code).toBe('WORK_SCOPE_RESTRICTED');

    const delCircle = await callScopedTool('delete_circle', { circleId });
    expect(delCircle.status).toBe(403);
    expect(delCircle.json.error?.code).toBe('WORK_SCOPE_RESTRICTED');

    for (const [toolName, toolInput] of [
      ['list_circle_members', { circleId }],
      ['list_circle_permission_groups', { circleId }],
      ['list_circle_invitations', { circleId }],
      ['create_circle_permission_group', { circleId, name: 'Escalate', description: '', permissions: ['work.view'] }],
      ['create_circle_invitation', { circleId, role: 'member', maxUses: 1, expiresInHours: 24 }],
    ] as const) {
      const blocked = await callScopedTool(toolName, toolInput);
      expect(blocked.status, `${toolName} work-scoped`).toBe(403);
      expect(blocked.json.error?.code).toBe('WORK_SCOPE_RESTRICTED');
    }
  }));

test('[PR2-4] Banner Hub tools and navigation search enforce work.view, and li1 assistLinkSearch enforces workScoped', () =>
  withAccountWorker('pr2-4-state', async ({ mf, accountDb, bannerDb, li1Db }) => {
    const now = Date.now();
    const circleId = randomUUID();
    const workA = randomUUID();
    const workB = randomUUID();
    const ownerId = randomUUID();
    const noWorkViewUserId = randomUUID();
    const groupId = randomUUID();
    const ownerSession = await seedSession(accountDb, now, ownerId, 'Hub User', 'owner-hub@example.com');
    const noWorkViewSession = await seedSession(accountDb, now, noWorkViewUserId, 'Hub User', 'noworkview@example.com');

    await accountDb.prepare("INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, 'Hub Circle', 'active', ?, ?)").bind(circleId, now, now).run();
    await accountDb.prepare("INSERT INTO circle_entitlements(circle_id, external_integrations_enabled, updated_at) VALUES(?, 1, ?)").bind(circleId, now).run();
    await accountDb.prepare("INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, 'owner', ?)").bind(circleId, ownerId, now).run();
    await accountDb.prepare("INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, 'member', ?)").bind(circleId, noWorkViewUserId, now).run();

    await accountDb.prepare(
      "INSERT INTO permission_groups(id, circle_id, name, description, is_default, is_system, created_at, updated_at) VALUES(?, ?, 'Banner Without WorkView', '', 0, 0, ?, ?)",
    ).bind(groupId, circleId, now, now).run();
    await accountDb.prepare("INSERT INTO permission_group_permissions(group_id, permission) VALUES(?, 'circle.view')").bind(groupId).run();
    await accountDb.prepare("INSERT INTO permission_group_permissions(group_id, permission) VALUES(?, 'banner.view')").bind(groupId).run();
    await accountDb.prepare("INSERT INTO member_permission_groups(circle_id, user_id, group_id, assigned_at) VALUES(?, ?, ?, ?)").bind(circleId, noWorkViewUserId, groupId, now).run();

    await accountDb.prepare("INSERT INTO works(id, circle_id, name, status, created_at, updated_at) VALUES(?, ?, 'Work A', 'active', ?, ?)").bind(workA, circleId, now, now).run();
    await accountDb.prepare("INSERT INTO works(id, circle_id, name, status, created_at, updated_at) VALUES(?, ?, 'Work B', 'active', ?, ?)").bind(workB, circleId, now, now).run();

    const secretBannerId = randomUUID();
    await bannerDb.prepare(
      "INSERT INTO notes(circle_id, scope, target_id, body, created_by_user_id, created_at, updated_at) VALUES(?, 'circle', ?, 'SecretInternalCircleMemo999', ?, ?, ?)",
    ).bind(circleId, circleId, ownerId, now, now).run();
    await bannerDb.prepare(
      "INSERT INTO banners(id, scope, circle_id, work_id, name, paused, priority, starts_at, ends_at, created_by_user_id, created_at, updated_at, excluded_work_ids_json) VALUES(?, 'circle', ?, NULL, 'SecretCircleBannerName999', 0, 10, NULL, NULL, ?, ?, ?, ?)",
    ).bind(secretBannerId, circleId, ownerId, now, now, JSON.stringify([workB])).run();
    await bannerDb.prepare(
      "INSERT INTO banner_variants(banner_id, locale, use_default_content, destination_url, media_key, media_type, content_type, file_name, byte_size, created_at, updated_at) VALUES(?, 'ja', 0, 'https://secret-banner-dest.example/promo', 'media-key-1', 'image', 'image/png', 'b.png', 128, ?, ?)",
    ).bind(secretBannerId, now, now).run();

    await li1Db.prepare(
      "INSERT INTO links(id, circle_id, work_id, code, destination_url, forward_query, memo, source, created_by_user_id, created_at, updated_at) VALUES(?, ?, ?, 'worka01', 'https://allowed-a.example/item', 0, 'AllowedWorkALinkMemo', 'manual', ?, ?, ?)",
    ).bind(randomUUID(), circleId, workA, ownerId, now, now).run();
    await li1Db.prepare(
      "INSERT INTO links(id, circle_id, work_id, code, destination_url, forward_query, memo, source, created_by_user_id, created_at, updated_at) VALUES(?, ?, ?, 'workb01', 'https://ungranted-b.example/secret', 0, 'SecretUngrantedWorkBMemo999', 'manual', ?, ?, ?)",
    ).bind(randomUUID(), circleId, workB, ownerId, now, now).run();

    async function serviceToken(name: string, permissions: string[], workIds: string[], ip: string) {
      const registration = await mf.dispatchFetch(`${origin}/api/v1/integrations/circles/${circleId}/clients`, {
        method: 'POST',
        headers: { Origin: origin, Cookie: `__Host-account_session=${ownerSession}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          description: '',
          mode: 'service_account',
          memberOnly: false,
          permissions,
          workIds,
          redirectUris: [],
        }),
      });
      expect(registration.status).toBe(201);
      const client = (await registration.json() as { data: { clientId: string; clientSecret: string } }).data;
      const issued = await mf.dispatchFetch(`${origin}/integration/v1/token`, {
        method: 'POST',
        headers: { 'CF-Connecting-IP': ip, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: client.clientId,
          client_secret: client.clientSecret,
        }).toString(),
      });
      expect(issued.status).toBe(200);
      return (await issued.json() as { access_token: string }).access_token;
    }
    const noWorkViewTok = await serviceToken('Banner No WorkView', ['banner.view'], [], '198.51.100.40');

    for (const toolName of ['banner_get_note', 'banner_list_circle_banners', 'banner_list_banners']) {
      const res = await mf.dispatchFetch(`${origin}/integration/v1/tools/call`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${noWorkViewTok}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: toolName, input: { circleId } }),
      });
      const raw = await res.text();
      expect(res.status, `${toolName} without work.view: ${raw}`).toBe(403);
      expect(raw).not.toContain('SecretInternalCircleMemo999');
      expect(raw).not.toContain('SecretCircleBannerName999');
      expect(raw).not.toContain(workB);
    }

    const navSearchRes = await mf.dispatchFetch(`${origin}/api/v1/navigation/search`, {
      method: 'POST',
      headers: {
        Origin: origin,
        Cookie: `__Host-account_session=${noWorkViewSession}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: 'SecretCircleBannerName999',
        context: { circleId, workId: null },
        limit: 10,
      }),
    });
    expect(navSearchRes.status).toBe(200);
    const navSearchRaw = await navSearchRes.text();
    const navSearchJson = JSON.parse(navSearchRaw) as { data: { services: Record<string, string>; results: unknown[] } };
    expect(navSearchJson.data.services.banner).toBe('forbidden');
    expect(navSearchRaw).not.toContain('SecretCircleBannerName999');

    const workALi1Tok = await serviceToken('Work A LI1 Assist', ['work.view', 'link.view'], [workA], '198.51.100.41');

    const ungrantedListRes = await mf.dispatchFetch(`${origin}/integration/v1/tools/call`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${workALi1Tok}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'li1_list_links',
        input: { circleId, query: 'SecretUngrantedWorkBMemo999' },
      }),
    });
    expect(ungrantedListRes.status).toBe(200);
    expect(await ungrantedListRes.text()).not.toContain('SecretUngrantedWorkBMemo999');

    const bundledAssistPath = path.join(outputDir, 'pr2-4-link-assist.mjs');
    buildSync({
      stdin: {
        resolveDir: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../../packages'),
        contents: `
          export { assistLinkSearch } from './li1-core/src/link-assist';
          export { exportLinksCsv } from './li1-core/src/links';
          export { listBanners, listWorkBanners } from './banner-core/src/banner-catalog';
        `,
      },
      bundle: true,
      format: 'esm',
      platform: 'node',
      outfile: bundledAssistPath,
    });
    type AssistResultShape = {
      outcome: string;
      candidates: number;
      links: Array<{ code: string }>;
    };
    const { assistLinkSearch, exportLinksCsv, listBanners, listWorkBanners } = (await import(pathToFileURL(bundledAssistPath).href)) as {
      exportLinksCsv: (runtime: unknown, authorization: unknown, circleId: string) => Promise<string>;
      listBanners: (runtime: unknown, authorization: unknown) => Promise<Array<{ id: string }>>;
      listWorkBanners: (runtime: unknown, authorization: unknown, workId: string) => Promise<unknown>;
      assistLinkSearch: (
        runtime: unknown,
        authorization: unknown,
        input: { circleId: string; workId?: string; query: string },
      ) => Promise<AssistResultShape>;
    };

    const aiPrompts: string[] = [];
    const li1Runtime = {
      db: li1Db,
      shortOrigin: 'https://links.releasekit.example.com',
      publicOrigin: 'https://li1.releasekit.example.com',
      bannerPublicOrigin: 'https://banner.releasekit.example.com',
      logsetPublicOrigin: 'https://logset.releasekit.example.com',
      aiSearchEnabled: true,
      aiSearchMonthlyInputTokens: 3_000_000,
      aiSearchDailyInputTokens: 110_000,
      ai: {
        async run(_model: string, payload: unknown) {
          aiPrompts.push(JSON.stringify(payload));
          const modelName = (payload as { model: string }).model;
          return {
            model: modelName,
            answers: {
              link: {
                type: 'choice',
                choice: 'link_1',
                confidence: 0.95,
                probabilities: { link_1: 0.95, none: 0.05 },
              },
            },
            usage: { input_tokens: 42, output_tokens: 8 },
          };
        },
      },
      async limitOperation() {},
      async limitRead() {},
      async limitAiSearch() {},
      async purgeShortCodeCache() {},
    };
    const scopedAuth = {
      account: {
        id: 'int-work-a',
        email: 'integration@releasekit.app',
        displayName: 'Work A LI1 Assist',
        avatarUrl: null,
        theme: 'system' as const,
      },
      circles: [
        {
          id: circleId,
          name: 'Hub Circle',
          role: 'integration' as const,
          permissions: ['link.view' as const],
          works: [{ id: workA, name: 'Work A' }],
          workScoped: true,
        },
      ],
    };

    const csv = await exportLinksCsv(li1Runtime, scopedAuth, circleId);
    expect(csv.trimEnd().split('\r\n')).toHaveLength(2);
    expect(csv).toContain('AllowedWorkALinkMemo,Work A,');
    expect(csv).not.toContain('SecretUngrantedWorkBMemo999');

    const allowedBannerId = randomUUID();
    for (const [id, workId] of [[allowedBannerId, workA], [randomUUID(), workB]] as const) {
      await bannerDb.prepare(
        "INSERT INTO banners(id, scope, circle_id, work_id, priority, created_by_user_id, created_at, updated_at) VALUES(?, 'work', ?, ?, 1, ?, ?, ?)",
      ).bind(id, circleId, workId, ownerId, now, now).run();
    }
    const bannerRuntime = { db: bannerDb, publicOrigin: origin, previewPathPrefix: '/api/v1/banner' };
    const bannerAuth = {
      account: scopedAuth.account,
      circles: scopedAuth.circles.map(circle => ({ ...circle, permissions: ['banner.view'] })),
    };
    expect((await listBanners(bannerRuntime, bannerAuth)).map(banner => banner.id)).toEqual([allowedBannerId]);
    await expect(listWorkBanners(bannerRuntime, bannerAuth, workB)).rejects.toMatchObject({ status: 404, code: 'WORK_NOT_FOUND' });

    const ungrantedAssist = await assistLinkSearch(li1Runtime, scopedAuth, {
      circleId,
      query: 'SecretUngrantedWorkBMemo999',
    });
    expect(ungrantedAssist).toEqual({
      outcome: 'no_candidates',
      candidates: 0,
      links: [],
    });
    expect(aiPrompts).toEqual([]);

    const allowedAssist = await assistLinkSearch(li1Runtime, scopedAuth, {
      circleId,
      query: 'AllowedWorkALinkMemo',
    });
    expect(allowedAssist.outcome).toBe('ranked');
    expect(allowedAssist.candidates).toBe(1);
    expect(allowedAssist.links.map((item: { code: string }) => item.code)).toEqual(['worka01']);
    expect(aiPrompts.length).toBe(1);
    expect(aiPrompts[0]).not.toContain('SecretUngrantedWorkBMemo999');
  }));

async function seedRestrictedMember(db: AccountWorker['accountDb'], permissions: string[]) {
  const now = Date.now();
  const user = randomUUID(), circle = randomUUID(), group = randomUUID();
  const token = await seedSession(db, now, user, 'Member');
  const sql = (query: string, ...args: (string | number)[]) => db.prepare(query).bind(...args).run();
  await sql("INSERT INTO circles(id,name,status,created_at,updated_at) VALUES(?,'Test','active',?,?)", circle, now, now);
  await sql('INSERT INTO circle_entitlements(circle_id,updated_at) VALUES(?,?)', circle, now);
  await sql("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES(?,?,'member',?)", circle, user, now);
  await sql("INSERT INTO permission_groups(id,circle_id,name,created_at,updated_at) VALUES(?,?,'Limited',?,?)", group, circle, now, now);
  await sql('INSERT INTO member_permission_groups(circle_id,user_id,group_id,assigned_at) VALUES(?,?,?,?)', circle, user, group, now);
  const grant = (permission: string) => sql('INSERT INTO permission_group_permissions(group_id,permission) VALUES(?,?)', group, permission);
  for (const permission of permissions) await grant(permission);
  const headers = { Origin: origin, Cookie: '__Host-account_session=' + token, 'Content-Type': 'application/json' };
  return { user, circle, now, sql, grant, headers };
}

async function seedLogsetOutputs(accountDb: AccountWorker['accountDb'], logsetDb: AccountWorker['logsetDb'], circle: string, user: string) {
  const now = Date.now();
  const lastWork = randomUUID();
  const rows = Array.from({ length: 105 }, (_, i) => ({
    work: i === 0 ? lastWork : randomUUID(),
    id: randomUUID(),
    updated: now + Math.floor((i + 1) / 2),
  }));
  await accountDb.batch(rows.map(({ work }) => accountDb.prepare(
    "INSERT INTO works(id,circle_id,name,status,created_at,updated_at) VALUES(?,?,?,'active',?,?)",
  ).bind(work, circle, work, now, now)));
  await logsetDb.batch(rows.flatMap(({ work, id, updated }) => [
    logsetDb.prepare(`INSERT INTO work_language_receipts
      (work_id,circle_id,revision,primary_locale,locales_json,payload_hash,write_active,applied_at)
      VALUES(?,?,0,'ja','["ja"]',?,1,?)`).bind(work, circle, createHash('sha256').update(work).digest('hex'), now),
    logsetDb.prepare(`INSERT INTO changelog_outputs
      (id,public_id,circle_id,circle_name,work_id,work_name,name,primary_locale,enabled_locales_json,created_by_user_id,created_at,updated_at)
      VALUES(?,?,?,'Test',?,'Work','Work','ja','["ja"]',?,?,?)`)
      .bind(id, randomBytes(8).toString('hex'), circle, work, user, now, updated),
  ]));
  await logsetDb.prepare('UPDATE work_language_receipts SET write_active=0 WHERE circle_id=?').bind(circle).run();
  rows.sort((a, b) => b.updated - a.updated || b.id.localeCompare(a.id));
  return { ids: rows.map(row => row.id), lastWork, otherWork: rows[0]?.work };
}

test('Logset pages authorized outputs before loading the selected work detail', () =>
  withAccountWorker('logset-pages', async ({ mf, accountDb, logsetDb }) => {
    const { user, circle, now, sql, headers } = await seedRestrictedMember(accountDb, ['work.view', 'logset.view']);
    const { ids, lastWork, otherWork } = await seedLogsetOutputs(accountDb, logsetDb, circle, user);
    const get = (path: string) => mf.dispatchFetch(origin + '/api/v1/logset/' + path, { headers });
    const list = async (query: string) => {
      const res = await get('outputs?' + query);
      expect(res.status).toBe(200);
      return (await res.json() as { data: { id: string }[] }).data.map(output => output.id);
    };
    expect(await list('offset=0')).toEqual(ids.slice(0, 100));
    expect(await list('circleId=' + circle + '&offset=100')).toEqual(ids.slice(100));
    expect(await list('circleId=' + randomUUID())).toEqual([]);
    expect(await list('workId=' + lastWork)).toEqual([ids.at(-1)]);
    expect(await list('workId=' + lastWork + '&offset=1')).toEqual([]);
    for (const offset of ['-1', 'abc', '1.5', '9007199254740992']) {
      const res = await get('outputs?offset=' + offset);
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ error: { code: 'INVALID_OFFSET' } });
    }
    const bootstrap = await get(`bootstrap?circle=${circle}&work=${lastWork}`);
    expect(await bootstrap.json()).toMatchObject({ data: {
      outputs: ids.slice(0, 100).map(id => ({ id })),
      detail: { output: { id: ids.at(-1) } },
    } });

    const service = randomUUID(), token = randomBytes(32).toString('base64url');
    await sql('UPDATE circle_entitlements SET external_integrations_enabled=1 WHERE circle_id=?', circle);
    await sql(`INSERT INTO circle_integrations(id,circle_id,name,description,mode,member_only,client_id,redirect_uris_json,status,created_by,created_at,updated_at)
      VALUES(?,?,'Service','','service_account',0,?,'[]','active',?,?,?)`, service, circle, randomUUID(), user, now, now);
    await sql("INSERT INTO circle_integration_permissions(integration_id,permission) VALUES(?,'work.view'),(?,'logset.view')", service, service);
    await sql('INSERT INTO circle_integration_works(integration_id,circle_id,work_id) VALUES(?,?,?)', service, circle, lastWork);
    await sql('INSERT INTO circle_integration_tokens(token_hash,integration_id,created_at,expires_at) VALUES(?,?,?,?)',
      sha256Base64Url(token), service, now, now + 600_000);
    const scoped = (workId?: string) => mf.dispatchFetch(origin + '/integration/v1/tools/call', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'logset_list_changelog_outputs', input: { circleId: circle, workId } }),
    });
    expect(await (await scoped()).json()).toMatchObject({ data: [{ id: ids.at(-1) }] });
    expect(await (await scoped(otherWork)).json()).toMatchObject({ data: [] });
  }));

test('Logset fixed links require link creation permission before issuance', () =>
  withAccountWorker('logset-link', async ({ mf, accountDb, logsetDb, li1Db }) => {
    const { user, circle, now, sql, grant, headers } = await seedRestrictedMember(accountDb, ['work.view', 'logset.view', 'logset.create']);
    const work = randomUUID(), output = randomUUID();
    await sql("INSERT INTO works(id,circle_id,name,status,created_at,updated_at) VALUES(?,?,'Work','active',?,?)", work, circle, now, now);
    const hash = createHash('sha256').update(JSON.stringify({ circleId: circle, workId: work, primaryLocale: 'ja', locales: ['ja'] })).digest('hex');
    await logsetDb.prepare(`INSERT INTO work_language_receipts
      (work_id,circle_id,revision,operation_id,primary_locale,locales_json,payload_hash,write_active,applied_at)
      VALUES(?,?,0,NULL,'ja','["ja"]',?,1,?)`).bind(work, circle, hash, now).run();
    await logsetDb.prepare(`INSERT INTO changelog_outputs
      (id,public_id,circle_id,circle_name,work_id,work_name,name,primary_locale,enabled_locales_json,created_by_user_id,created_at,updated_at)
      VALUES(?,'abcd1234abcd1234',?,'Test',?,'Work','Work','ja','["ja"]',?,?,?)`)
      .bind(output, circle, work, user, now, now).run();
    await logsetDb.prepare('UPDATE work_language_receipts SET write_active=0 WHERE work_id=?').bind(work).run();
    const issue = () => mf.dispatchFetch(origin + '/api/v1/logset/outputs/' + output + '/li1-link', { method: 'POST', headers, body: '{}' });
    const count = () => li1Db.prepare('SELECT COUNT(*) AS n FROM links').first('n');
    const denied = await issue();
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: 'PERMISSION_DENIED' } });
    expect(await count()).toBe(0);
    await grant('link.create');
    const issued = await issue();
    expect(issued.status, await issued.text()).toBe(201);
    expect(await count()).toBe(1);
  }));

test('member edits and removals require the target member’s current permissions', () =>
  withAccountWorker('member-authority', async ({ mf, accountDb }) => {
    const { circle, now, sql, grant, headers } = await seedRestrictedMember(accountDb, ['member.manage']);
    const target = randomUUID(), group = randomUUID();
    await seedSession(accountDb, now, target, 'Target');
    await sql("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES(?,?,'member',?)", circle, target, now);
    await sql("INSERT INTO permission_groups(id,circle_id,name,created_at,updated_at) VALUES(?,?,'High',?,?)", group, circle, now, now);
    await sql("INSERT INTO permission_group_permissions(group_id,permission) VALUES(?,'integration.manage')", group);
    const assign = () => sql('INSERT INTO member_permission_groups(circle_id,user_id,group_id,assigned_at) VALUES(?,?,?,?)',
      circle, target, group, now);
    await assign();
    const membership = () => accountDb.prepare(`SELECT m.role, g.group_id FROM circle_members m
      LEFT JOIN member_permission_groups g ON g.circle_id=m.circle_id AND g.user_id=m.user_id
      WHERE m.circle_id=? AND m.user_id=?`).bind(circle, target).first();
    const change = (method: 'PATCH' | 'DELETE') =>
      mf.dispatchFetch(origin + '/api/v1/circles/' + circle + '/members/' + target, {
        method, headers, body: method === 'PATCH' ? JSON.stringify({ permissionGroupIds: [] }) : undefined,
      });
    for (const method of ['PATCH', 'DELETE'] as const) {
      const denied = await change(method);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ error: { code: 'PERMISSION_ESCALATION' } });
      expect(await membership()).toEqual({ role: 'member', group_id: group });
    }
    await grant('integration.manage');
    expect((await change('PATCH')).status).toBe(200);
    expect(await membership()).toEqual({ role: 'member', group_id: null });
    await assign();
    expect((await change('DELETE')).status).toBe(200);
    expect(await membership()).toBeNull();
  }));

test('creating or updating a default group requires authority over the previous default', () =>
  withAccountWorker('default-authority', async ({ mf, accountDb }) => {
    const { circle, now, sql, grant, headers } = await seedRestrictedMember(accountDb, ['permission.manage']);
    const high = randomUUID(), replacement = randomUUID();
    for (const id of [high, replacement]) {
      await sql('INSERT INTO permission_groups(id,circle_id,name,is_default,created_at,updated_at) VALUES(?,?,?,?,?,?)',
        id, circle, id, Number(id === high), now, now);
    }
    await sql("INSERT INTO permission_group_permissions(group_id,permission) VALUES(?,'integration.manage')", high);
    const current = () => accountDb.prepare('SELECT id FROM permission_groups WHERE circle_id=? AND is_default=1')
      .bind(circle).first('id');
    const change = (method: 'POST' | 'PUT') => mf.dispatchFetch(origin + '/api/v1/circles/' + circle +
      '/permission-groups' + (method === 'PUT' ? '/' + replacement : ''), {
        method, headers, body: JSON.stringify({ name: method, default: true, permissions: [] }),
      });
    for (const method of ['POST', 'PUT'] as const) {
      const denied = await change(method);
      expect(denied.status).toBe(403);
      expect(await denied.json()).toMatchObject({ error: { code: 'PERMISSION_ESCALATION' } });
      expect(await current()).toBe(high);
    }
    await grant('integration.manage');
    const created = await change('POST');
    expect(created.status).toBe(201);
    expect(await created.json()).toMatchObject({ data: { id: await current() } });
    await sql('UPDATE permission_groups SET is_default=0 WHERE circle_id=?', circle);
    await sql('UPDATE permission_groups SET is_default=1 WHERE id=?', high);
    expect((await change('PUT')).status).toBe(200);
    expect(await current()).toBe(replacement);
  }));

test('permission group changes require authority over existing permissions and protect system groups', () =>
  withAccountWorker('permission-groups', async ({ mf, accountDb }) => {
    const { circle, now, sql, grant, headers } = await seedRestrictedMember(accountDb, ['permission.manage']);
    const high = randomUUID(), system = randomUUID();
    for (const id of [high, system]) {
      await sql('INSERT INTO permission_groups(id,circle_id,name,is_system,created_at,updated_at) VALUES(?,?,?,?,?,?)',
        id, circle, id, Number(id === system), now, now);
      await sql("INSERT INTO permission_group_permissions(group_id,permission) VALUES(?,'integration.manage')", id);
    }
    const change = (id: string, method: 'PUT' | 'DELETE', permissions: string[] = []) =>
      mf.dispatchFetch(origin + '/api/v1/circles/' + circle + '/permission-groups/' + id, {
        method, headers, body: method === 'PUT' ? JSON.stringify({ name: 'Edited', permissions }) : undefined,
      });
    expect((await change(high, 'PUT')).status).toBe(403);
    expect((await change(high, 'DELETE')).status).toBe(403);
    const denied = await change(system, 'PUT', ['integration.manage']);
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({ error: { code: 'SYSTEM_GROUP_REQUIRED' } });
    await grant('circle.view');
    await grant('integration.manage');
    expect((await change(high, 'PUT', ['integration.manage'])).status).toBe(200);
    expect((await change(high, 'DELETE')).status).toBe(200);
  }));

test('only transient D1 errors return retryable responses', async () => {
  for (const [error, transient] of [
    [new Error('D1_ERROR: D1 DB is overloaded'), true],
    [new Error('query failed', { cause: new Error('D1_ERROR: internal error') }), true],
    [new Error('D1_ERROR: Network connection lost'), true],
    [new Error('D1_ERROR: query failed', { cause: new Error('Network connection lost') }), true],
    [new Error('D1_ERROR: internal error', { cause: new Error('UNIQUE constraint failed') }), false],
    [new Error('D1_ERROR: Reset because its code was updated'), true],
    [new Error('D1_ERROR: UNIQUE constraint failed: users.email'), false],
    [new Error('D1_ERROR: FOREIGN KEY constraint failed'), false],
    [new Error('D1_ERROR: no such table: missing'), false],
    [new Error('D1_ERROR: near "internal error": syntax error'), false],
    [new Error('Network connection lost'), false],
  ] as const) {
    expect(isTransientD1Error(error)).toBe(transient);
    const app = new Hono<AppEnv>();
    app.get('/', c => {
      c.set('requestId', 'd1-test');
      return errorResponse(c, error);
    });
    const response = await app.request('/');
    expect(response.status).toBe(transient ? 503 : 500);
    expect(response.headers.get('Retry-After')).toBe(transient ? '5' : null);
    expect(await response.json()).toMatchObject({
      error: { code: transient ? 'DATABASE_OVERLOADED' : 'INTERNAL_ERROR', requestId: 'd1-test' },
    });
  }
});

async function seedIntegrationTokens(db: AccountWorker['accountDb']) {
  const now = Date.now();
  const user = randomUUID(), circle = randomUUID(), work = randomUUID(), other = randomUUID();
  const client = randomUUID(), service = randomUUID(), grant = randomUUID();
  const token = randomBytes(32).toString('base64url');
  const serviceToken = randomBytes(32).toString('base64url');
  const sql = (query: string, ...args: (string | number | null)[]) => db.prepare(query).bind(...args).run();
  await sql("INSERT INTO users(id,email,email_verified_at,display_name,status,webauthn_user_id,created_at,updated_at) VALUES(?,'media@example.com',?,'Media','active',?,?,?)", user, now, user, now, now);
  await sql("INSERT INTO circles(id,name,status,created_at,updated_at) VALUES(?,'Media','active',?,?)", circle, now, now);
  await sql('INSERT INTO circle_entitlements(circle_id,external_integrations_enabled,updated_at) VALUES(?,1,?)', circle, now);
  for (const id of [work, other]) {
    await sql("INSERT INTO works(id,circle_id,name,status,created_at,updated_at) VALUES(?,?,?,'active',?,?)", id, circle, id, now, now);
  }
  await sql(`INSERT INTO circle_integrations(id,circle_id,name,description,mode,member_only,client_id,redirect_uris_json,status,created_by,created_at,updated_at)
    VALUES(?,?,'App','','user_authorized',0,?,'["https://example.com/cb"]','active',?,?,?),
          (?,?,'Service','','service_account',0,?,'[]','active',?,?,?)`,
    client, circle, randomUUID(), user, now, now, service, circle, randomUUID(), user, now, now);
  await sql('INSERT INTO circle_integration_user_grants(id,integration_id,user_id,created_at,member_only,all_works) VALUES(?,?,?,?,0,0)', grant, client, user, now);
  await sql('INSERT INTO circle_integration_user_grant_works(grant_id,work_id) VALUES(?,?)', grant, work);
  for (const permission of ['circle.view', 'work.view']) {
    await sql('INSERT INTO circle_integration_permissions(integration_id,permission) VALUES(?,?),(?,?)', client, permission, service, permission);
    await sql('INSERT INTO circle_integration_user_grant_permissions(grant_id,permission) VALUES(?,?)', grant, permission);
  }
  await sql(`INSERT INTO circle_integration_tokens(token_hash,integration_id,grant_id,user_id,created_at,expires_at)
    VALUES(?,?,?,?,?,?),(?,?,NULL,NULL,?,?)`, sha256Base64Url(token), client, grant, user, now, now + 600_000,
    sha256Base64Url(serviceToken), service, now, now + 600_000);
  return { sql, now, user, circle, work, other, client, service, grant, token, serviceToken };
}

test('one D1 statement authenticates integration tokens against current permissions and revocations', () =>
  withAccountWorker('integration-auth', async ({ mf, accountDb }) => {
    const { sql, now, circle, work, other, client, service, grant, token, serviceToken } = await seedIntegrationTokens(accountDb);
    const env = await mf.getBindings<Bindings>();
    const authenticate = async (bearer: string) => {
      let statements = 0;
      const DB = new Proxy(env.DB, {
        get(target, key) {
          if (key === 'prepare') return (sql: string) => {
            statements++;
            return target.prepare(sql);
          };
          return Reflect.get(target, key);
        },
      });
      try {
        return await authenticateIntegrationAccessToken({ ...env, DB }, bearer);
      } finally {
        expect(statements).toBe(1);
      }
    };
    const actor = await authenticate(serviceToken);
    expect(actor.mode).toBe('service_account');
    expect(actor.allowedWorkIds).toBeNull();
    expect([...actor.allowedPermissions]).toEqual(['circle.view', 'work.view']);
    await sql('INSERT INTO circle_integration_works(integration_id,circle_id,work_id) VALUES(?,?,?)', client, circle, other);
    await sql("DELETE FROM circle_integration_permissions WHERE integration_id=? AND permission='work.view'", client);
    const delegated = await authenticate(token);
    expect(delegated.mode).toBe('user_authorized');
    expect([...delegated.allowedPermissions]).toEqual(['circle.view']);
    expect(delegated.allowedWorkIds).toEqual([]);
    await sql('INSERT INTO circle_integration_works(integration_id,circle_id,work_id) VALUES(?,?,?)', client, circle, work);
    expect((await authenticate(token)).allowedWorkIds).toEqual([work]);
    await sql('UPDATE circle_integration_user_grants SET all_works=1 WHERE id=?', grant);
    expect((await authenticate(token)).allowedWorkIds).toEqual([work, other].sort());
    await sql('UPDATE circle_integrations SET member_only=1 WHERE id=?', client);
    await expect(authenticate(token)).rejects.toMatchObject({ status: 403, code: 'INTEGRATION_MEMBERS_ONLY' });
    await sql('UPDATE circle_integrations SET member_only=0 WHERE id=?', client);
    await sql('UPDATE circle_integration_user_grants SET revoked_at=? WHERE id=?', now, grant);
    await expect(authenticate(token)).rejects.toMatchObject({ status: 401, code: 'INVALID_ACCESS_TOKEN' });
    await sql('UPDATE circle_integration_tokens SET revoked_at=? WHERE integration_id=?', now, service);
    await expect(authenticate(serviceToken)).rejects.toMatchObject({ status: 401, code: 'INVALID_ACCESS_TOKEN' });
  }));

test('integration media and tools enforce bearer identity, permissions and work boundaries', () =>
  withAccountWorker('integration-media', async ({ mf, accountDb: db }) => {
    const { sql, now, user, circle, work, other, client, service, grant, token, serviceToken } = await seedIntegrationTokens(db);
    const listCircles = async (bearer: string) => {
      const response = await mf.dispatchFetch(origin + '/integration/v1/tools/call', {
        method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: 'list_circles', input: {} }),
      });
      expect(response.status).toBe(200);
      return (await response.json() as { data: { id: string }[] }).data.map(item => item.id);
    };
    expect(await listCircles(token)).toEqual([]);
    expect(await listCircles(serviceToken)).toEqual([circle]);
    await sql("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES(?,?,'owner',?)", circle, user, now);
    expect(await listCircles(token)).toEqual([circle]);

    const get = (path: string, bearer = token) => mf.dispatchFetch(origin + '/integration/v1' + path, {
      headers: bearer ? { Authorization: 'Bearer ' + bearer } : {},
    });
    const avatar = '/account/me/avatar';
    const icon = '/circles/' + circle + '/icon';
    const workIcon = (id: string) => '/circles/' + circle + '/works/' + id + '/icon';
    const paths = [avatar, icon, workIcon(work)];
    const png = readFileSync('public/favicon.png');
    const { MEDIA: media } = await mf.getBindings<Pick<import('../../worker/types').Bindings, 'MEDIA'>>();
    for (const path of paths) {
      expect((await get(path, '')).status).toBe(401);
      expect((await get(path, randomBytes(32).toString('base64url'))).status).toBe(401);
      expect((await get(path)).status).toBe(404);
      const sessionOnly = await mf.dispatchFetch(origin + '/api/v1' + path, { headers: { Authorization: 'Bearer ' + token } });
      expect(sessionOnly.status).toBe(401);
    }
    await sql('UPDATE users SET avatar_key=? WHERE id=?', avatar, user);
    await sql('UPDATE circles SET icon_key=? WHERE id=?', icon, circle);
    await sql('UPDATE works SET icon_key=? WHERE circle_id=?', workIcon(work), circle);
    for (const path of paths) {
      expect((await get(path)).status).toBe(404);
      await media.put(path, png, { httpMetadata: { contentType: 'image/png' } });
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toBe('image/png');
      expect(response.headers.get('Cache-Control')).toBe('private, max-age=300');
      const cached = await mf.dispatchFetch(origin + '/integration/v1' + path, {
        headers: { Authorization: 'Bearer ' + token, 'If-None-Match': response.headers.get('ETag')! },
      });
      expect(cached.status).toBe(304);
      for (const mediaResponse of [response, cached]) {
        expect(mediaResponse.headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox");
        expect(mediaResponse.headers.get('X-Content-Type-Options')).toBe('nosniff');
        expect(mediaResponse.headers.has('Reporting-Endpoints')).toBe(false);
        expect(mediaResponse.headers.has('Report-To')).toBe(false);
      }
      expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
    }
    expect((await get(avatar, serviceToken)).status).toBe(403);
    expect((await get(icon, serviceToken)).status).toBe(200);
    expect((await get('/circles/' + randomUUID() + '/icon')).status).toBe(403);
    expect((await get(workIcon(other))).status).toBe(403);
    expect((await get(workIcon(work).replace(circle, randomUUID()))).status).toBe(403);
    expect((await get(workIcon(other), serviceToken)).status).toBe(200);
    await sql("UPDATE works SET status='deleted' WHERE id=?", work);
    expect((await get(workIcon(work))).status).toBe(403);
    await sql('DELETE FROM circle_integration_user_grant_permissions WHERE grant_id=?', grant);
    expect((await get(icon)).status).toBe(403);
    const call = (name: string, input: Record<string, string> = {}) => mf.dispatchFetch(origin + '/integration/v1/tools/call', {
      method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, input }),
    });
    await sql("INSERT INTO circle_integration_permissions(integration_id,permission) VALUES(?,'banner.view')", client);
    await sql("INSERT INTO circle_integration_user_grant_permissions(grant_id,permission) VALUES(?,'banner.view')", grant);
    expect((await call('get_account')).status).toBe(403);
    expect((await call('list_circles')).status).toBe(403);
    expect((await get(avatar)).status).toBe(403);
    expect((await call('banner_list_banners', { circleId: circle })).status).toBe(403);
    await sql("INSERT INTO circle_integration_user_grant_permissions(grant_id,permission) VALUES(?,'work.view')", grant);
    expect((await call('get_account')).status).toBe(403);
    expect((await call('list_circles')).status).toBe(200);
    expect((await call('banner_list_banners', { circleId: circle })).status).toBe(200);
    await sql("DELETE FROM circle_integration_user_grant_permissions WHERE grant_id=? AND permission='work.view'", grant);
    await sql("INSERT INTO circle_integration_permissions(integration_id,permission) VALUES(?,'integration.manage')", client);
    await sql("INSERT INTO circle_integration_user_grant_permissions(grant_id,permission) VALUES(?,'integration.manage')", grant);
    expect((await call('list_circles')).status).toBe(200);
    expect((await call('get_account')).status).toBe(403);
    await sql('UPDATE circle_integration_tokens SET expires_at=? WHERE integration_id=?', now - 1, service);
    expect((await get(icon, serviceToken)).status).toBe(401);
    await sql('UPDATE circle_integration_user_grants SET revoked_at=? WHERE id=?', now, grant);
    expect((await get(avatar)).status).toBe(401);
  }));

test('li1 hides other circles’ links but reports missing permissions to members', () =>
  withAccountWorker('li1-access', async ({ mf, accountDb, li1Db }) => {
    const now = Date.now();
    const member = randomUUID();
    const token = randomBytes(32).toString('base64url');
    await accountDb.prepare("INSERT INTO users(id,email,email_verified_at,display_name,status,webauthn_user_id,created_at,updated_at) VALUES(?,'member@example.com',?,'Member','active',?,?,?)")
      .bind(member, now, member, now, now).run();
    await accountDb.prepare("INSERT INTO sessions(id,user_id,token_hash,device_name,user_agent,created_at,last_used_at,expires_at,absolute_expires_at) VALUES(?,?,?,'test','test',?,?,?,?)")
      .bind(randomUUID(), member, sha256Base64Url(token), now, now, now + 600_000, now + 600_000).run();

    const ownCircle = randomUUID();
    const ownLink = randomUUID();
    const foreignLink = randomUUID();
    for (const [circle, link, code] of [[ownCircle, ownLink, 'member1'], [randomUUID(), foreignLink, 'foreign']]) {
      await accountDb.prepare("INSERT INTO circles(id,name,status,created_at,updated_at) VALUES(?,?,'active',?,?)")
        .bind(circle, code, now, now).run();
      await li1Db.prepare("INSERT INTO links(id,circle_id,code,destination_url,forward_query,memo,source,created_by_user_id,created_at,updated_at) VALUES(?,?,?,'https://example.com',0,'','manual',?,?,?)")
        .bind(link, circle, code, randomUUID(), now, now).run();
    }
    await accountDb.prepare("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES(?,?,'member',?)")
      .bind(ownCircle, member, now).run();

    const headers = { Origin: origin, Cookie: '__Host-account_session=' + token, 'Content-Type': 'application/json' };
    const missing = randomUUID();
    for (const [method, suffix, data] of [
      ['GET', '/history', undefined],
      ['PATCH', '', { forwardQuery: true }],
      ['PATCH', '/memo', { memo: 'updated' }],
      ['PATCH', '/work', { workId: null }],
      ['PATCH', '/pause', { paused: true }],
      ['PUT', '/schedule', { destinationUrl: 'https://example.org', switchAt: now + 600_000, revertAt: null }],
      ['DELETE', '/schedule', undefined],
      ['DELETE', '', undefined],
    ] as const) {
      await test.step(method + ' /links/:id' + suffix, async () => {
        const request = async (id: string) => {
          const response = await mf.dispatchFetch(origin + '/api/v1/li1/links/' + id + suffix, {
            method, headers, body: JSON.stringify(data),
          });
          const { error } = await response.json() as { error: { code: string; message: string } };
          return { status: response.status, code: error.code, message: error.message };
        };
        const absent = await request(missing);
        expect(absent).toEqual({ status: 404, code: 'LINK_NOT_FOUND', message: 'リンクが見つかりません。' });
        expect(await request(foreignLink)).toEqual(absent);
        expect(await request(ownLink)).toMatchObject({ status: 403, code: 'PERMISSION_DENIED' });
      });
    }
  }));

test('OAuth redirect URIs are checked before KV registration and on both consent decisions', () =>
  withAccountWorker('oauth-redirect', async ({ mf, accountDb }) => {
    const { OAUTH_KV: kv } = await mf.getBindings<Pick<import('../../worker/types').Bindings, 'OAUTH_KV'>>();
    const register = (redirect_uris: string[], client_name = 'Redirect test') => mf.dispatchFetch(origin + '/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.42' },
      body: JSON.stringify({ client_name, redirect_uris, token_endpoint_auth_method: 'none' }),
    });
    const https = 'https://client.example/callback';
    for (const name of ['ReleaseKit', 'ＲｅｌｅａｓｅＫｉｔ.app', 'Official Arito', 'Service-Arito 公式', '公式 ReleaseKit', '公式arito']) {
      const response = await register([https], name);
      expect(response.status, name).toBe(400);
      expect(await response.json()).toMatchObject({ error: 'invalid_client_metadata' });
    }
    const legacy = 'http://169.254.169.254/';
    const rejected = [
      legacy, 'http://example.com/callback', 'http://127.0.0.2/cb', 'http://0.0.0.0/cb', 'http://10.0.0.1/cb',
      'http://[::ffff:127.0.0.1]/cb', 'http://localhost.evil.example/cb', 'http://localhost./cb',
      'http://127.0.0.1./cb', 'http://user:pass@localhost/cb', 'https://client.example/cb#frag',
    ];
    for (const uris of [...rejected.map(uri => [uri]), [https, legacy]]) {
      const response = await register(uris);
      expect(response.status, uris.join(', ')).toBe(400);
      expect(await response.json()).toMatchObject({ error: 'invalid_client_metadata' });
    }
    expect((await kv.list({ prefix: 'client:' })).keys).toHaveLength(0);

    for (const uri of [
      'http://localhost:8787/callback', 'http://127.0.0.1:18881/callback',
      'http://[::1]:8787/callback', 'cursor://anysphere.cursor-mcp/oauth/callback',
    ]) {
      const response = await register([uri]);
      expect(response.status, uri).toBe(201);
      expect(await response.json()).toMatchObject({ redirect_uris: [uri] });
    }
    const registration = await register([https]);
    expect(registration.status).toBe(201);
    const { client_id } = await registration.json() as { client_id: string };
    const key = 'client:' + client_id;
    const client = await kv.get<Record<string, unknown>>(key, 'json');
    expect(client).toMatchObject({ redirectUris: [https] });
    await kv.put(key, JSON.stringify({ ...client, redirectUris: [legacy] }));

    const token = await seedSession(accountDb, Date.now(), randomUUID(), 'Redirect test');
    const headers = { Origin: origin, Cookie: '__Host-account_session=' + token, 'Content-Type': 'application/json' };
    const endpoint = origin + '/api/v1/integrations/authorization-request';
    const query = '?' + new URLSearchParams({
      client_id, redirect_uri: legacy, response_type: 'code', scope: 'account.read', state: 'test',
      code_challenge: sha256Base64Url(randomBytes(32).toString('base64url')), code_challenge_method: 'S256',
      resource: origin + '/mcp',
    });
    for (const approved of [undefined, false, true]) {
      const response = approved === undefined
        ? await mf.dispatchFetch(endpoint + query, { headers })
        : await mf.dispatchFetch(endpoint, {
          method: 'POST', headers,
          body: JSON.stringify({ authorizationQuery: query, approved, scopes: ['account.read'], circleIds: [] }),
        });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        error: { code: 'INVALID_AUTHORIZATION_REQUEST', message: 'このリダイレクト先URLは使用できません。' },
      });
    }
  }));

test('OAuth consent limits GET and POST by both account and IP before parsing', async () => {
  const { mf, accountDb } = await createInProcessAccountMiniflare(path.join(outputDir, 'consent-limit'), 2);
  try {
    const first = await seedSession(accountDb, Date.now(), randomUUID(), 'First');
    const second = await seedSession(accountDb, Date.now(), randomUUID(), 'Second');
    const send = async (method: string, token: string, ip: string) => {
      const response = await mf.dispatchFetch(origin + '/api/v1/integrations/authorization-request', {
        method,
        headers: { Origin: origin, Cookie: '__Host-account_session=' + token, 'CF-Connecting-IP': ip, 'Content-Type': 'application/json' },
        body: method === 'POST' ? '{}' : undefined,
      });
      await response.text();
      return response.status;
    };
    expect(await send('GET', first, '192.0.2.1')).toBe(422);
    expect(await send('POST', first, '192.0.2.1')).toBe(422);
    expect(await send('GET', first, '192.0.2.2')).toBe(429);
    expect(await send('POST', second, '192.0.2.1')).toBe(429);
  } finally {
    await mf.dispose();
  }
});

test('integration tool calls reuse verified reads and throttle last use', () =>
  withAccountWorker('integration-queries', async ({ mf, accountDb }) => {
    const { sql, now, user, circle, client, service, token, serviceToken } = await seedIntegrationTokens(accountDb);
    const env = await mf.getBindings<Bindings>();
    const statements: string[] = [];
    const batches: number[] = [];
    const DB = new Proxy(env.DB, {
      get(target, key) {
        if (key === 'prepare') return (query: string) => {
          statements.push(query.trim().replace(/\s+/gu, ' '));
          return target.prepare(query);
        };
        if (key === 'batch') return (reads: D1PreparedStatement[]) => {
          batches.push(reads.length);
          return target.batch(reads);
        };
        return Reflect.get(target, key);
      },
    });
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (specifier === 'cloudflare:workers') return {
          shortCircuit: true, url: 'data:text/javascript,export function waitUntil(){throw Error("unexpected cache purge")}',
        };
        return next(specifier, context);
      },
    });
    const { default: integrationAccess } = await import('../../worker/routes/integration-access').finally(() => hooks.deregister());
    const { executeAccountTool } = await import('../../worker/core/account-tools');
    const app = new Hono<AppEnv>().route('/integration/v1', integrationAccess);
    app.onError((error, c) => errorResponse(c, error));
    async function call(name: string, bearer = token, circleId = circle) {
      statements.length = batches.length = 0;
      const pending: Promise<unknown>[] = [];
      const response = await app.request('/integration/v1/tools/call', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, input: name === 'get_circle' ? { circleId } : {} }),
      }, { ...env, DB }, {
        waitUntil(promise) { pending.push(promise); }, passThroughOnException() {}, props: {},
      });
      await Promise.all(pending);
      return response.json();
    }
    const updates = () => statements.filter(query => query.startsWith('UPDATE circle_integrations'));
    const expected = {
      id: circle, name: 'Media', iconUrl: null, role: null, permissions: ['circle.view', 'work.view'],
      currentMembership: null, allowedEmailDomains: [], createdAt: now, updatedAt: now,
    };
    await sql('UPDATE circle_integrations SET last_used_at=? WHERE id=?', now - 301_000, service);
    expect(await call('get_circle', serviceToken)).toEqual({ data: expected });
    expect(updates()).toHaveLength(1);
    expect(await call('get_circle')).toMatchObject({ error: { code: 'CIRCLE_NOT_FOUND' } });
    const unrestricted = { ...await authenticateIntegrationAccessToken(env, token), requireUserPermissions: false };
    expect(await executeAccountTool(unrestricted, 'get_circle', { circleId: circle })).toEqual(expected);
    await sql("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES(?,?,'member',?)", circle, user, now);
    const group = randomUUID();
    await sql("INSERT INTO permission_groups(id,circle_id,name,created_at,updated_at) VALUES(?,?,'Limited',?,?)", group, circle, now, now);
    await sql('INSERT INTO member_permission_groups(circle_id,user_id,group_id,assigned_at) VALUES(?,?,?,?)', circle, user, group, now);
    await sql("INSERT INTO permission_group_permissions(group_id,permission) VALUES(?,'circle.view')", group);
    expect(await call('get_account')).toEqual({ data: { id: user } });
    expect(updates()).toHaveLength(1);
    expect(await call('get_account')).toEqual({ data: { id: user } });
    expect(statements).toHaveLength(4);
    expect(await call('get_circle')).toEqual({ data: {
      ...expected, permissions: ['circle.view'],
      currentMembership: { userId: user, role: 'member', permissions: ['circle.view'], permissionGroupIds: [group] },
    } });
    expect(statements).toHaveLength(7);
    expect(batches).toEqual([5]);
    expect(updates()).toHaveLength(0);
    expect(statements.join('\n')).not.toMatch(/SELECT id FROM users|SELECT external_integrations_enabled FROM|SELECT 1 AS present/u);

    const actor = await authenticateIntegrationAccessToken(env, token);
    const other = randomUUID();
    statements.length = 0;
    await Promise.all([touchCircleIntegrationLastUsed(DB, other), touchCircleIntegrationLastUsed(DB, other, null)]);
    expect(updates()).toHaveLength(1);
    statements.length = 0;
    await touchCircleIntegrationLastUsed(DB, randomUUID(), now);
    expect(updates()).toHaveLength(0);
    expect(await call('get_circle', token, other)).toMatchObject({ error: { code: 'CIRCLE_NOT_FOUND' } });
    await sql("INSERT INTO circles(id,name,status,created_at,updated_at) VALUES(?,'Other','active',?,?)", other, now, now);
    await sql('INSERT INTO circle_entitlements(circle_id,external_integrations_enabled,updated_at) VALUES(?,0,?)', other, now);
    expect(await call('get_circle', token, other)).toMatchObject({ error: { code: 'INTEGRATION_PLAN_UNAVAILABLE' } });
    await sql('UPDATE circle_entitlements SET external_integrations_enabled=1 WHERE circle_id=?', other);
    expect(await call('get_circle', token, other)).toMatchObject({ error: { code: 'CIRCLE_NOT_GRANTED' } });
    await sql("DELETE FROM permission_group_permissions WHERE group_id=?", group);
    expect(await call('get_circle')).toMatchObject({ error: { code: 'PERMISSION_DENIED' } });
    const membership = { userId: user, role: 'member', permissions: [], permissionGroupIds: [group] };
    expect(await executeAccountTool(unrestricted, 'get_circle', { circleId: circle })).toEqual({
      ...expected, currentMembership: membership,
    });
    const member = { ...actor, kind: 'user' as const, userId: user };
    expect(await executeAccountTool(member, 'get_circle', { circleId: circle })).toEqual({
      ...expected, role: 'member', permissions: [], currentMembership: membership,
    });
    await sql("DELETE FROM circle_integration_permissions WHERE integration_id=? AND permission='circle.view'", client);
    expect(await call('get_circle')).toMatchObject({ error: { code: 'INTEGRATION_PERMISSION_REQUIRED' } });
    await sql('UPDATE circle_entitlements SET external_integrations_enabled=0 WHERE circle_id=?', circle);
    expect(await call('get_circle')).toMatchObject({ error: { code: 'INTEGRATION_PLAN_UNAVAILABLE' } });
    const direct = { ...actor, verifiedActiveUser: undefined, verifiedExternalEntitlementCircleId: undefined };
    await expect(executeAccountTool(direct, 'get_circle', { circleId: circle })).rejects.toMatchObject({ code: 'INTEGRATION_PLAN_UNAVAILABLE' });
    await sql("UPDATE users SET status='deletion_requested' WHERE id=?", user);
    expect(await call('get_account')).toMatchObject({ error: { code: 'INVALID_ACCESS_TOKEN' } });
    await expect(executeAccountTool(member, 'get_account', {})).rejects.toMatchObject({ code: 'ACCOUNT_INACTIVE' });
    await expect(executeAccountTool(direct, 'get_account', {})).rejects.toMatchObject({ code: 'ACCOUNT_INACTIVE' });
  }));
