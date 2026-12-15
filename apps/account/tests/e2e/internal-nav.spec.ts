import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import type { ExtraNavSection } from '@service-arito/ui';
import { expect, test } from './support/fixtures';
import {
  parseInternalNavConfig,
  resolveExtraNavSectionsForCircleIds,
  resolveWorkspaceSwitchForCircleIds,
  safeInternalNavHref,
} from '../../worker/core/internal-nav';

function openSqliteInDir(directory: string): DatabaseSync {
  const files = readdirSync(directory).filter((file) => file.endsWith('.sqlite') && file !== 'metadata.sqlite');
  if (files.length !== 1) throw new Error(`Invalid D1 sqlite file count (${directory}): ${files.length}`);
  const db = new DatabaseSync(path.join(directory, files[0]!));
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  return db;
}

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

function readBuiltVars(): Record<string, string> {
  const builtConfig = JSON.parse(
    readFileSync(path.resolve('dist/releasekit_account/wrangler.json'), 'utf8'),
  ) as { vars: Record<string, string> };
  return builtConfig.vars;
}

async function createInternalNavMiniflare(
  stateDir: string,
  extraEnv: Partial<Record<'INTERNAL_STAFF_CIRCLE_ID' | 'INTERNAL_NAV_ITEMS_JSON', string>>,
  resetState = false,
): Promise<Miniflare> {
  if (resetState) {
    rmSync(stateDir, { recursive: true, force: true });
  }
  mkdirSync(stateDir, { recursive: true });
  const builtVars = readBuiltVars();

  return new Miniflare(convertV4MiniflareOptions({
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
          ...builtVars,
          APP_ORIGIN: 'https://account.releasekit.example.com',
          INTENT_NAVIGATION_ENABLED: 'false',
          ...extraEnv,
        },
        kvNamespaces: { OAUTH_KV: 'oauth-kv' },
        d1Databases: { DB: 'internal-nav-db' },
        r2Buckets: ['MEDIA'],
        versionMetadata: 'CF_VERSION_METADATA',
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
        name: 'internal-rpc-bridge',
        modules: true,
        compatibilityDate: '2026-08-08',
        routes: ['bridge.internal/*'],
        serviceBindings: {
          LI1: { name: 'releasekit-account', entrypoint: 'Li1InternalApi' },
          BANNER: { name: 'releasekit-account', entrypoint: 'BannerInternalApi' },
          LOGSET: { name: 'releasekit-account', entrypoint: 'LogsetInternalApi' },
          CLIP: { name: 'releasekit-account', entrypoint: 'ClipInternalApi' },
        },
        script: `
          export default {
            async fetch(request, env) {
              const url = new URL(request.url);
              const parts = url.pathname.split('/').filter(Boolean);
              const target = parts[0];
              const path = '/' + parts.slice(1).join('/');
              const bindings = { li1: env.LI1, banner: env.BANNER, logset: env.LOGSET, clip: env.CLIP };
              const binding = bindings[target];
              if (!binding) return new Response('Unknown target', { status: 404 });
              return binding.fetch(new Request('https://' + target + '.internal' + path, request));
            }
          };
        `,
      },
      {
        name: 'account-e2e-sister-services',
        scriptPath: path.resolve('tests/e2e/sister-services/worker.js'),
        modules: true,
        compatibilityDate: '2026-08-08',
      },
    ],
  }));
}

type SeededFixtures = {
  staffCircleId: string;
  otherCircleId: string;
  staffUserId: string;
  staffSessionId: string;
  staffSessionToken: string;
  nonMemberUserId: string;
  nonMemberSessionId: string;
  nonMemberSessionToken: string;
  inactiveUserId: string;
  inactiveSessionId: string;
  inactiveSessionToken: string;
  staffIntegrationStaffUserToken: string;
  staffIntegrationNonMemberToken: string;
  staffIntegrationInactiveUserToken: string;
  otherIntegrationStaffUserToken: string;
  serviceAccountToken: string;
};

async function seedInternalNavDb(mf: Miniflare, stateDir: string): Promise<SeededFixtures> {
  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const d1 = await mf.getD1Database('DB');
  await d1.prepare('SELECT 1').first();

  const db = openSqliteInDir(path.join(stateDir, 'd1/miniflare-D1DatabaseObject'));
  db.exec(readFileSync(path.join(outputDir, 'schema.sql'), 'utf8'));

  const now = Date.now();
  const staffCircleId = randomUUID();
  const otherCircleId = randomUUID();

  const staffUserId = randomUUID();
  const staffSessionId = randomUUID();
  const staffSessionToken = randomBytes(32).toString('base64url');

  const nonMemberUserId = randomUUID();
  const nonMemberSessionId = randomUUID();
  const nonMemberSessionToken = randomBytes(32).toString('base64url');

  const inactiveUserId = randomUUID();
  const inactiveSessionId = randomUUID();
  const inactiveSessionToken = randomBytes(32).toString('base64url');

  const insertUser = db.prepare(
    "INSERT INTO users(id, email, email_verified_at, display_name, theme, status, webauthn_user_id, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insertUser.run(staffUserId, `${staffUserId}@example.com`, now, 'Member One', 'dark', 'active', staffUserId, now, now);
  insertUser.run(nonMemberUserId, `${nonMemberUserId}@example.com`, now, 'Member Two', 'light', 'active', nonMemberUserId, now, now);
  insertUser.run(inactiveUserId, `${inactiveUserId}@example.com`, now, 'Inactive Member', 'system', 'deletion_requested', inactiveUserId, now, now);

  const insertSession = db.prepare(
    "INSERT INTO sessions(id, user_id, token_hash, device_name, user_agent, country, created_at, last_used_at, expires_at, absolute_expires_at, revoked_at, authentication_method) VALUES(?, ?, ?, 'E2E', 'Playwright', NULL, ?, ?, ?, ?, NULL, 'passkey')",
  );
  insertSession.run(staffSessionId, staffUserId, sha256Base64Url(staffSessionToken), now, now, now + 86_400_000, now + 86_400_000);
  insertSession.run(nonMemberSessionId, nonMemberUserId, sha256Base64Url(nonMemberSessionToken), now, now, now + 86_400_000, now + 86_400_000);
  insertSession.run(inactiveSessionId, inactiveUserId, sha256Base64Url(inactiveSessionToken), now, now, now + 86_400_000, now + 86_400_000);

  const insertCircle = db.prepare(
    "INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, ?, 'active', ?, ?)",
  );
  insertCircle.run(staffCircleId, 'Staff Group', now, now);
  insertCircle.run(otherCircleId, 'Other Group', now, now);

  const insertEntitlement = db.prepare(
    "INSERT INTO circle_entitlements(circle_id, external_integrations_enabled, updated_at) VALUES(?, 1, ?)",
  );
  insertEntitlement.run(staffCircleId, now);
  insertEntitlement.run(otherCircleId, now);

  const insertMember = db.prepare(
    "INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, ?, ?)",
  );
  // Role 'member' without permission groups ensures extraNavSections depends on active membership, not service permissions.
  insertMember.run(staffCircleId, staffUserId, 'member', now);
  insertMember.run(otherCircleId, staffUserId, 'owner', now);
  insertMember.run(otherCircleId, nonMemberUserId, 'owner', now);
  insertMember.run(staffCircleId, inactiveUserId, 'member', now);

  const staffIntegrationId = randomUUID();
  const otherIntegrationId = randomUUID();
  const serviceIntegrationId = randomUUID();

  const insertIntegration = db.prepare(
    `INSERT INTO circle_integrations
      (id, circle_id, name, description, mode, member_only, client_id, redirect_uris_json, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, '', ?, ?, ?, '["https://example.com/callback"]', 'active', ?, ?, ?)`,
  );
  insertIntegration.run(staffIntegrationId, staffCircleId, 'Staff App', 'user_authorized', 0, `cli_${randomBytes(8).toString('hex')}`, staffUserId, now, now);
  insertIntegration.run(otherIntegrationId, otherCircleId, 'Other App', 'user_authorized', 1, `cli_${randomBytes(8).toString('hex')}`, staffUserId, now, now);
  insertIntegration.run(serviceIntegrationId, staffCircleId, 'Service App', 'service_account', 0, `cli_${randomBytes(8).toString('hex')}`, staffUserId, now, now);

  const grantStaffForStaffUser = randomUUID();
  const grantStaffForNonMember = randomUUID();
  const grantStaffForInactive = randomUUID();
  const grantOtherForStaffUser = randomUUID();

  const insertGrant = db.prepare(
    `INSERT INTO circle_integration_user_grants
      (id, integration_id, user_id, created_at, revoked_at, member_only, all_works)
     VALUES (?, ?, ?, ?, NULL, ?, 1)`,
  );
  insertGrant.run(grantStaffForStaffUser, staffIntegrationId, staffUserId, now, 0);
  insertGrant.run(grantStaffForNonMember, staffIntegrationId, nonMemberUserId, now, 0);
  insertGrant.run(grantStaffForInactive, staffIntegrationId, inactiveUserId, now, 0);
  insertGrant.run(grantOtherForStaffUser, otherIntegrationId, staffUserId, now, 1);

  const staffIntegrationStaffUserToken = randomBytes(32).toString('base64url');
  const staffIntegrationNonMemberToken = randomBytes(32).toString('base64url');
  const staffIntegrationInactiveUserToken = randomBytes(32).toString('base64url');
  const otherIntegrationStaffUserToken = randomBytes(32).toString('base64url');
  const serviceAccountToken = randomBytes(32).toString('base64url');

  const insertToken = db.prepare(
    `INSERT INTO circle_integration_tokens
      (token_hash, integration_id, grant_id, user_id, created_at, expires_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL)`,
  );
  insertToken.run(sha256Base64Url(staffIntegrationStaffUserToken), staffIntegrationId, grantStaffForStaffUser, staffUserId, now, now + 3_600_000);
  insertToken.run(sha256Base64Url(staffIntegrationNonMemberToken), staffIntegrationId, grantStaffForNonMember, nonMemberUserId, now, now + 3_600_000);
  insertToken.run(sha256Base64Url(staffIntegrationInactiveUserToken), staffIntegrationId, grantStaffForInactive, inactiveUserId, now, now + 3_600_000);
  insertToken.run(sha256Base64Url(otherIntegrationStaffUserToken), otherIntegrationId, grantOtherForStaffUser, staffUserId, now, now + 3_600_000);
  insertToken.run(sha256Base64Url(serviceAccountToken), serviceIntegrationId, null, null, now, now + 3_600_000);

  db.close();

  return {
    staffCircleId,
    otherCircleId,
    staffUserId,
    staffSessionId,
    staffSessionToken,
    nonMemberUserId,
    nonMemberSessionId,
    nonMemberSessionToken,
    inactiveUserId,
    inactiveSessionId,
    inactiveSessionToken,
    staffIntegrationStaffUserToken,
    staffIntegrationNonMemberToken,
    staffIntegrationInactiveUserToken,
    otherIntegrationStaffUserToken,
    serviceAccountToken,
  };
}

function headerValue(
  headers: { get(name: string): string | null } | Record<string, string>,
  name: string,
): string | null {
  if ('get' in headers && typeof headers.get === 'function') {
    return headers.get(name);
  }
  return (headers as Record<string, string>)[name] ?? null;
}

function assertNoStoreHeaders(headers: { get(name: string): string | null } | Record<string, string>) {
  expect(headerValue(headers, 'cache-control')).toBe('private, no-store');
  expect(headerValue(headers, 'cloudflare-cdn-cache-control')).toBe('no-store');
}

test('internal-nav parser fails closed on invalid inputs and filters unsafe URLs', () => {
  const validCircleId = randomUUID();
  const validJson = JSON.stringify([
    {
      id: 'tools',
      label: 'Tools',
      items: [
        {
          id: 'workspace',
          label: 'Workspace',
          href: 'https://example.com/workspace',
          icon: 'workspace',
          children: [
            { id: 'ws-home', label: 'Home', href: '/app/circles', active: true },
            { id: 'ws-bad', label: 'Bad Child', href: 'javascript:alert(1)' },
          ],
        },
        { id: 'bad-http', label: 'Insecure', href: 'http://example.com/insecure', icon: 'tool' },
        { id: 'bad-proto', label: 'Proto', href: 'data:text/html,hi' },
        { id: 'bad-slash', label: 'Slash', href: '//evil.example/path' },
      ],
    },
    {
      id: 'empty-after-filter',
      label: 'Hidden Empty',
      items: [
        { id: 'only-bad', label: 'Bad', href: 'http://localhost:8787/x' },
      ],
    },
  ]);

  expect(parseInternalNavConfig({})).toBeNull();
  expect(parseInternalNavConfig({ INTERNAL_STAFF_CIRCLE_ID: 'not-a-uuid', INTERNAL_NAV_ITEMS_JSON: validJson })).toBeNull();
  expect(parseInternalNavConfig({ INTERNAL_STAFF_CIRCLE_ID: validCircleId, INTERNAL_NAV_ITEMS_JSON: '   ' })).toBeNull();
  expect(parseInternalNavConfig({ INTERNAL_STAFF_CIRCLE_ID: validCircleId, INTERNAL_NAV_ITEMS_JSON: '{broken' })).toBeNull();
  expect(parseInternalNavConfig({ INTERNAL_STAFF_CIRCLE_ID: validCircleId, INTERNAL_NAV_ITEMS_JSON: '{"id":"not-array"}' })).toBeNull();
  expect(parseInternalNavConfig({
    INTERNAL_STAFF_CIRCLE_ID: validCircleId,
    INTERNAL_NAV_ITEMS_JSON: JSON.stringify([{ id: 's', label: 'S', items: [], extra: true }]),
  })).toBeNull();
  expect(parseInternalNavConfig({
    INTERNAL_STAFF_CIRCLE_ID: validCircleId,
    INTERNAL_NAV_ITEMS_JSON: JSON.stringify([{ id: 's', label: 'S', items: [{ id: 'i', label: 'I', href: 'https://example.com', icon: 'invalid' }] }]),
  })).toBeNull();
  expect(parseInternalNavConfig({
    INTERNAL_STAFF_CIRCLE_ID: validCircleId,
    INTERNAL_NAV_ITEMS_JSON: ' '.repeat(65 * 1024),
  })).toBeNull();
  expect(parseInternalNavConfig({
    INTERNAL_STAFF_CIRCLE_ID: validCircleId,
    INTERNAL_NAV_ITEMS_JSON: JSON.stringify([{ id: 's', label: 'S', items: [{ id: 'bad', label: 'Bad', href: 'http://example.com' }] }]),
  })).toBeNull();

  const parsed = parseInternalNavConfig({
    INTERNAL_STAFF_CIRCLE_ID: `  ${validCircleId.toUpperCase()}  `,
    INTERNAL_NAV_ITEMS_JSON: validJson,
  });
  expect(parsed).toEqual({
    staffCircleId: validCircleId.toLowerCase(),
    sections: [
      {
        id: 'tools',
        label: 'Tools',
        items: [
          {
            id: 'workspace',
            label: 'Workspace',
            href: 'https://example.com/workspace',
            icon: 'workspace',
            children: [{ id: 'ws-home', label: 'Home', href: '/app/circles', active: true }],
          },
        ],
      },
    ],
  });

  expect(resolveExtraNavSectionsForCircleIds(
    { INTERNAL_STAFF_CIRCLE_ID: validCircleId.toUpperCase(), INTERNAL_NAV_ITEMS_JSON: validJson },
    [validCircleId.toLowerCase()],
  )).toEqual(parsed?.sections);
  expect(resolveExtraNavSectionsForCircleIds(
    { INTERNAL_STAFF_CIRCLE_ID: validCircleId, INTERNAL_NAV_ITEMS_JSON: validJson },
    [randomUUID()],
  )).toBeUndefined();

  expect(safeInternalNavHref('https://example.com/a?x=1#top')).toBe('https://example.com/a?x=1#top');
  expect(safeInternalNavHref('/app/circles')).toBe('/app/circles');
  expect(safeInternalNavHref('https://user:pass@example.com/x')).toBeNull();
  expect(safeInternalNavHref('http://example.com/x')).toBeNull();
  expect(safeInternalNavHref('javascript:alert(1)')).toBeNull();
  expect(safeInternalNavHref('/\\evil.example')).toBeNull();
  expect(safeInternalNavHref('https://example.com/\n')).toBeNull();
});

test('dynamic internal navigation is returned only to active staff circle members across all 3 routes with no-store headers', async () => {
  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const stateDir = path.join(outputDir, 'internal-nav-configured-state');

  const rawNavConfig = [
    {
      id: 'tools',
      label: 'Tools',
      items: [
        {
          id: 'workspace',
          label: 'Workspace',
          href: 'https://example.com/workspace',
          icon: 'workspace',
          children: [
            { id: 'ws-all', label: 'All Items', href: 'https://example.com/items', active: true },
            { id: 'ws-bad-child', label: 'Bad Child', href: 'javascript:alert(1)' },
          ],
        },
        {
          id: 'tracker',
          label: 'Tracker',
          href: '/app/circles',
          icon: 'issue',
        },
        { id: 'bad-http', label: 'Blocked Http', href: 'http://example.com/insecure', icon: 'tool' },
        { id: 'bad-js', label: 'Blocked Js', href: 'javascript:void(0)', icon: 'chart' },
        { id: 'bad-proto-rel', label: 'Blocked ProtoRel', href: '//evil.example/hijack' },
      ],
    },
    {
      id: 'all-unsafe-section',
      label: 'Blocked Section',
      items: [
        { id: 'only-bad', label: 'Blocked Only', href: 'http://example.com/only-bad' },
      ],
    },
  ];

  const expectedSections: ExtraNavSection[] = [
    {
      id: 'tools',
      label: 'Tools',
      items: [
        {
          id: 'workspace',
          label: 'Workspace',
          href: 'https://example.com/workspace',
          icon: 'workspace',
          children: [
            { id: 'ws-all', label: 'All Items', href: 'https://example.com/items', active: true },
          ],
        },
        {
          id: 'tracker',
          label: 'Tracker',
          href: '/app/circles',
          icon: 'issue',
        },
      ],
    },
  ];

  const expectedWorkspaceSwitch = {
    label: 'Workspace へ切替',
    href: 'https://example.com/workspace',
    icon: 'workspace',
  };

  expect(
    resolveWorkspaceSwitchForCircleIds(
      { INTERNAL_STAFF_CIRCLE_ID: randomUUID(), INTERNAL_NAV_ITEMS_JSON: JSON.stringify(rawNavConfig) },
      [],
    ),
  ).toBeUndefined();

  const bootstrapMf = await createInternalNavMiniflare(stateDir, {}, true);
  const seeded = await seedInternalNavDb(bootstrapMf, stateDir);
  await bootstrapMf.dispose();

  const mf = await createInternalNavMiniflare(stateDir, {
    INTERNAL_STAFF_CIRCLE_ID: seeded.staffCircleId,
    INTERNAL_NAV_ITEMS_JSON: JSON.stringify(rawNavConfig),
  });

  try {
    const origin = 'https://account.releasekit.example.com';

    // (a) GET /api/v1/account/bootstrap — returns ONLY workspaceSwitch (omits extraNavSections) for staff, omits both for non-staff
    const staffBootstrap = await mf.dispatchFetch(`${origin}/api/v1/account/bootstrap`, {
      headers: { Cookie: `__Host-account_session=${seeded.staffSessionToken}` },
    });
    expect(staffBootstrap.status).toBe(200);
    assertNoStoreHeaders(staffBootstrap.headers);
    const staffBootstrapPayload = await staffBootstrap.json() as { data: Record<string, unknown> };
    expect(staffBootstrapPayload.data.workspaceSwitch).toEqual(expectedWorkspaceSwitch);
    expect('extraNavSections' in staffBootstrapPayload.data).toBe(false);

    const nonMemberBootstrap = await mf.dispatchFetch(`${origin}/api/v1/account/bootstrap`, {
      headers: { Cookie: `__Host-account_session=${seeded.nonMemberSessionToken}` },
    });
    expect(nonMemberBootstrap.status).toBe(200);
    assertNoStoreHeaders(nonMemberBootstrap.headers);
    const nonMemberBootstrapRaw = await nonMemberBootstrap.text();
    const nonMemberBootstrapPayload = JSON.parse(nonMemberBootstrapRaw) as { data: Record<string, unknown> };
    expect('workspaceSwitch' in nonMemberBootstrapPayload.data).toBe(false);
    expect('extraNavSections' in nonMemberBootstrapPayload.data).toBe(false);
    expect(nonMemberBootstrapRaw).not.toContain('https://example.com/workspace');
    expect(nonMemberBootstrapRaw).not.toContain('Blocked');

    const inactiveBootstrap = await mf.dispatchFetch(`${origin}/api/v1/account/bootstrap`, {
      headers: { Cookie: `__Host-account_session=${seeded.inactiveSessionToken}` },
    });
    expect(inactiveBootstrap.status).toBe(401);
    assertNoStoreHeaders(inactiveBootstrap.headers);

    // (b) 4 Internal RPC /authorization entrypoints — return ONLY workspaceSwitch for staff, omit both for non-staff
    for (const service of ['li1', 'banner', 'logset', 'clip'] as const) {
      const staffAuthRes = await mf.dispatchFetch(`https://bridge.internal/${service}/authorization`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: seeded.staffUserId, accountSessionId: seeded.staffSessionId }),
      });
      expect(staffAuthRes.status).toBe(200);
      assertNoStoreHeaders(staffAuthRes.headers);
      const staffAuthPayload = await staffAuthRes.json() as { data: Record<string, unknown> };
      expect(staffAuthPayload.data.workspaceSwitch).toEqual(expectedWorkspaceSwitch);
      expect('extraNavSections' in staffAuthPayload.data).toBe(false);

      const nonMemberAuthRes = await mf.dispatchFetch(`https://bridge.internal/${service}/authorization`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: seeded.nonMemberUserId, accountSessionId: seeded.nonMemberSessionId }),
      });
      expect(nonMemberAuthRes.status).toBe(200);
      assertNoStoreHeaders(nonMemberAuthRes.headers);
      const nonMemberAuthRaw = await nonMemberAuthRes.text();
      const nonMemberAuthPayload = JSON.parse(nonMemberAuthRaw) as { data: Record<string, unknown> };
      expect('workspaceSwitch' in nonMemberAuthPayload.data).toBe(false);
      expect('extraNavSections' in nonMemberAuthPayload.data).toBe(false);
      expect(nonMemberAuthRaw).not.toContain('https://example.com/workspace');
      expect(nonMemberAuthRaw).not.toContain('Blocked');

      const inactiveAuthRes = await mf.dispatchFetch(`https://bridge.internal/${service}/authorization`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: seeded.inactiveUserId, accountSessionId: seeded.inactiveSessionId }),
      });
      expect(inactiveAuthRes.status).toBe(401);
      assertNoStoreHeaders(inactiveAuthRes.headers);
    }

    // (c) GET /integration/v1/navigation
    const staffIntegrationNav = await mf.dispatchFetch(`${origin}/integration/v1/navigation`, {
      headers: { Authorization: `Bearer ${seeded.staffIntegrationStaffUserToken}` },
    });
    expect(staffIntegrationNav.status).toBe(200);
    assertNoStoreHeaders(staffIntegrationNav.headers);
    const staffIntegrationNavPayload = await staffIntegrationNav.json() as { data: Record<string, unknown> };
    expect(staffIntegrationNavPayload.data).toEqual({
      theme: 'dark',
      extraNavSections: expectedSections,
    });

    const nonMemberIntegrationNav = await mf.dispatchFetch(`${origin}/integration/v1/navigation`, {
      headers: { Authorization: `Bearer ${seeded.staffIntegrationNonMemberToken}` },
    });
    expect(nonMemberIntegrationNav.status).toBe(200);
    assertNoStoreHeaders(nonMemberIntegrationNav.headers);
    const nonMemberNavRaw = await nonMemberIntegrationNav.text();
    const nonMemberNavPayload = JSON.parse(nonMemberNavRaw) as { data: Record<string, unknown> };
    expect(nonMemberNavPayload.data).toEqual({ theme: 'light' });
    expect('extraNavSections' in nonMemberNavPayload.data).toBe(false);
    expect(nonMemberNavRaw).not.toContain('https://example.com/workspace');

    const otherCircleIntegrationNav = await mf.dispatchFetch(`${origin}/integration/v1/navigation`, {
      headers: { Authorization: `Bearer ${seeded.otherIntegrationStaffUserToken}` },
    });
    expect(otherCircleIntegrationNav.status).toBe(200);
    assertNoStoreHeaders(otherCircleIntegrationNav.headers);
    const otherCircleNavPayload = await otherCircleIntegrationNav.json() as { data: Record<string, unknown> };
    expect(otherCircleNavPayload.data).toEqual({ theme: 'dark' });
    expect('extraNavSections' in otherCircleNavPayload.data).toBe(false);

    const serviceAccountNav = await mf.dispatchFetch(`${origin}/integration/v1/navigation`, {
      headers: { Authorization: `Bearer ${seeded.serviceAccountToken}` },
    });
    expect(serviceAccountNav.status).toBe(403);
    assertNoStoreHeaders(serviceAccountNav.headers);
    const serviceAccountErr = await serviceAccountNav.json() as { error: { code: string } };
    expect(serviceAccountErr.error.code).toBe('ACCOUNT_SCOPE_UNAVAILABLE');

    const inactiveTokenNav = await mf.dispatchFetch(`${origin}/integration/v1/navigation`, {
      headers: { Authorization: `Bearer ${seeded.staffIntegrationInactiveUserToken}` },
    });
    expect(inactiveTokenNav.status).toBe(401);
    assertNoStoreHeaders(inactiveTokenNav.headers);

    const missingBearerNav = await mf.dispatchFetch(`${origin}/integration/v1/navigation`);
    expect(missingBearerNav.status).toBe(401);
    assertNoStoreHeaders(missingBearerNav.headers);
    const missingBearerErr = await missingBearerNav.json() as { error: { code: string } };
    expect(missingBearerErr.error.code).toBe('ACCESS_TOKEN_REQUIRED');
  } finally {
    await mf.dispose();
  }
});

test('all 3 dynamic navigation routes fail closed when env vars are unset or malformed', async () => {
  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const stateDir = path.join(outputDir, 'internal-nav-failclosed-state');

  const initMf = await createInternalNavMiniflare(stateDir, {}, true);
  const seeded = await seedInternalNavDb(initMf, stateDir);
  await initMf.dispose();

  const scenarios: Array<Partial<Record<'INTERNAL_STAFF_CIRCLE_ID' | 'INTERNAL_NAV_ITEMS_JSON', string>>> = [
    {},
    { INTERNAL_STAFF_CIRCLE_ID: seeded.staffCircleId, INTERNAL_NAV_ITEMS_JSON: '{broken-json' },
  ];

  for (const envVars of scenarios) {
    const mf = await createInternalNavMiniflare(stateDir, envVars);
    try {
      const origin = 'https://account.releasekit.example.com';

      const bootstrapRes = await mf.dispatchFetch(`${origin}/api/v1/account/bootstrap`, {
        headers: { Cookie: `__Host-account_session=${seeded.staffSessionToken}` },
      });
      expect(bootstrapRes.status).toBe(200);
      assertNoStoreHeaders(bootstrapRes.headers);
      const bootstrapJson = await bootstrapRes.json() as { data: Record<string, unknown> };
      expect('workspaceSwitch' in bootstrapJson.data).toBe(false);
      expect('extraNavSections' in bootstrapJson.data).toBe(false);

      for (const service of ['li1', 'banner', 'logset', 'clip'] as const) {
        const authRes = await mf.dispatchFetch(`https://bridge.internal/${service}/authorization`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ userId: seeded.staffUserId, accountSessionId: seeded.staffSessionId }),
        });
        expect(authRes.status).toBe(200);
        assertNoStoreHeaders(authRes.headers);
        const authJson = await authRes.json() as { data: Record<string, unknown> };
        expect('workspaceSwitch' in authJson.data).toBe(false);
        expect('extraNavSections' in authJson.data).toBe(false);
      }

      const navRes = await mf.dispatchFetch(`${origin}/integration/v1/navigation`, {
        headers: { Authorization: `Bearer ${seeded.staffIntegrationStaffUserToken}` },
      });
      expect(navRes.status).toBe(200);
      assertNoStoreHeaders(navRes.headers);
      const navJson = await navRes.json() as { data: Record<string, unknown> };
      expect(navJson.data).toEqual({ theme: 'dark' });
      expect('extraNavSections' in navJson.data).toBe(false);
    } finally {
      await mf.dispose();
    }
  }
});

test('account AppShell omits footer switch and ExtraNavigation by default, and renders bottom Workspace switch on desktop and mobile drawer', async ({ page, account }) => {
  expect(account.circleId).toBeTruthy();
  const defaultBootstrapRes = await page.request.get('/api/v1/account/bootstrap');
  expect(defaultBootstrapRes.status()).toBe(200);
  assertNoStoreHeaders(defaultBootstrapRes.headers());
  const defaultBootstrapBody = await defaultBootstrapRes.json() as { data: Record<string, unknown> };
  expect('workspaceSwitch' in defaultBootstrapBody.data).toBe(false);
  expect('extraNavSections' in defaultBootstrapBody.data).toBe(false);
  await expect(page.locator('.sidebar .extra-nav')).toHaveCount(0);
  await expect(page.locator('.sidebar .sidefoot .sidefoot__switch')).toHaveCount(0);

  await page.route('**/api/v1/account/bootstrap*', async (route) => {
    const response = await route.fetch();
    const payload = await response.json() as { data: Record<string, unknown> };
    payload.data.workspaceSwitch = {
      label: 'Workspace へ切替',
      href: 'https://example.com/workspace',
      icon: 'workspace',
    };
    await route.fulfill({ response, json: payload });
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/app', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.sidebar .extra-nav')).toHaveCount(0);
  const switchLink = page.locator('.sidebar .sidefoot .sidefoot__switch');
  await expect(switchLink).toBeVisible();
  await expect(switchLink).toHaveText('Workspace へ切替');
  await expect(switchLink).toHaveAttribute('href', 'https://example.com/workspace');

  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.locator('.wtabs--mobile .wtabs__item')).toHaveCount(5);
  await page.getByRole('button', { name: 'メニューを開く', exact: true }).click();
  await expect(switchLink).toBeVisible();
  await expect(switchLink).toHaveAttribute('href', 'https://example.com/workspace');
});
