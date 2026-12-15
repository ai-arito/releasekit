import { buildSync } from 'esbuild';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, test } from './support/fixtures';
import {
  redactSensitivePath,
  redactSensitiveText,
  redactSensitiveUrl,
  sanitizeBreadcrumbData,
  sanitizeReplaySpanData,
  sanitizeSentryBreadcrumb,
  sanitizeSentryEvent,
} from '../../shared/tracking';

function openSqliteInDir(directory: string): DatabaseSync {
  const files = readdirSync(directory).filter((file) => file.endsWith('.sqlite') && file !== 'metadata.sqlite');
  if (files.length !== 1) throw new Error(`D1 ファイル数が不正 (${directory}): ${files.length}`);
  const db = new DatabaseSync(path.join(directory, files[0]!));
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  return db;
}

function openLocalDb(): DatabaseSync {
  const directory = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results', 'state/v3/d1/miniflare-D1DatabaseObject');
  const files = readdirSync(directory).filter((file) => file.endsWith('.sqlite') && file !== 'metadata.sqlite');
  const accountFiles = files.filter((file) => {
    const probe = new DatabaseSync(path.join(directory, file));
    try {
      return Boolean(probe.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='users'").get());
    } finally {
      probe.close();
    }
  });
  if (accountFiles.length !== 1) throw new Error(`account D1 ファイル数が不正 (${directory}): ${accountFiles.length}`);
  const db = new DatabaseSync(path.join(directory, accountFiles[0]!));
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  return db;
}

function base64UrlSha256(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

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
  circleId: string,
  id: number,
) {
  const response = await mf.dispatchFetch('https://account.releasekit.example.com/mcp', {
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
        arguments: { circleId },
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

test('Remote MCP /oauth/token downscope narrows props.scopes and hub permissions sent to sister services', async () => {
  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const mcpPersistenceDir = path.join(outputDir, 'mcp-audit-state');
  rmSync(mcpPersistenceDir, { recursive: true, force: true });
  mkdirSync(mcpPersistenceDir, { recursive: true });

  const builtConfig = JSON.parse(
    readFileSync(path.resolve('dist/releasekit_account/wrangler.json'), 'utf8'),
  ) as { vars: Record<string, string> };

  const mf = new Miniflare(convertV4MiniflareOptions({
    resourcePersistencePath: mcpPersistenceDir,
    logRequests: false,
    workers: [
      {
        name: 'releasekit-account',
        scriptPath: path.resolve('dist/releasekit_account/index.js'),
        modules: true,
        compatibilityDate: '2026-08-08',
        compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
        bindings: {
          ...builtConfig.vars,
          APP_ORIGIN: 'https://account.releasekit.example.com',
          INTENT_NAVIGATION_ENABLED: 'false',
        },
        kvNamespaces: { OAUTH_KV: 'oauth-kv' },
        d1Databases: { DB: 'mcp-audit-db' },
        r2Buckets: ['MEDIA'],
        versionMetadata: 'CF_VERSION_METADATA',
        serviceBindings: {
          LI1: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          BANNER: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          LOGSET: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          CLIP: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
        },
        ratelimits: {
          AUTH_IP_LIMITER: { namespace_id: '1', simple: { limit: 20, period: 60 } },
          OAUTH_REGISTER_IP_LIMITER: { namespace_id: '2', simple: { limit: 5, period: 60 } },
          OAUTH_REGISTER_GLOBAL_LIMITER: { namespace_id: '3', simple: { limit: 60, period: 60 } },
          SSO_TOKEN_IP_LIMITER: { namespace_id: '4', simple: { limit: 120, period: 60 } },
          INTEGRATION_TOKEN_IP_LIMITER: { namespace_id: '5', simple: { limit: 10, period: 60 } },
          INTENT_NAV_USER_LIMITER: { namespace_id: '6', simple: { limit: 10, period: 60 } },
        },
      },
      {
        name: 'account-e2e-sister-services',
        scriptPath: path.resolve('tests/e2e/sister-services/worker.js'),
        modules: true,
        compatibilityDate: '2026-08-08',
      },
    ],
  }));

  try {
    const d1 = await mf.getD1Database('DB');
    await d1.prepare('SELECT 1').first();

    const db = openSqliteInDir(path.join(mcpPersistenceDir, 'd1/miniflare-D1DatabaseObject'));
    db.exec(readFileSync(path.join(outputDir, 'schema.sql'), 'utf8'));
    const userId = randomUUID();
    const sessionId = randomUUID();
    const circleId = randomUUID();
    const rawSessionToken = randomBytes(32).toString('base64url');
    const now = Date.now();
    db.prepare(
      "INSERT INTO users(id, email, email_verified_at, display_name, theme, status, webauthn_user_id, created_at, updated_at) VALUES(?, ?, ?, 'MCP 検証ユーザー', 'dark', 'active', ?, ?, ?)",
    ).run(userId, `${userId}@example.com`, now, userId, now, now);
    db.prepare(
      "INSERT INTO sessions(id, user_id, token_hash, device_name, user_agent, country, created_at, last_used_at, expires_at, absolute_expires_at, revoked_at, authentication_method) VALUES(?, ?, ?, 'E2E', 'Playwright', NULL, ?, ?, ?, ?, NULL, 'passkey')",
    ).run(sessionId, userId, base64UrlSha256(rawSessionToken), now, now, now + 86_400_000, now + 86_400_000);
    db.prepare(
      "INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, 'MCP 検証サークル', 'active', ?, ?)",
    ).run(circleId, now, now);
    db.prepare(
      "INSERT INTO circle_entitlements(circle_id, external_integrations_enabled, updated_at) VALUES(?, 1, ?)",
    ).run(circleId, now);
    db.prepare(
      "INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, 'owner', ?)",
    ).run(circleId, userId, now);
    db.close();

    const origin = 'https://account.releasekit.example.com';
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
    const codeChallenge = base64UrlSha256(codeVerifier);
    const requestedScopes = ['account.read', 'clip.read', 'clip.raw.read', 'links.read'];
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

    // Verify hub authorization sends ONLY ["clip.view"] (neither clip.raw.view nor clip.manage/billing.*)
    const clipReadOnly = await callMcpToolViaMiniflare(mf, token1.access_token, 'clip_list_projects', circleId, 1);
    expect(clipReadOnly.isError).toBe(false);
    expect(clipReadOnly.payload.permissions).toEqual(['clip.view']);

    // Verify downscoped access token rejects li1_list_links and clip_update_settings
    const deniedLi1 = await callMcpToolViaMiniflare(mf, token1.access_token, 'li1_list_links', circleId, 2);
    expect(deniedLi1.isError).toBe(true);
    expect(deniedLi1.payload.code).toBe('OAUTH_SCOPE_REQUIRED');

    const deniedClipWrite = await callMcpToolViaMiniflare(mf, token1.access_token, 'clip_update_settings', circleId, 3);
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

    const clipWithRaw = await callMcpToolViaMiniflare(mf, token2.access_token, 'clip_list_projects', circleId, 4);
    expect(clipWithRaw.isError).toBe(false);
    expect((clipWithRaw.payload.permissions as string[]).sort()).toEqual(['clip.raw.view', 'clip.view']);

    // Refresh token with "links.read" — hub authorization for li1 sends ONLY ["link.view"] (no write permissions)
    const tokenRes3 = await mf.dispatchFetch(`${origin}/oauth/token`, {
      method: 'POST',
      headers: { ...ipHeader, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: registered.client_id,
        refresh_token: token2.refresh_token,
        scope: 'links.read',
        resource: `${origin}/mcp`,
      }).toString(),
    });
    expect(tokenRes3.status, await tokenRes3.clone().text()).toBe(200);
    const token3 = await tokenRes3.json() as { access_token: string; scope: string };
    expect(token3.scope).toBe('links.read');

    const li1ReadOnly = await callMcpToolViaMiniflare(mf, token3.access_token, 'li1_list_links', circleId, 5);
    expect(li1ReadOnly.isError).toBe(false);
    expect(li1ReadOnly.payload.permissions).toEqual(['link.view']);
    expect(Object.hasOwn(li1ReadOnly.payload.circle as Record<string, unknown>, 'workScoped')).toBe(false);
  } finally {
    await mf.dispose();
  }
});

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

  expect(redactSensitiveUrl('https://account.releasekit.example.com/oauth/callback?code=secCode&state=secState&foo=bar#frag'))
    .toBe('https://account.releasekit.example.com/oauth/callback?code=[redacted]&state=[redacted]&foo=bar#frag');
  expect(redactSensitiveUrl('https://account.releasekit.example.com/login?next=%2Finvite%2FsecretTok&token=mailTok'))
    .toBe('https://account.releasekit.example.com/login?next=%2Finvite%2F%5Bredacted%5D&token=[redacted]');

  const sanitizedEvent = sanitizeSentryEvent({
    message: 'Failed GET https://account.releasekit.example.com/invite/tokABC?token=qTok&code=qCode&state=qState',
    transaction: 'GET /api/v1/invitations/tokABC/accept',
    request: {
      url: 'https://account.releasekit.example.com/invite/tokABC?token=qTok&state=qState&keep=1',
      query_string: 'code=secretCode&token=secretToken&safe=ok',
      headers: {
        referer: 'https://account.releasekit.example.com/invite/tokABC?code=refCode',
      },
    },
    breadcrumbs: [
      {
        message: 'Navigated to /invite/tokABC?invitation=tokABC',
        data: {
          from: 'https://account.releasekit.example.com/invite/pending',
          to: 'https://account.releasekit.example.com/invite/tokABC?state=s1',
          url: 'https://account.releasekit.example.com/api/v1/invitations/tokABC?token=t1',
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
  expect(sanitizedEvent.request?.url).toBe('https://account.releasekit.example.com/invite/[redacted]?token=[redacted]&state=[redacted]&keep=1');
  expect(sanitizedEvent.request?.query_string).toBe('code=[redacted]&token=[redacted]&safe=ok');
  expect(sanitizedEvent.request?.headers?.referer).toBe('https://account.releasekit.example.com/invite/[redacted]?code=[redacted]');
  expect(sanitizedEvent.breadcrumbs?.[0]?.message).toBe('Navigated to /invite/[redacted]?invitation=[redacted]');
  expect(sanitizedEvent.breadcrumbs?.[0]?.data?.from).toBe('https://account.releasekit.example.com/invite/pending');
  expect(sanitizedEvent.breadcrumbs?.[0]?.data?.to).toBe('https://account.releasekit.example.com/invite/[redacted]?state=[redacted]');
  expect(sanitizedEvent.breadcrumbs?.[0]?.data?.url).toBe('https://account.releasekit.example.com/api/v1/invitations/[redacted]?token=[redacted]');
  expect(sanitizedEvent.breadcrumbs?.[0]?.data?.['url.query']).toBe('?code=[redacted]&other=ok');

  const crumbTupleCheck = sanitizeSentryBreadcrumb({
    data: { 'url.full': 'https://account.releasekit.example.com/invite/tokXYZ?code=c2' },
  });
  expect(crumbTupleCheck.data?.['url.full']).toBe('https://account.releasekit.example.com/invite/[redacted]?code=[redacted]');

  // Case-insensitive invitation paths and fragment secret parameters
  expect(redactSensitivePath('/INVITE/pending')).toBe('/INVITE/pending');
  expect(redactSensitivePath('/invite/PENDING')).toBe('/invite/PENDING');
  expect(redactSensitivePath('/api/v1/invitations/PENDING/icon')).toBe('/api/v1/invitations/PENDING/icon');
  expect(redactSensitivePath('/INVITE/secret-inv-token-123')).toBe('/invite/[redacted]');
  expect(redactSensitivePath('/API/V1/INVITATIONS/secret-inv-token-123/accept')).toBe('/api/v1/invitations/[redacted]/accept');
  expect(redactSensitiveText('Visited /INVITE/secretTok and /API/V1/INVITATIONS/secretTok2 while keeping /INVITE/PENDING'))
    .toBe('Visited /invite/[redacted] and /api/v1/invitations/[redacted] while keeping /INVITE/PENDING');
  expect(redactSensitiveText('Redirected to https://account.releasekit.example.com/callback#token=fragTok&code=fragCode&state=fragState&invitation=fragInv&keep=1'))
    .toBe('Redirected to https://account.releasekit.example.com/callback#token=[redacted]&code=[redacted]&state=[redacted]&invitation=[redacted]&keep=1');
  expect(redactSensitiveUrl('https://account.releasekit.example.com/INVITE/secretTok#code=fragCode&token=fragTok&keep=ok'))
    .toBe('https://account.releasekit.example.com/invite/[redacted]#code=[redacted]&token=[redacted]&keep=ok');

  // Replay event urls[], feedback contexts.feedback.url, and exception message/stackframes
  const replayAndExceptionEvent = sanitizeSentryEvent({
    type: 'replay_event',
    urls: [
      'https://account.releasekit.example.com/invite/tokReplay1?code=rCode1#token=rFrag1',
      'https://account.releasekit.example.com/invite/pending',
      'https://account.releasekit.example.com/INVITE/tokReplay2#state=rState2',
    ],
    request: {
      url: 'https://account.releasekit.example.com/invite/tokReq#invitation=rInv',
    },
    exception: {
      values: [
        {
          value: 'Failure at https://account.releasekit.example.com/INVITE/tokErr#token=errFrag&code=errCode',
          stacktrace: {
            frames: [
              {
                filename: 'https://account.releasekit.example.com/invite/tokFrame?state=frameState#code=frameCode',
                abs_path: 'https://account.releasekit.example.com/api/v1/invitations/tokFrame2?token=frameTok',
              },
            ],
          },
        },
      ],
    },
    contexts: {
      trace: {
        data: {
          url: 'https://account.releasekit.example.com/invite/tokTrace?code=tCode',
        },
      },
      feedback: {
        url: 'https://account.releasekit.example.com/invite/tokFb?token=fbTok#state=fbState',
      },
    },
  });

  expect(replayAndExceptionEvent.urls).toEqual([
    'https://account.releasekit.example.com/invite/[redacted]?code=[redacted]#token=[redacted]',
    'https://account.releasekit.example.com/invite/pending',
    'https://account.releasekit.example.com/invite/[redacted]#state=[redacted]',
  ]);
  expect(replayAndExceptionEvent.request?.url).toBe('https://account.releasekit.example.com/invite/[redacted]#invitation=[redacted]');
  expect(replayAndExceptionEvent.exception?.values?.[0]?.value)
    .toBe('Failure at https://account.releasekit.example.com/invite/[redacted]#token=[redacted]&code=[redacted]');
  expect(replayAndExceptionEvent.exception?.values?.[0]?.stacktrace?.frames?.[0]?.filename)
    .toBe('https://account.releasekit.example.com/invite/[redacted]?state=[redacted]#code=[redacted]');
  expect(replayAndExceptionEvent.exception?.values?.[0]?.stacktrace?.frames?.[0]?.abs_path)
    .toBe('https://account.releasekit.example.com/api/v1/invitations/[redacted]?token=[redacted]');
  expect((replayAndExceptionEvent.contexts?.trace as { data?: { url?: string } })?.data?.url)
    .toBe('https://account.releasekit.example.com/invite/[redacted]?code=[redacted]');
  expect((replayAndExceptionEvent.contexts?.feedback as { url?: string })?.url)
    .toBe('https://account.releasekit.example.com/invite/[redacted]?token=[redacted]#state=[redacted]');

  // Replay beforeAddRecordingEvent helpers
  expect(sanitizeReplaySpanData({ other: 'ok' })).toBeUndefined();
  expect(sanitizeReplaySpanData({ previous: 'https://account.releasekit.example.com/INVITE/tokPrev?code=pCode#token=pFrag' }))
    .toEqual({ previous: 'https://account.releasekit.example.com/invite/[redacted]?code=[redacted]#token=[redacted]' });
  expect(sanitizeBreadcrumbData({
    from: 'https://account.releasekit.example.com/invite/tokFrom?state=sFrom',
    to: 'https://account.releasekit.example.com/invite/pending',
    arguments: ['Opened /invite/tokArg#code=argCode'],
    node: { tagName: 'a', attributes: { href: '/invite/tokHref?token=hrefTok' } },
  })).toEqual({
    from: 'https://account.releasekit.example.com/invite/[redacted]?state=[redacted]',
    to: 'https://account.releasekit.example.com/invite/pending',
    arguments: ['Opened /invite/[redacted]#code=[redacted]'],
    node: { tagName: 'a', attributes: { href: '/invite/[redacted]?token=[redacted]' } },
  });
});

type ParsedSentryEnvelopeItem = {
  header: { type?: string; length?: number };
  payload: Buffer;
};

function parseSentryEnvelope(envelope: Buffer): ParsedSentryEnvelopeItem[] {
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

function decodeReplayRecordingEvents(payload: Buffer): Array<Record<string, unknown>> {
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

test('Production telemetry redacts GA4 page_referrer and Sentry feedback, replay_event, and recording events', async ({ browser, account }) => {
  const db = openLocalDb();
  const now = Date.now();
  const ownerRow = db.prepare('SELECT user_id FROM circle_members WHERE circle_id = ? LIMIT 1')
    .get(account.circleId) as { user_id: string };
  const revokedToken = randomBytes(32).toString('base64url');
  db.prepare(
    `INSERT INTO invitations
      (id, circle_id, token_hash, target_email, role, permission_group_id, max_uses, use_count, expires_at, revoked_at, created_by, created_at)
     VALUES (?, ?, ?, NULL, 'member', NULL, 1, 0, ?, ?, ?, ?)`,
  ).run(randomUUID(), account.circleId, base64UrlSha256(revokedToken), now + 86_400_000, now - 1_000, ownerRow.user_id, now - 10_000);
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

test('Closed invitations redact circle details for non-members and render safely in public UI', async ({ page, browser, request, account }) => {
  const db = openLocalDb();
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
  insertInv.run(randomUUID(), account.circleId, base64UrlSha256(revokedToken), 'hidden@secret-domain.example', groupId, 1, 0, now + 86_400_000, now - 1_000, ownerRow.user_id, now - 10_000);
  insertInv.run(randomUUID(), account.circleId, base64UrlSha256(expiredToken), 'hidden2@secret-domain.example', groupId, 1, 0, now - 1_000, null, ownerRow.user_id, now - 10_000);
  insertInv.run(randomUUID(), account.circleId, base64UrlSha256(usedToken), null, groupId, 1, 1, now + 86_400_000, null, ownerRow.user_id, now - 10_000);
  insertInv.run(randomUUID(), account.circleId, base64UrlSha256(limitReachedToken), null, groupId, 2, 2, now + 86_400_000, null, ownerRow.user_id, now - 10_000);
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

test('Circle integration management prevents privilege escalation and HubCircle propagates workScoped', async () => {
  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const persistenceDir = path.join(outputDir, 'circle-integration-audit-state');
  rmSync(persistenceDir, { recursive: true, force: true });
  mkdirSync(persistenceDir, { recursive: true });

  const builtConfig = JSON.parse(
    readFileSync(path.resolve('dist/releasekit_account/wrangler.json'), 'utf8'),
  ) as { vars: Record<string, string> };

  const mf = new Miniflare(convertV4MiniflareOptions({
    resourcePersistencePath: persistenceDir,
    logRequests: false,
    workers: [
      {
        name: 'releasekit-account',
        scriptPath: path.resolve('dist/releasekit_account/index.js'),
        modules: true,
        compatibilityDate: '2026-08-08',
        compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
        bindings: {
          ...builtConfig.vars,
          APP_ORIGIN: 'https://account.releasekit.example.com',
          INTENT_NAVIGATION_ENABLED: 'false',
        },
        kvNamespaces: { OAUTH_KV: 'oauth-kv' },
        d1Databases: { DB: 'circle-integration-audit-db' },
        r2Buckets: ['MEDIA'],
        versionMetadata: 'CF_VERSION_METADATA',
        serviceBindings: {
          LI1: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          BANNER: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          LOGSET: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          CLIP: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
        },
        ratelimits: {
          AUTH_IP_LIMITER: { namespace_id: '1', simple: { limit: 20, period: 60 } },
          OAUTH_REGISTER_IP_LIMITER: { namespace_id: '2', simple: { limit: 5, period: 60 } },
          OAUTH_REGISTER_GLOBAL_LIMITER: { namespace_id: '3', simple: { limit: 60, period: 60 } },
          SSO_TOKEN_IP_LIMITER: { namespace_id: '4', simple: { limit: 120, period: 60 } },
          INTEGRATION_TOKEN_IP_LIMITER: { namespace_id: '5', simple: { limit: 10, period: 60 } },
          INTENT_NAV_USER_LIMITER: { namespace_id: '6', simple: { limit: 10, period: 60 } },
        },
      },
      {
        name: 'account-e2e-sister-services',
        scriptPath: path.resolve('tests/e2e/sister-services/worker.js'),
        modules: true,
        compatibilityDate: '2026-08-08',
      },
    ],
  }));

  try {
    const d1 = await mf.getD1Database('DB');
    await d1.prepare('SELECT 1').first();

    const db = openSqliteInDir(path.join(persistenceDir, 'd1/miniflare-D1DatabaseObject'));
    db.exec(readFileSync(path.join(outputDir, 'schema.sql'), 'utf8'));
    const now = Date.now();
    const circleId = randomUUID();
    const workA = randomUUID();
    const workB = randomUUID();
    const ownerId = randomUUID();
    const adminId = randomUUID();
    const memberId = randomUUID();
    const groupId = randomUUID();
    const ownerSessionToken = randomBytes(32).toString('base64url');
    const adminSessionToken = randomBytes(32).toString('base64url');
    const memberSessionToken = randomBytes(32).toString('base64url');

    const insertUser = db.prepare(
      "INSERT INTO users(id, email, email_verified_at, display_name, theme, status, webauthn_user_id, created_at, updated_at) VALUES(?, ?, ?, ?, 'dark', 'active', ?, ?, ?)",
    );
    insertUser.run(ownerId, `${ownerId}@example.com`, now, 'Circle Owner', ownerId, now, now);
    insertUser.run(adminId, `${adminId}@example.com`, now, 'Circle Admin', adminId, now, now);
    insertUser.run(memberId, `${memberId}@example.com`, now, 'Scoped Member', memberId, now, now);

    const insertSession = db.prepare(
      "INSERT INTO sessions(id, user_id, token_hash, device_name, user_agent, country, created_at, last_used_at, expires_at, absolute_expires_at, revoked_at, authentication_method) VALUES(?, ?, ?, 'E2E', 'Playwright', NULL, ?, ?, ?, ?, NULL, 'passkey')",
    );
    insertSession.run(randomUUID(), ownerId, base64UrlSha256(ownerSessionToken), now, now, now + 86_400_000, now + 86_400_000);
    insertSession.run(randomUUID(), adminId, base64UrlSha256(adminSessionToken), now, now, now + 86_400_000, now + 86_400_000);
    insertSession.run(randomUUID(), memberId, base64UrlSha256(memberSessionToken), now, now, now + 86_400_000, now + 86_400_000);

    db.prepare(
      "INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, 'Integration Security Circle', 'active', ?, ?)",
    ).run(circleId, now, now);
    db.prepare(
      "INSERT INTO circle_entitlements(circle_id, external_integrations_enabled, external_integration_limit, updated_at) VALUES(?, 1, NULL, ?)",
    ).run(circleId, now);

    const insertMember = db.prepare(
      "INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, ?, ?)",
    );
    insertMember.run(circleId, ownerId, 'owner', now);
    insertMember.run(circleId, adminId, 'admin', now);
    insertMember.run(circleId, memberId, 'member', now);

    db.prepare(
      "INSERT INTO permission_groups(id, circle_id, name, description, is_default, is_system, created_at, updated_at) VALUES(?, ?, 'Integrations Only', '', 0, 0, ?, ?)",
    ).run(groupId, circleId, now, now);
    db.prepare("INSERT INTO permission_group_permissions(group_id, permission) VALUES(?, ?)").run(groupId, 'circle.view');
    db.prepare("INSERT INTO permission_group_permissions(group_id, permission) VALUES(?, ?)").run(groupId, 'integration.manage');
    db.prepare("INSERT INTO member_permission_groups(circle_id, user_id, group_id, assigned_at) VALUES(?, ?, ?, ?)").run(circleId, memberId, groupId, now);

    const insertWork = db.prepare(
      "INSERT INTO works(id, circle_id, name, status, created_at, updated_at) VALUES(?, ?, ?, 'active', ?, ?)",
    );
    insertWork.run(workA, circleId, 'Work Alpha', now, now);
    insertWork.run(workB, circleId, 'Work Beta', now, now);
    db.close();

    const origin = 'https://account.releasekit.example.com';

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

    for (const toolName of ['li1_list_links', 'banner_list_works'] as const) {
      const scopedHubRes = await callIntegrationTool(scopedToken, toolName, { circleId });
      expect(scopedHubRes.status, JSON.stringify(scopedHubRes.json)).toBe(200);
      const scopedCircle = scopedHubRes.json.data?.circle as {
        workScoped?: boolean;
        works: Array<{ id: string }>;
      };
      expect(scopedCircle.workScoped).toBe(true);
      expect(scopedCircle.works.map((work) => work.id)).toEqual([workA]);

      const allWorksHubRes = await callIntegrationTool(allWorksToken, toolName, { circleId });
      expect(allWorksHubRes.status, JSON.stringify(allWorksHubRes.json)).toBe(200);
      const allWorksCircle = allWorksHubRes.json.data?.circle as Record<string, unknown> & {
        works: Array<{ id: string }>;
      };
      expect(Object.hasOwn(allWorksCircle, 'workScoped')).toBe(false);
      expect(allWorksCircle.works.map((work) => work.id).sort()).toEqual([workA, workB].sort());
    }
  } finally {
    await mf.dispose();
  }
});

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
  }
}

async function createInProcessAccountMiniflare(stateDir: string, aiPrompts?: string[]) {
  rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(stateDir, { recursive: true });
  const builtConfig = JSON.parse(
    readFileSync(path.resolve('dist/releasekit_account/wrangler.json'), 'utf8'),
  ) as { vars: Record<string, string> };

  const mf = new Miniflare(convertV4MiniflareOptions({
    resourcePersistencePath: stateDir,
    logRequests: false,
    workers: [
      {
        name: 'releasekit-account',
        scriptPath: path.resolve('dist/releasekit_account/index.js'),
        modules: true,
        compatibilityDate: '2026-08-08',
        compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
        bindings: {
          ...builtConfig.vars,
          APP_ORIGIN: 'https://account.releasekit.example.com',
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
          AUTH_IP_LIMITER: { namespace_id: '7', simple: { limit: 200, period: 60 } },
          OAUTH_REGISTER_IP_LIMITER: { namespace_id: '8', simple: { limit: 200, period: 60 } },
          OAUTH_REGISTER_GLOBAL_LIMITER: { namespace_id: '9', simple: { limit: 200, period: 60 } },
          SSO_TOKEN_IP_LIMITER: { namespace_id: '10', simple: { limit: 200, period: 60 } },
          INTEGRATION_TOKEN_IP_LIMITER: { namespace_id: '11', simple: { limit: 200, period: 60 } },
          INTENT_NAV_USER_LIMITER: { namespace_id: '12', simple: { limit: 200, period: 60 } },
          LOGSET_OPERATION_LIMITER: { namespace_id: '13', simple: { limit: 200, period: 60 } },
          BANNER_OPERATION_LIMITER: { namespace_id: '14', simple: { limit: 200, period: 60 } },
          LI1_OPERATION_LIMITER: { namespace_id: '15', simple: { limit: 200, period: 60 } },
          LI1_READ_LIMITER: { namespace_id: '16', simple: { limit: 200, period: 60 } },
          LI1_AI_SEARCH_LIMITER: { namespace_id: '17', simple: { limit: 200, period: 60 } },
          CLIP_SYMBOL_UPLOAD_LIMITER: { namespace_id: '18', simple: { limit: 200, period: 60 } },
        },
      },
      {
        name: 'ai-spy',
        modules: true,
        compatibilityDate: '2026-08-08',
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

  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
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
  void aiPrompts;
  return { mf, accountDb, bannerDb, li1Db, logsetDb, clipDb };
}

test('[PR2-1] user_authorized circle integration redacts unconsented account PII and revokes tokens on member departure', async () => {
  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const { mf, accountDb } = await createInProcessAccountMiniflare(path.join(outputDir, 'pr2-1-state'));
  const origin = 'https://account.releasekit.example.com';

  try {
    const now = Date.now();
    const circleId = randomUUID();
    const ownerId = randomUUID();
    const targetId = randomUUID();
    const leaverId = randomUUID();
    const ownerSession = randomBytes(32).toString('base64url');
    const targetSession = randomBytes(32).toString('base64url');
    const leaverSession = randomBytes(32).toString('base64url');

    for (const [uid, email, display, devMode, tok] of [
      [ownerId, 'owner@circle.example', 'Owner Name', 0, ownerSession],
      [targetId, 'private-target@secret-pii.example', 'Target Private Name', 1, targetSession],
      [leaverId, 'private-leaver@secret-pii.example', 'Leaver Private Name', 0, leaverSession],
    ] as const) {
      await accountDb.prepare(
        "INSERT INTO users(id, email, email_verified_at, display_name, theme, developer_mode, status, webauthn_user_id, created_at, updated_at) VALUES(?, ?, ?, ?, 'dark', ?, 'active', ?, ?, ?)",
      ).bind(uid, email, now, display, devMode, uid, now, now).run();
      await accountDb.prepare(
        "INSERT INTO sessions(id, user_id, token_hash, device_name, user_agent, country, created_at, last_used_at, expires_at, absolute_expires_at, revoked_at, authentication_method) VALUES(?, ?, ?, 'E2E', 'Playwright', NULL, ?, ?, ?, ?, NULL, 'passkey')",
      ).bind(randomUUID(), uid, base64UrlSha256(tok), now, now, now + 86_400_000, now + 86_400_000).run();
    }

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
      const challenge = base64UrlSha256(verifier);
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

    const targetTokens = await authorizeUserToken(targetSession, 10);
    const leaverTokens = await authorizeUserToken(leaverSession, 11);

    const getAccRes = await mf.dispatchFetch(`${origin}/integration/v1/tools/call`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${targetTokens.access_token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name: 'get_account', input: {} }),
    });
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
  } finally {
    await mf.dispose();
  }
});

test('[PR2-2] Remote MCP enforces external_integrations_enabled = 1 on consent and live tool execution without breaking WebMCP', async () => {
  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const { mf, accountDb, li1Db } = await createInProcessAccountMiniflare(path.join(outputDir, 'pr2-2-state'));
  const origin = 'https://account.releasekit.example.com';

  try {
    const now = Date.now();
    const userId = randomUUID();
    const sessionToken = randomBytes(32).toString('base64url');
    const enabledCircleId = randomUUID();
    const disabledCircleId = randomUUID();

    await accountDb.prepare(
      "INSERT INTO users(id, email, email_verified_at, display_name, theme, status, webauthn_user_id, created_at, updated_at) VALUES(?, 'mcp-owner@example.com', ?, 'MCP Owner', 'dark', 'active', ?, ?, ?)",
    ).bind(userId, now, userId, now, now).run();
    await accountDb.prepare(
      "INSERT INTO sessions(id, user_id, token_hash, device_name, user_agent, country, created_at, last_used_at, expires_at, absolute_expires_at, revoked_at, authentication_method) VALUES(?, ?, ?, 'E2E', 'Playwright', NULL, ?, ?, ?, ?, NULL, 'passkey')",
    ).bind(randomUUID(), userId, base64UrlSha256(sessionToken), now, now, now + 86_400_000, now + 86_400_000).run();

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
      scope: 'account.read circles.read links.read',
      state: randomBytes(16).toString('hex'),
      code_challenge: base64UrlSha256(verifier),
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
        scopes: ['account.read', 'circles.read', 'links.read'],
        circleIds: [disabledCircleId],
      }),
    });
    expect(deniedDisabledSelect.status).toBe(422);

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
        scopes: ['account.read', 'circles.read', 'links.read'],
        circleIds: [enabledCircleId],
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

    const beforeDisableLinks = await callMcpToolViaMiniflare(mf, mcpToken, 'li1_list_links', enabledCircleId, 1);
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

    const afterDisableCircle = await callMcpToolViaMiniflare(mf, mcpToken, 'get_circle', enabledCircleId, 3);
    expect(afterDisableCircle.isError).toBe(true);

    const afterDisableLinks = await callMcpToolViaMiniflare(mf, mcpToken, 'li1_list_links', enabledCircleId, 4);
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
  } finally {
    await mf.dispose();
  }
});

test('[PR2-3] Work-scoped and least-privilege integration.manage callers cannot leak out-of-scope integrations, guides, member usage PII, or mutate circle settings', async () => {
  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const { mf, accountDb } = await createInProcessAccountMiniflare(path.join(outputDir, 'pr2-3-state'));
  const origin = 'https://account.releasekit.example.com';

  try {
    const now = Date.now();
    const circleId = randomUUID();
    const workA = randomUUID();
    const workB = randomUUID();
    const ownerId = randomUUID();
    const limitedMemberId = randomUUID();
    const groupId = randomUUID();
    const ownerSession = randomBytes(32).toString('base64url');
    const limitedSession = randomBytes(32).toString('base64url');

    for (const [uid, email, display, tok] of [
      [ownerId, 'owner-secret@circle.example', 'Confidential Owner Name', ownerSession],
      [limitedMemberId, 'limited@circle.example', 'Limited Integration Manager', limitedSession],
    ] as const) {
      await accountDb.prepare(
        "INSERT INTO users(id, email, email_verified_at, display_name, theme, status, webauthn_user_id, created_at, updated_at) VALUES(?, ?, ?, ?, 'dark', 'active', ?, ?, ?)",
      ).bind(uid, email, now, display, uid, now, now).run();
      await accountDb.prepare(
        "INSERT INTO sessions(id, user_id, token_hash, device_name, user_agent, country, created_at, last_used_at, expires_at, absolute_expires_at, revoked_at, authentication_method) VALUES(?, ?, ?, 'E2E', 'Playwright', NULL, ?, ?, ?, ?, NULL, 'passkey')",
      ).bind(randomUUID(), uid, base64UrlSha256(tok), now, now, now + 86_400_000, now + 86_400_000).run();
    }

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

    async function createSvcIntegration(name: string, permissions: string[], workIds: string[]) {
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
          mode: 'service_account',
          memberOnly: false,
          permissions,
          workIds,
          redirectUris: [],
        }),
      });
      expect(res.status).toBe(201);
      return (await res.json() as { data: { id: string; clientId: string; clientSecret: string } }).data;
    }

    const ownerWide = await createSvcIntegration('Owner Wide Secret', ['circle.delete', 'circle.manage', 'work.view'], []);
    const workBOnly = await createSvcIntegration('Work B Secret Integration', ['work.view', 'link.view'], [workB]);
    const workAManager = await createSvcIntegration(
      'Work A Scoped Manager',
      ['integration.manage', 'circle.manage', 'circle.delete', 'member.view', 'member.invite', 'member.manage', 'permission.manage', 'work.view', 'link.view'],
      [workA],
    );
    const workAChild = await createSvcIntegration('Work A Child', ['work.view'], [workA]);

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

    async function callScopedTool(name: string, input: Record<string, unknown>) {
      const res = await mf.dispatchFetch(`${origin}/integration/v1/tools/call`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${scopedToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, input }),
      });
      const raw = await res.text();
      return { status: res.status, raw, json: JSON.parse(raw) as { data?: unknown; error?: { code: string } } };
    }

    const scopedList = await callScopedTool('list_circle_integrations', { circleId });
    expect(scopedList.status).toBe(200);
    const listedIds = (scopedList.json.data as Array<{ id: string }>).map((item) => item.id);
    expect(listedIds.sort()).toEqual([workAChild.id, workAManager.id].sort());
    expect(scopedList.raw).not.toContain(ownerWide.clientId);
    expect(scopedList.raw).not.toContain(workBOnly.clientId);
    expect(scopedList.raw).not.toContain(workB);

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
  } finally {
    await mf.dispose();
  }
});

test('[PR2-4] Banner Hub tools and navigation search enforce work.view, and li1 assistLinkSearch enforces workScoped', async () => {
  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const { mf, accountDb, bannerDb, li1Db } = await createInProcessAccountMiniflare(path.join(outputDir, 'pr2-4-state'));
  const origin = 'https://account.releasekit.example.com';

  try {
    const now = Date.now();
    const circleId = randomUUID();
    const workA = randomUUID();
    const workB = randomUUID();
    const ownerId = randomUUID();
    const noWorkViewUserId = randomUUID();
    const groupId = randomUUID();
    const ownerSession = randomBytes(32).toString('base64url');
    const noWorkViewSession = randomBytes(32).toString('base64url');

    for (const [uid, email, tok] of [
      [ownerId, 'owner-hub@example.com', ownerSession],
      [noWorkViewUserId, 'noworkview@example.com', noWorkViewSession],
    ] as const) {
      await accountDb.prepare(
        "INSERT INTO users(id, email, email_verified_at, display_name, theme, status, webauthn_user_id, created_at, updated_at) VALUES(?, ?, ?, 'Hub User', 'dark', 'active', ?, ?, ?)",
      ).bind(uid, email, now, uid, now, now).run();
      await accountDb.prepare(
        "INSERT INTO sessions(id, user_id, token_hash, device_name, user_agent, country, created_at, last_used_at, expires_at, absolute_expires_at, revoked_at, authentication_method) VALUES(?, ?, ?, 'E2E', 'Playwright', NULL, ?, ?, ?, ?, NULL, 'passkey')",
      ).bind(randomUUID(), uid, base64UrlSha256(tok), now, now, now + 86_400_000, now + 86_400_000).run();
    }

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

    const noWorkViewIntRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/circles/${circleId}/clients`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: `__Host-account_session=${ownerSession}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Banner No WorkView',
        description: '',
        mode: 'service_account',
        memberOnly: false,
        permissions: ['banner.view'],
        workIds: [],
        redirectUris: [],
      }),
    });
    expect(noWorkViewIntRes.status).toBe(201);
    const noWorkViewInt = (await noWorkViewIntRes.json() as { data: { clientId: string; clientSecret: string } }).data;
    const noWorkViewTok = (await (await mf.dispatchFetch(`${origin}/integration/v1/token`, {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.40', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: noWorkViewInt.clientId,
        client_secret: noWorkViewInt.clientSecret,
      }).toString(),
    })).json() as { access_token: string }).access_token;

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

    const workALi1IntRes = await mf.dispatchFetch(`${origin}/api/v1/integrations/circles/${circleId}/clients`, {
      method: 'POST',
      headers: { Origin: origin, Cookie: `__Host-account_session=${ownerSession}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Work A LI1 Assist',
        description: '',
        mode: 'service_account',
        memberOnly: false,
        permissions: ['work.view', 'link.view'],
        workIds: [workA],
        redirectUris: [],
      }),
    });
    expect(workALi1IntRes.status).toBe(201);
    const workALi1Int = (await workALi1IntRes.json() as { data: { clientId: string; clientSecret: string } }).data;
    const workALi1Tok = (await (await mf.dispatchFetch(`${origin}/integration/v1/token`, {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '198.51.100.41', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: workALi1Int.clientId,
        client_secret: workALi1Int.clientSecret,
      }).toString(),
    })).json() as { access_token: string }).access_token;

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
          export { listBanners, listWorkBanners } from './banner-core/src/banners';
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
        email: 'integration@account.releasekit.example.com',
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
  } finally {
    await mf.dispose();
  }
});
