import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { inflateRawSync, inflateSync } from 'node:zlib';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, test } from './support/fixtures';
import { sanitizeSentryEvent } from '../../shared/tracking';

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

function collectEsModules(rootDir: string, entryPath: string) {
  const entry = path.resolve(entryPath);
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const d of readdirSync(dir, { withFileTypes: true })) {
      const full = path.resolve(dir, d.name);
      if (d.isDirectory()) walk(full);
      else if (d.isFile() && full.endsWith('.js') && full !== entry) files.push(full);
    }
  };
  walk(rootDir);
  files.sort();
  return [entry, ...files].map((filePath) => ({ type: 'ESModule' as const, path: filePath }));
}

function contentTypeForExt(filePath: string): string {
  if (filePath.endsWith('.html')) return 'text/html; charset=utf-8';
  if (filePath.endsWith('.js')) return 'text/javascript; charset=utf-8';
  if (filePath.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filePath.endsWith('.woff2')) return 'font/woff2';
  if (filePath.endsWith('.svg')) return 'image/svg+xml';
  if (filePath.endsWith('.png')) return 'image/png';
  return 'application/octet-stream';
}

test('Worker Sentry events strip HTTP request bodies, cookies, and SSO callback query codes across services', async () => {
  const sanitized = sanitizeSentryEvent({
    message: 'Token exchange failed for /invite/rawInviteSecret123?code=rawQueryCode123',
    request: {
      url: 'https://account.releasekit.example.com/integration/v1/token?code=rawQueryCode123&state=rawState123',
      query_string: 'code=rawQueryCode123&state=rawState123',
      headers: {
        Authorization: 'Bearer rawBearerSecret123',
        Cookie: '__Host-account_session=rawSessionCookie123',
        Referer: 'https://account.releasekit.example.com/invite/rawInviteSecret123?token=rawMagicToken123',
      },
      cookies: { '__Host-account_session': 'rawSessionCookie123' },
      data: 'grant_type=authorization_code&client_secret=rawClientSecret123&code=rawBodyCode123&refresh_token=rawRefresh123',
    },
  } as Parameters<typeof sanitizeSentryEvent>[0] & {
    request: { cookies?: Record<string, string>; data?: unknown };
  });
  const serializedSanitized = JSON.stringify(sanitized);
  expect(serializedSanitized).not.toContain('rawClientSecret123');
  expect(serializedSanitized).not.toContain('rawBodyCode123');
  expect(serializedSanitized).not.toContain('rawRefresh123');
  expect(serializedSanitized).not.toContain('rawSessionCookie123');
  expect(serializedSanitized).not.toContain('rawBearerSecret123');
  expect(serializedSanitized).not.toContain('rawQueryCode123');
  expect(serializedSanitized).not.toContain('rawState123');
  expect(serializedSanitized).not.toContain('rawMagicToken123');
  expect(() =>
    sanitizeSentryEvent({
      request: {
        url: '/relative/path?token=rawRelativeToken123',
        query_string: null as unknown as string,
      },
    }),
  ).not.toThrow();

  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const stateDir = path.join(outputDir, 'telemetry-worker-sentry-state');
  rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(stateDir, { recursive: true });

  const accountBuiltConfig = JSON.parse(
    readFileSync(path.resolve('dist/releasekit_account/wrangler.json'), 'utf8'),
  ) as { vars: Record<string, string> };

  const mf = new Miniflare(convertV4MiniflareOptions({
    resourcePersistencePath: stateDir,
    logRequests: false,
    workers: [
      {
        name: 'test-gateway',
        modules: true,
        compatibilityDate: '2026-08-08',
        serviceBindings: {
          ACCOUNT: 'releasekit-account',
          LI1: 'releasekit-li1',
          SINK: 'sentry-sink',
        },
        script: `
          export default {
            fetch(request, env) {
              const host = new URL(request.url).hostname;
              if (host === 'sink.internal') return env.SINK.fetch(request);
              if (host === 'li1.releasekit.example.com' || host === 'links.releasekit.example.com') return env.LI1.fetch(request);
              return env.ACCOUNT.fetch(request);
            }
          };
        `,
      },
      {
        name: 'sentry-sink',
        modules: true,
        compatibilityDate: '2026-08-08',
        script: `
          const envelopes = [];
          export default {
            async fetch(request) {
              const url = new URL(request.url);
              if (url.hostname === 'sink.internal' && url.pathname === '/envelopes') {
                return Response.json(envelopes);
              }
              if (url.origin === 'https://clip.releasekit.example.com' && url.pathname.endsWith('/envelope/')) {
                const bytes = new Uint8Array(await request.arrayBuffer());
                let binary = '';
                for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
                envelopes.push({ url: request.url, base64: btoa(binary) });
                return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
              }
              return new Response('blocked', { status: 502 });
            }
          };
        `,
      },
      {
        name: 'releasekit-account',
        scriptPath: path.resolve('dist/releasekit_account/index.js'),
        modules: true,
        compatibilityDate: '2026-08-08',
        compatibilityFlags: ['nodejs_compat'],
        outboundService: 'sentry-sink',
        bindings: {
          ...accountBuiltConfig.vars,
          APP_ORIGIN: 'https://account.releasekit.example.com',
          INTENT_NAVIGATION_ENABLED: 'false',
        },
        kvNamespaces: { OAUTH_KV: 'telemetry-oauth-kv' },
        d1Databases: { DB: 'unmigrated-account-db' },
        r2Buckets: ['MEDIA'],
        versionMetadata: 'CF_VERSION_METADATA',
        ratelimits: {
          AUTH_IP_LIMITER: { namespace_id: '1', simple: { limit: 100, period: 60 } },
          OAUTH_REGISTER_IP_LIMITER: { namespace_id: '2', simple: { limit: 100, period: 60 } },
          OAUTH_REGISTER_GLOBAL_LIMITER: { namespace_id: '3', simple: { limit: 100, period: 60 } },
          SSO_TOKEN_IP_LIMITER: { namespace_id: '4', simple: { limit: 100, period: 60 } },
          INTEGRATION_TOKEN_IP_LIMITER: { namespace_id: '5', simple: { limit: 100, period: 60 } },
          INTENT_NAV_USER_LIMITER: { namespace_id: '6', simple: { limit: 100, period: 60 } },
        },
      },
      {
        name: 'releasekit-li1',
        outboundService: 'sentry-sink',
        modulesRoot: path.resolve('../li1/dist/li1_arito'),
        modules: collectEsModules(
          path.resolve('../li1/dist/li1_arito'),
          path.resolve('../li1/dist/li1_arito/index.js'),
        ),
        compatibilityDate: '2026-08-08',
        compatibilityFlags: ['nodejs_compat'],
        assets: {
          directory: path.resolve('../li1/dist/client'),
          binding: 'ASSETS',
          routerConfig: { has_user_worker: true },
          assetConfig: { not_found_handling: 'single-page-application' },
        },
        d1Databases: { DB: 'unmigrated-li1-db' },
        bindings: {
          APP_ORIGIN: 'https://li1.releasekit.example.com',
          SHORT_ORIGIN: 'https://links.releasekit.example.com',
          ACCOUNT_ORIGIN: 'https://account.releasekit.example.com',
          REDIRECT_APP_TO_ACCOUNT: 'true',
          SSO_CLIENT_ID: 'li1',
          SESSION_TTL_DAYS: '30',
          SESSION_MAX_LIFETIME_DAYS: '90',
        },
        ratelimits: {
          SSO_IP_LIMITER: { namespace_id: '7', simple: { limit: 100, period: 60 } },
          SSO_TOTAL_LIMITER: { namespace_id: '8', simple: { limit: 100, period: 60 } },
          OPERATION_LIMITER: { namespace_id: '9', simple: { limit: 100, period: 60 } },
          PUBLIC_REDIRECT_LIMITER: { namespace_id: '10', simple: { limit: 100, period: 60 } },
          READ_LIMITER: { namespace_id: '11', simple: { limit: 100, period: 60 } },
          AI_SEARCH_LIMITER: { namespace_id: '12', simple: { limit: 100, period: 60 } },
        },
      },
    ],
  }));

  try {
    const readSinkEnvelopes = async () => {
      const res = await mf.dispatchFetch('https://sink.internal/envelopes');
      const list = await res.json() as Array<{ url: string; base64: string }>;
      return list.map((item) => ({ url: item.url, body: Buffer.from(item.base64, 'base64') }));
    };

    const tokenSecret = 'liveIntegrationClientSecretValue9876543210';
    const refreshSecret = 'liveIntegrationRefreshTokenValue9876543210';
    const cookieSecret = 'liveAccountSessionCookieValue9876543210';

    const accountErrRes = await mf.dispatchFetch('https://account.releasekit.example.com/integration/v1/token?code=liveQueryCode987', {
      method: 'POST',
      headers: {
        'CF-Connecting-IP': '198.51.100.42',
        'Content-Type': 'application/x-www-form-urlencoded',
        Cookie: `__Host-account_session=${cookieSecret}`,
      },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        client_id: 'ari_test_client_id',
        client_secret: tokenSecret,
        refresh_token: refreshSecret,
      }).toString(),
    });
    expect(accountErrRes.status).toBe(500);

    await expect.poll(async () => (await readSinkEnvelopes()).length, { timeout: 10_000 }).toBeGreaterThan(0);
    const afterAccount = await readSinkEnvelopes();
    const accountEnvelopeCount = afterAccount.length;
    const accountEvents = afterAccount.flatMap((entry) =>
      parseSentryEnvelope(entry.body)
        .filter((item) => item.header.type === 'event')
        .map((item) => JSON.parse(item.payload.toString('utf8')) as Record<string, unknown>),
    );
    expect(accountEvents.length).toBeGreaterThan(0);
    const accountJson = JSON.stringify(accountEvents);
    expect(accountJson).not.toContain(tokenSecret);
    expect(accountJson).not.toContain(refreshSecret);
    expect(accountJson).not.toContain(cookieSecret);
    expect(accountJson).not.toContain('liveQueryCode987');

    const ssoCodeSecret = 'ssoCallbackSecretCodeValue1234567890';
    const ssoStateSecret = 'ssoCallbackSecretStateValue1234567890';
    const li1CookieSecret = 'li1SsoCookieSecretValue1234567890';
    const li1ErrRes = await mf.dispatchFetch(
      `https://li1.releasekit.example.com/api/v1/auth/callback?code=${ssoCodeSecret}&state=${ssoStateSecret}`,
      {
        method: 'GET',
        headers: {
          'CF-Connecting-IP': '198.51.100.43',
          Cookie: `__Host-li1_sso_${createHash('sha256').update(ssoStateSecret).digest('hex').slice(0, 16)}=${ssoStateSecret}; __Host-li1_sso_${createHash('sha256').update(ssoStateSecret).digest('base64url').slice(0, 16)}=${ssoStateSecret}; __Host-li1_session=${li1CookieSecret}`,
          Referer: `https://account.releasekit.example.com/authorize?code=${ssoCodeSecret}&state=${ssoStateSecret}`,
        },
      },
    );
    expect(li1ErrRes.status).toBe(500);

    await expect.poll(async () => (await readSinkEnvelopes()).length, { timeout: 10_000 }).toBeGreaterThan(accountEnvelopeCount);
    const allCaptured = await readSinkEnvelopes();
    const allEvents = allCaptured.flatMap((entry) =>
      parseSentryEnvelope(entry.body)
        .filter((item) => item.header.type === 'event')
        .map((item) => JSON.parse(item.payload.toString('utf8')) as Record<string, unknown>),
    );
    const allJson = JSON.stringify(allEvents);
    expect(allJson).not.toContain(ssoCodeSecret);
    expect(allJson).not.toContain(ssoStateSecret);
    expect(allJson).not.toContain(li1CookieSecret);
  } finally {
    await mf.dispose();
  }
});

test('Account omits browser-direct CSP report-to endpoints on token-bearing and OAuth consent routes while keeping CSP enforcement', async ({ request }) => {
  const loginRes = await request.get('/login');
  expect(loginRes.status()).toBe(200);
  const loginCsp = loginRes.headers()['content-security-policy'] ?? '';
  expect(loginCsp).toContain("default-src 'self'");
  expect(loginCsp).toContain("frame-ancestors 'none'");
  expect(loginCsp).toContain('report-to csp-endpoint');
  expect(loginRes.headers()['reporting-endpoints']).toContain('csp-endpoint=');

  for (const reportingAllowedPath of ['/invite/pending', '/api/v1/invitations/pending']) {
    const allowedRes = await request.get(reportingAllowedPath, { maxRedirects: 0 });
    expect(allowedRes.headers()['content-security-policy'] ?? '', reportingAllowedPath).toContain('report-to csp-endpoint');
    expect(allowedRes.headers()['reporting-endpoints'], reportingAllowedPath).toContain('csp-endpoint=');
  }

  for (const sensitivePath of [
    '/invite/liveBearerInviteToken123',
    '/api/v1/invitations/liveBearerInviteToken123',
    '/api/v1/invitations/liveBearerInviteToken123/icon',
    '/login/email?token=liveMagicToken123',
    '/login/email/subpath',
    '/register/verify?token=liveRegisterVerifyToken123',
    '/register/verify/subpath',
    '/account/restore/subpath',
    '/email-change/confirm?token=liveEmailConfirmToken123',
    '/email-change/cancel?token=liveEmailCancelToken123',
    '/email-change/restore?token=liveEmailRestoreToken123',
    '/authorize?response_type=code&client_id=test&state=1234567890123456',
    '/authorize/?client_id=test&redirect_uri=https%3A%2F%2Fclient.example%2Fcb',
    '/authorize/subpath?client_id=test',
    '/integration/authorize?response_type=code&client_id=ari_test&state=1234567890123456',
    '/integration/authorize/?client_id=ari_test',
    '/integration/authorize/subpath?client_id=ari_test',
    '/api/v1/auth/oauth/google/callback?error=access_denied',
    '/api/v1/sso/authorize?client_id=li1',
  ]) {
    const res = await request.get(sensitivePath, { maxRedirects: 0 });
    const headers = res.headers();
    const csp = headers['content-security-policy'] ?? '';
    expect(csp, `${sensitivePath} must enforce CSP`).toContain("default-src 'self'");
    expect(csp, `${sensitivePath} must block framing`).toContain("frame-ancestors 'none'");
    expect(headers['x-frame-options'], `${sensitivePath} X-Frame-Options`).toBe('DENY');
    expect(csp, `${sensitivePath} must not instruct browser to send document-uri via report-to`).not.toContain('report-to');
    expect(headers['reporting-endpoints'], `${sensitivePath} Reporting-Endpoints`).toBeUndefined();
    expect(headers['report-to'], `${sensitivePath} Report-To`).toBeUndefined();
  }

  for (const tokenEndpoint of ['/oauth/token', '/integration/v1/token', '/api/v1/sso/token']) {
    const res = await request.post(tokenEndpoint, {
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      data: 'grant_type=authorization_code',
      maxRedirects: 0,
    });
    const headers = res.headers();
    const csp = headers['content-security-policy'] ?? '';
    expect(csp, `${tokenEndpoint} must not instruct browser to send document-uri via report-to`).not.toContain('report-to');
    expect(headers['reporting-endpoints'], `${tokenEndpoint} Reporting-Endpoints`).toBeUndefined();
    expect(headers['report-to'], `${tokenEndpoint} Report-To`).toBeUndefined();
  }
});

test('li1 /index.html runs through Worker redirect and CSP, and li1/banner/logset Session Replay masks private DOM text', async ({ browser }) => {
  const li1WranglerRaw = readFileSync(path.resolve('../li1/wrangler.jsonc'), 'utf8')
    .replace(/^\s*\/\/.*$/gmu, '');
  const li1Wrangler = JSON.parse(li1WranglerRaw) as {
    assets?: { run_worker_first?: string[] };
  };
  const mf = new Miniflare(convertV4MiniflareOptions({
    logRequests: false,
    workers: [
      {
        name: 'releasekit-li1',
        modulesRoot: path.resolve('../li1/dist/li1_arito'),
        modules: collectEsModules(
          path.resolve('../li1/dist/li1_arito'),
          path.resolve('../li1/dist/li1_arito/index.js'),
        ),
        compatibilityDate: '2026-08-08',
        compatibilityFlags: ['nodejs_compat'],
        assets: {
          directory: path.resolve('../li1/dist/client'),
          binding: 'ASSETS',
          run_worker_first: li1Wrangler.assets?.run_worker_first,
          routerConfig: { has_user_worker: true },
          assetConfig: {
            not_found_handling: 'single-page-application',
          },
        },
        d1Databases: { DB: 'li1-index-bypass-db' },
        bindings: {
          APP_ORIGIN: 'https://li1.releasekit.example.com',
          SHORT_ORIGIN: 'https://links.releasekit.example.com',
          ACCOUNT_ORIGIN: 'https://account.releasekit.example.com',
          REDIRECT_APP_TO_ACCOUNT: 'true',
          SSO_CLIENT_ID: 'li1',
          SESSION_TTL_DAYS: '30',
          SESSION_MAX_LIFETIME_DAYS: '90',
        },
        ratelimits: {
          SSO_IP_LIMITER: { namespace_id: '13', simple: { limit: 100, period: 60 } },
          SSO_TOTAL_LIMITER: { namespace_id: '14', simple: { limit: 100, period: 60 } },
          OPERATION_LIMITER: { namespace_id: '15', simple: { limit: 100, period: 60 } },
          PUBLIC_REDIRECT_LIMITER: { namespace_id: '16', simple: { limit: 100, period: 60 } },
          READ_LIMITER: { namespace_id: '17', simple: { limit: 100, period: 60 } },
          AI_SEARCH_LIMITER: { namespace_id: '18', simple: { limit: 100, period: 60 } },
        },
      },
    ],
  }));

  try {
    const indexRes = await mf.dispatchFetch('https://li1.releasekit.example.com/index.html', {
      method: 'GET',
      redirect: 'manual',
    });
    expect(indexRes.status).toBe(302);
    expect(indexRes.headers.get('Location')).toBe('https://account.releasekit.example.com/app/links');
    expect(indexRes.headers.get('Content-Security-Policy') ?? '').toContain("frame-ancestors 'none'");
  } finally {
    await mf.dispose();
  }

  for (const appName of ['li1', 'banner', 'logset'] as const) {
    const clientDir = path.resolve(`../${appName}/dist/client`);
    const secretText = `PrivateDomSecret_${appName}_998877`;
    const querySecret = `CallbackCodeSecret_${appName}_554433`;
    const envelopes: Buffer[] = [];

    const server = createServer((req, res) => {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (reqUrl.pathname.startsWith('/api/')) {
        setTimeout(() => {
          if (!res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{}');
          }
        }, 4_000);
        return;
      }
      const candidate = path.resolve(clientDir, `.${reqUrl.pathname}`);
      const target = candidate.startsWith(clientDir) && existsSync(candidate) && statSync(candidate).isFile()
        ? candidate
        : path.join(clientDir, 'index.html');
      res.writeHead(200, { 'Content-Type': contentTypeForExt(target) });
      res.end(readFileSync(target));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Failed to bind local test server');

    const context = await browser.newContext();
    const page = await context.newPage();
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
        return route.continue();
      }
      if (url.origin === 'https://clip.releasekit.example.com' && url.pathname.endsWith('/envelope/')) {
        const body = route.request().postDataBuffer();
        if (body) envelopes.push(body);
        return route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      }
      return route.abort('blockedbyclient');
    });

    try {
      await page.goto(`http://127.0.0.1:${address.port}/app?code=${querySecret}&token=${querySecret}`, {
        waitUntil: 'load',
      });
      await page.evaluate((secret) => {
        const marker = document.createElement('p');
        marker.id = 'replay-secret-probe';
        marker.textContent = secret;
        document.body.appendChild(marker);
        setTimeout(() => {
          throw new Error('E2E replay probe uncaught error');
        }, 20);
      }, secretText);

      let recordings: Array<Array<Record<string, unknown>>> = [];
      let events: Array<Record<string, unknown>> = [];
      await expect.poll(() => {
        recordings = [];
        events = [];
        for (const envelope of envelopes) {
          for (const item of parseSentryEnvelope(envelope)) {
            if (item.header.type === 'replay_recording') {
              recordings.push(decodeReplayRecordingEvents(item.payload));
            } else if (item.header.type === 'event' || item.header.type === 'replay_event') {
              events.push(JSON.parse(item.payload.toString('utf8')) as Record<string, unknown>);
            }
          }
        }
        return recordings.length > 0 && events.length > 0;
      }, { timeout: 15_000, message: `${appName} replay envelope capture` }).toBe(true);

      const recordingsJson = JSON.stringify(recordings);
      expect(recordingsJson, `${appName} replay recording must mask DOM text`).not.toContain(secretText);
      const eventsJson = JSON.stringify(events);
      expect(eventsJson, `${appName} sentry events must redact query secrets`).not.toContain(querySecret);
    } finally {
      await context.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }
});
