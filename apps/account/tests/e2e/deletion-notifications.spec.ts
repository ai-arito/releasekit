import { readBuiltVars, sha256Base64Url } from './support/account-worker';
import { workerModules } from './support/worker-modules';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { expect, test } from '@playwright/test';

test('0071 migration rebuilds service_deletion_notifications for clip, preserves existing rows, and backfills deleted targets', () => {
  const migrationsDir = path.resolve('migrations');
  const migrationFiles = readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  const targetMigration = '0071_service_deletion_notifications_clip.sql';
  expect(migrationFiles).toContain(targetMigration);

  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');

  try {
    for (const file of migrationFiles) {
      if (file >= targetMigration) break;
      db.exec(readFileSync(path.join(migrationsDir, file), 'utf8'));
    }

    const now = Date.now();
    const activeCircleId = randomUUID();
    const deletingCircleId = randomUUID();
    const activeWorkId = randomUUID();
    const deletedWorkActiveCircleId = randomUUID();
    const deletedWorkDeletingCircleId = randomUUID();

    db.prepare(
      "INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, 'Active Circle', 'active', ?, ?)",
    ).run(activeCircleId, now - 20_000, now - 20_000);
    db.prepare(
      "INSERT INTO circles(id, name, status, created_at, updated_at, deletion_requested_at) VALUES(?, 'Deleting Circle', 'deletion_requested', ?, ?, ?)",
    ).run(deletingCircleId, now - 20_000, now - 5_000, now - 5_000);

    db.prepare(
      "INSERT INTO works(id, circle_id, name, status, created_at, updated_at) VALUES(?, ?, 'Active Work', 'active', ?, ?)",
    ).run(activeWorkId, activeCircleId, now - 15_000, now - 15_000);
    db.prepare(
      "INSERT INTO works(id, circle_id, name, status, created_at, updated_at, deleted_at) VALUES(?, ?, 'Deleted Work Active Circle', 'deleted', ?, ?, ?)",
    ).run(deletedWorkActiveCircleId, activeCircleId, now - 15_000, now - 10_000, now - 10_000);
    db.prepare(
      "INSERT INTO works(id, circle_id, name, status, created_at, updated_at, deleted_at) VALUES(?, ?, 'Deleted Work Deleting Circle', 'deleted', ?, ?, ?)",
    ).run(deletedWorkDeletingCircleId, deletingCircleId, now - 15_000, now - 6_000, now - 6_000);

    const insertNotification = db.prepare(
      `INSERT INTO service_deletion_notifications
        (service, type, subject_id, circle_id, work_id, occurred_at, attempts, next_attempt_at, last_attempt_at, last_error, delivered_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insertNotification.run('li1', 'circle.deleted', deletingCircleId, deletingCircleId, null, now - 5_000, 1, now - 5_000, now - 4_000, null, now - 4_000);
    insertNotification.run('banner', 'circle.deleted', deletingCircleId, deletingCircleId, null, now - 5_000, 2, now + 60_000, now - 2_000, 'HTTP 503', null);
    insertNotification.run('logset', 'work.deleted', deletedWorkActiveCircleId, activeCircleId, deletedWorkActiveCircleId, now - 10_000, 0, now - 10_000, null, null, null);

    expect(() => {
      insertNotification.run('clip', 'circle.deleted', deletingCircleId, deletingCircleId, null, now - 5_000, 0, 0, null, null, null);
    }).toThrow();

    db.exec(readFileSync(path.join(migrationsDir, targetMigration), 'utf8'));

    const indexRow = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'service_deletion_notifications_pending_idx'",
    ).get() as { name: string } | undefined;
    expect(indexRow?.name).toBe('service_deletion_notifications_pending_idx');

    const rows = db.prepare(
      `SELECT service, type, subject_id, circle_id, work_id, occurred_at, attempts, next_attempt_at, last_attempt_at, last_error, delivered_at
       FROM service_deletion_notifications
       ORDER BY service, type, subject_id`,
    ).all() as Array<{
      service: string;
      type: string;
      subject_id: string;
      circle_id: string;
      work_id: string | null;
      occurred_at: number;
      attempts: number;
      next_attempt_at: number;
      last_attempt_at: number | null;
      last_error: string | null;
      delivered_at: number | null;
    }>;

    expect(rows).toEqual([
      {
        service: 'banner',
        type: 'circle.deleted',
        subject_id: deletingCircleId,
        circle_id: deletingCircleId,
        work_id: null,
        occurred_at: now - 5_000,
        attempts: 2,
        next_attempt_at: now + 60_000,
        last_attempt_at: now - 2_000,
        last_error: 'HTTP 503',
        delivered_at: null,
      },
      {
        service: 'clip',
        type: 'circle.deleted',
        subject_id: deletingCircleId,
        circle_id: deletingCircleId,
        work_id: null,
        occurred_at: now - 5_000,
        attempts: 0,
        next_attempt_at: 0,
        last_attempt_at: null,
        last_error: null,
        delivered_at: null,
      },
      {
        service: 'clip',
        type: 'work.deleted',
        subject_id: deletedWorkActiveCircleId,
        circle_id: activeCircleId,
        work_id: deletedWorkActiveCircleId,
        occurred_at: now - 10_000,
        attempts: 0,
        next_attempt_at: 0,
        last_attempt_at: null,
        last_error: null,
        delivered_at: null,
      },
      {
        service: 'li1',
        type: 'circle.deleted',
        subject_id: deletingCircleId,
        circle_id: deletingCircleId,
        work_id: null,
        occurred_at: now - 5_000,
        attempts: 1,
        next_attempt_at: now - 5_000,
        last_attempt_at: now - 4_000,
        last_error: null,
        delivered_at: now - 4_000,
      },
      {
        service: 'logset',
        type: 'work.deleted',
        subject_id: deletedWorkActiveCircleId,
        circle_id: activeCircleId,
        work_id: deletedWorkActiveCircleId,
        occurred_at: now - 10_000,
        attempts: 0,
        next_attempt_at: now - 10_000,
        last_attempt_at: null,
        last_error: null,
        delivered_at: null,
      },
    ]);

    expect(() => {
      insertNotification.run('invalid', 'circle.deleted', activeCircleId, activeCircleId, null, now, 0, 0, null, null, null);
    }).toThrow();
  } finally {
    db.close();
  }
});

test('work deletion is immediate but circle deletion waits for purge after restore and re-request', async () => {
  const outputDir = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results');
  const stateDir = path.join(outputDir, 'clip-deletion-notifications-state');
  rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(stateDir, { recursive: true });

  const builtVars = readBuiltVars();

  const buildMiniflare = () => new Miniflare(convertV4MiniflareOptions({
    resourcePersistencePath: stateDir,
    logRequests: false,
    workers: [
      {
        name: 'releasekit-account',
        ...workerModules(),
        compatibilityDate: '2026-12-01',
        compatibilityFlags: ['nodejs_compat', 'global_fetch_strictly_public'],
        bindings: {
          ...builtVars,
          APP_ORIGIN: 'https://releasekit.app',
          INTENT_NAVIGATION_ENABLED: 'false',
        },
        kvNamespaces: { OAUTH_KV: 'oauth-kv' },
        d1Databases: {
          DB: 'deletion-notify-db',
          LOGSET_DB: 'deletion-notify-logset-db',
          BANNER_DB: 'deletion-notify-banner-db',
          LI1_DB: 'deletion-notify-li1-db',
          CLIP_DB: 'deletion-notify-clip-db',
        },
        r2Buckets: ['MEDIA', 'BANNER_MEDIA', 'CLIP_EVENTS', 'CLIP_SYMBOLS'],
        versionMetadata: 'CF_VERSION_METADATA',
        serviceBindings: {
          LI1: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          LI1_PUBLIC: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          BANNER: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          BANNER_PUBLIC: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          LOGSET: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          LOGSET_PUBLIC: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          CLIP: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
          CLIP_INGEST: { name: 'account-e2e-sister-services', entrypoint: 'AccountHubInternalApi' },
        },
        ratelimits: {
          AUTH_IP_LIMITER: { namespace_id: '1', simple: { limit: 20, period: 60 } },
          OAUTH_REGISTER_IP_LIMITER: { namespace_id: '2', simple: { limit: 5, period: 60 } },
          OAUTH_REGISTER_GLOBAL_LIMITER: { namespace_id: '3', simple: { limit: 60, period: 60 } },
          SSO_TOKEN_IP_LIMITER: { namespace_id: '4', simple: { limit: 120, period: 60 } },
          INTEGRATION_TOKEN_IP_LIMITER: { namespace_id: '5', simple: { limit: 10, period: 60 } },
          INTENT_NAV_USER_LIMITER: { namespace_id: '6', simple: { limit: 10, period: 60 } },
          LOGSET_OPERATION_LIMITER: { namespace_id: '7', simple: { limit: 100, period: 60 } },
          BANNER_OPERATION_LIMITER: { namespace_id: '8', simple: { limit: 100, period: 60 } },
          LI1_OPERATION_LIMITER: { namespace_id: '9', simple: { limit: 100, period: 60 } },
          LI1_READ_LIMITER: { namespace_id: '10', simple: { limit: 120, period: 60 } },
          LI1_AI_SEARCH_LIMITER: { namespace_id: '11', simple: { limit: 10, period: 60 } },
          CLIP_SYMBOL_UPLOAD_LIMITER: { namespace_id: '12', simple: { limit: 30, period: 60 } },
        },
      },
      {
        name: 'account-e2e-sister-services',
        scriptPath: path.resolve('tests/e2e/sister-services/worker.js'),
        modules: true,
        compatibilityDate: '2026-12-01',
        routes: ['sister-log.internal/*'],
      },
    ],
  }));

  let accountSqlitePath: string | null = null;
  let logsetSqlitePath: string | null = null;
  let bannerSqlitePath: string | null = null;
  let li1SqlitePath: string | null = null;
  let clipSqlitePath: string | null = null;

  const initMf = buildMiniflare();
  try {
    const initD1 = await initMf.getD1Database('DB');
    const initLogsetD1 = await initMf.getD1Database('LOGSET_DB');
    const initBannerD1 = await initMf.getD1Database('BANNER_DB');
    const initLi1D1 = await initMf.getD1Database('LI1_DB');
    const initClipD1 = await initMf.getD1Database('CLIP_DB');
    await initD1.prepare('CREATE TABLE _e2e_marker_account (x INT)').run();
    await initLogsetD1.prepare('CREATE TABLE _e2e_marker_logset (x INT)').run();
    await initBannerD1.prepare('CREATE TABLE _e2e_marker_banner (x INT)').run();
    await initLi1D1.prepare('CREATE TABLE _e2e_marker_li1 (x INT)').run();
    await initClipD1.prepare('CREATE TABLE _e2e_marker_clip (x INT)').run();
  } finally {
    await initMf.dispose();
  }

  const d1Dir = path.join(stateDir, 'd1/miniflare-D1DatabaseObject');
  const dbFiles = readdirSync(d1Dir).filter((file) => file.endsWith('.sqlite') && file !== 'metadata.sqlite');
  expect(dbFiles).toHaveLength(5);
  for (const file of dbFiles) {
    const fullPath = path.join(d1Dir, file);
    const probe = new DatabaseSync(fullPath);
    const tables = (probe.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name);
    if (tables.includes('_e2e_marker_account')) {
      probe.exec('DROP TABLE _e2e_marker_account');
      accountSqlitePath = fullPath;
    }
    if (tables.includes('_e2e_marker_logset')) {
      probe.exec('DROP TABLE _e2e_marker_logset');
      logsetSqlitePath = fullPath;
    }
    if (tables.includes('_e2e_marker_banner')) {
      probe.exec('DROP TABLE _e2e_marker_banner');
      bannerSqlitePath = fullPath;
    }
    if (tables.includes('_e2e_marker_li1')) {
      probe.exec('DROP TABLE _e2e_marker_li1');
      li1SqlitePath = fullPath;
    }
    if (tables.includes('_e2e_marker_clip')) {
      probe.exec('DROP TABLE _e2e_marker_clip');
      clipSqlitePath = fullPath;
    }
    probe.close();
  }
  expect(accountSqlitePath).toBeTruthy();
  expect(logsetSqlitePath).toBeTruthy();
  expect(bannerSqlitePath).toBeTruthy();
  expect(li1SqlitePath).toBeTruthy();
  expect(clipSqlitePath).toBeTruthy();

  const now = Date.now();
  const userId = randomUUID();
  const sessionId = randomUUID();
  const circleId = randomUUID();
  const workId = randomUUID();
  const otherWorkId = randomUUID();
  const rawSessionToken = randomBytes(32).toString('base64url');
  const circleName = 'Deletion Test Circle';
  const workName = 'Deletion Test Work';

  const sqlite = new DatabaseSync(accountSqlitePath!);
  sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  sqlite.exec(readFileSync(path.join(outputDir, 'schema.sql'), 'utf8'));
  sqlite.prepare(
    "INSERT INTO users(id, email, email_verified_at, display_name, theme, status, webauthn_user_id, created_at, updated_at) VALUES(?, ?, ?, 'Deletion Tester', 'dark', 'active', ?, ?, ?)",
  ).run(userId, `${userId}@example.com`, now, userId, now, now);
  sqlite.prepare(
    "INSERT INTO sessions(id, user_id, token_hash, device_name, user_agent, country, created_at, last_used_at, expires_at, absolute_expires_at, revoked_at, authentication_method) VALUES(?, ?, ?, 'E2E', 'Playwright', NULL, ?, ?, ?, ?, NULL, 'passkey')",
  ).run(sessionId, userId, sha256Base64Url(rawSessionToken), now, now, now + 86_400_000, now + 86_400_000);
  sqlite.prepare(
    "INSERT INTO circles(id, name, status, created_at, updated_at) VALUES(?, ?, 'active', ?, ?)",
  ).run(circleId, circleName, now, now);
  sqlite.prepare(
    "INSERT INTO circle_entitlements(circle_id, external_integrations_enabled, updated_at) VALUES(?, 1, ?)",
  ).run(circleId, now);
  sqlite.prepare(
    "INSERT INTO circle_members(circle_id, user_id, role, joined_at) VALUES(?, ?, 'owner', ?)",
  ).run(circleId, userId, now);
  sqlite.prepare(
    "INSERT INTO works(id, circle_id, name, status, created_at, updated_at) VALUES(?, ?, ?, 'active', ?, ?)",
  ).run(workId, circleId, workName, now, now);
  sqlite.close();

  const logsetSqlite = new DatabaseSync(logsetSqlitePath!);
  logsetSqlite.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const logsetMigrationsDir = path.resolve('../logset/migrations');
  for (const file of readdirSync(logsetMigrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
    logsetSqlite.exec(readFileSync(path.join(logsetMigrationsDir, file), 'utf8'));
  }
  const seedLogsetOutput = (targetWorkId: string, targetWorkName: string, publicId: string) => {
    const hash = createHash('sha256')
      .update(JSON.stringify({ circleId, workId: targetWorkId, primaryLocale: 'ja', locales: ['ja'] }))
      .digest('hex');
    logsetSqlite.prepare(
      `INSERT INTO work_language_receipts
        (work_id, circle_id, revision, operation_id, primary_locale, locales_json, payload_hash, write_active, applied_at)
       VALUES (?, ?, 0, NULL, 'ja', '["ja"]', ?, 1, ?)`,
    ).run(targetWorkId, circleId, hash, now);
    logsetSqlite.prepare(
      `INSERT INTO changelog_outputs
        (id, public_id, circle_id, circle_name, work_id, work_name, name, primary_locale, enabled_locales_json, update_types_json, hidden_public_update_types_json, optional_fields_json, created_by_user_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ja', '["ja"]', '["機能追加"]', '[]', '[]', ?, ?, ?)`,
    ).run(randomUUID(), publicId, circleId, circleName, targetWorkId, targetWorkName, targetWorkName, userId, now, now);
    logsetSqlite.prepare('UPDATE work_language_receipts SET write_active = 0 WHERE work_id = ?').run(targetWorkId);
  };
  seedLogsetOutput(workId, workName, 'pub_work_del0001');
  seedLogsetOutput(otherWorkId, 'Other Work', 'pub_circ_del0002');
  logsetSqlite.close();

  const bannerSqlite = new DatabaseSync(bannerSqlitePath!);
  bannerSqlite.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const bannerMigrationsDir = path.resolve('../banner/migrations');
  for (const file of readdirSync(bannerMigrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
    bannerSqlite.exec(readFileSync(path.join(bannerMigrationsDir, file), 'utf8'));
  }
  bannerSqlite.prepare(
    `INSERT INTO banners (id, scope, circle_id, work_id, name, paused, priority, starts_at, ends_at, created_by_user_id, created_at, updated_at, excluded_work_ids_json)
     VALUES (?, 'work', ?, ?, 'Work Banner', 0, 10, NULL, NULL, ?, ?, ?, '[]')`,
  ).run(randomUUID(), circleId, workId, userId, now, now);
  bannerSqlite.prepare(
    `INSERT INTO banners (id, scope, circle_id, work_id, name, paused, priority, starts_at, ends_at, created_by_user_id, created_at, updated_at, excluded_work_ids_json)
     VALUES (?, 'circle', ?, NULL, 'Circle Banner', 0, 20, NULL, NULL, ?, ?, ?, '[]')`,
  ).run(randomUUID(), circleId, userId, now, now);
  bannerSqlite.prepare(
    `INSERT INTO notes (circle_id, scope, target_id, body, created_by_user_id, created_at, updated_at)
     VALUES (?, 'circle', ?, 'Circle Note', ?, ?, ?)`,
  ).run(circleId, circleId, userId, now, now);
  bannerSqlite.close();

  const li1Sqlite = new DatabaseSync(li1SqlitePath!);
  li1Sqlite.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const li1MigrationsDir = path.resolve('../li1/migrations');
  for (const file of readdirSync(li1MigrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
    li1Sqlite.exec(readFileSync(path.join(li1MigrationsDir, file), 'utf8'));
  }
  li1Sqlite.prepare(
    `INSERT INTO links (id, code, source, circle_id, destination_url, forward_query, memo, work_id, created_by_user_id, created_at, updated_at)
     VALUES (?, 'AbCdEf1', 'manual', ?, 'https://example.com/work', 0, 'Work Link', ?, ?, ?, ?)`,
  ).run(randomUUID(), circleId, workId, userId, now, now);
  li1Sqlite.close();

  const clipSqlite = new DatabaseSync(clipSqlitePath!);
  clipSqlite.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  const clipMigrationsDir = path.resolve('../clip/database/migrations');
  for (const file of readdirSync(clipMigrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
    clipSqlite.exec(readFileSync(path.join(clipMigrationsDir, file), 'utf8'));
  }
  clipSqlite.prepare(
    `INSERT INTO project_settings (project_id, circle_id, enabled, ingest_token_enc, ingest_token_digest, ingest_token_hint, token_rotated_at, created_at, updated_at)
     VALUES (?, ?, 1, 'enc', 'dig', 'hint', ?, ?, ?)`,
  ).run(workId, circleId, now, now, now);
  clipSqlite.prepare(
    `INSERT INTO project_settings (project_id, circle_id, enabled, ingest_token_enc, ingest_token_digest, ingest_token_hint, token_rotated_at, created_at, updated_at)
     VALUES (?, ?, 1, 'enc2', 'dig2', 'hint2', ?, ?, ?)`,
  ).run(otherWorkId, circleId, now, now, now);
  clipSqlite.close();

  const mf = buildMiniflare();

  try {
    const d1 = await mf.getD1Database('DB');
    const logsetD1 = await mf.getD1Database('LOGSET_DB');
    const bannerD1 = await mf.getD1Database('BANNER_DB');
    const li1D1 = await mf.getD1Database('LI1_DB');
    const clipD1 = await mf.getD1Database('CLIP_DB');

    const origin = 'https://releasekit.app';
    const headers = {
      Origin: origin,
      Cookie: `__Host-account_session=${rawSessionToken}`,
      'Content-Type': 'application/json',
    };

    const workDeleteRes = await mf.dispatchFetch(`${origin}/api/v1/circles/${circleId}/works/${workId}`, {
      method: 'DELETE',
      headers,
      body: JSON.stringify({ confirmName: workName }),
    });
    expect(workDeleteRes.status, await workDeleteRes.clone().text()).toBe(200);
    expect(await workDeleteRes.json()).toEqual({ data: { deleted: true } });

    const requestDeletion = async () => {
      const res = await mf.dispatchFetch(`${origin}/api/v1/circles/${circleId}`, {
        method: 'DELETE', headers, body: JSON.stringify({ confirmName: circleName }),
      });
      expect(res.status, await res.clone().text()).toBe(200);
      expect(await res.json()).toMatchObject({ data: { deletionRequested: true } });
    };
    const worker = await mf.getWorker('releasekit-account');
    const purge = () => worker.scheduled({ cron: '*/30 * * * *' });
    const downstream = () => Promise.all([
      logsetD1.prepare('SELECT COUNT(*) FROM changelog_outputs WHERE circle_id = ?'),
      bannerD1.prepare('SELECT COUNT(*) FROM banners WHERE circle_id = ?'),
      li1D1.prepare('SELECT COUNT(*) FROM links WHERE circle_id = ?'),
      clipD1.prepare('SELECT COUNT(*) FROM project_settings WHERE circle_id = ?'),
    ].map(stmt => stmt.bind(circleId).first<number>('COUNT(*)')));

    await requestDeletion();
    await expect.poll(downstream).toEqual([1, 1, 1, 1]);
    const day = 86400000;
    const ageRequest = (days: number) => d1.prepare(
      'UPDATE circles SET deletion_requested_at = ? WHERE id = ?',
    ).bind(Date.now() - days * day, circleId).run();
    await ageRequest(29);
    await purge();
    expect(await downstream()).toEqual([1, 1, 1, 1]);
    expect((await d1.prepare("SELECT service FROM service_deletion_notifications WHERE type = 'circle.deleted'").all()).results).toEqual([]);
    const restored = await mf.dispatchFetch(`${origin}/api/v1/circles/${circleId}/restore`, { method: 'POST', headers });
    expect(restored.status, await restored.clone().text()).toBe(200);
    expect(await downstream()).toEqual([1, 1, 1, 1]);

    await d1.prepare(
      `INSERT INTO service_deletion_notifications
       (service, type, subject_id, circle_id, occurred_at, attempts, next_attempt_at, delivered_at)
       VALUES ('banner', 'circle.deleted', ?, ?, ?, 3, ?, ?)`,
    ).bind(circleId, circleId, now, now, now).run();
    await requestDeletion();
    await ageRequest(30);
    await purge();
    expect(await d1.prepare('SELECT id FROM circles WHERE id = ?').bind(circleId).first()).toBeNull();

    let outboxRows: Array<{
      service: string;
      type: string;
      subject_id: string;
      circle_id: string;
      work_id: string | null;
      attempts: number;
      last_error: string | null;
      delivered_at: number | null;
    }> = [];

    await expect.poll(async () => {
      const result = await d1.prepare(
        `SELECT service, type, subject_id, circle_id, work_id, attempts, last_error, delivered_at
         FROM service_deletion_notifications
         WHERE circle_id = ?
         ORDER BY type, service`,
      ).bind(circleId).all<(typeof outboxRows)[number]>();
      outboxRows = result.results;
      return outboxRows.length === 8 && outboxRows.every((row) => row.delivered_at !== null);
    }).toBe(true);

    for (const row of outboxRows) {
      expect(row.attempts).toBe(1);
      expect(row.last_error).toBeNull();
      expect(row.delivered_at).toEqual(expect.any(Number));
    }

    expect(outboxRows.map((row) => `${row.type}:${row.service}`)).toEqual([
      'circle.deleted:banner',
      'circle.deleted:clip',
      'circle.deleted:li1',
      'circle.deleted:logset',
      'work.deleted:banner',
      'work.deleted:clip',
      'work.deleted:li1',
      'work.deleted:logset',
    ]);

    let recordedCalls: Array<{
      host: string;
      path: string;
      body: { type: string; circleId: string; workId: string | null; occurredAt: number };
    }> = [];

    // logset, banner, li1 & clip deletions all execute in-process against their respective D1 DBs
    // (0 external HTTP RPC calls to sister services).
    const remainingLogsetOutputs = await logsetD1.prepare(
      'SELECT COUNT(*) AS count FROM changelog_outputs WHERE circle_id = ?',
    ).bind(circleId).first<{ count: number }>();
    expect(remainingLogsetOutputs?.count).toBe(0);

    const remainingBanners = await bannerD1.prepare(
      'SELECT COUNT(*) AS count FROM banners WHERE circle_id = ?',
    ).bind(circleId).first<{ count: number }>();
    expect(remainingBanners?.count).toBe(0);

    const remainingBannerNotes = await bannerD1.prepare(
      'SELECT COUNT(*) AS count FROM notes WHERE circle_id = ?',
    ).bind(circleId).first<{ count: number }>();
    expect(remainingBannerNotes?.count).toBe(0);

    const remainingLi1Links = await li1D1.prepare(
      'SELECT COUNT(*) AS count FROM links WHERE circle_id = ?',
    ).bind(circleId).first<{ count: number }>();
    expect(remainingLi1Links?.count).toBe(0);

    const remainingClipSettings = await clipD1.prepare(
      'SELECT COUNT(*) AS count FROM project_settings WHERE circle_id = ?',
    ).bind(circleId).first<{ count: number }>();
    expect(remainingClipSettings?.count).toBe(0);

    const logRes = await mf.dispatchFetch('https://sister-log.internal/');
    expect(logRes.ok).toBe(true);
    recordedCalls = (await logRes.json()) as typeof recordedCalls;
    expect(recordedCalls.filter(entry => entry.path === '/flushPublicCachePurges').length).toBeGreaterThanOrEqual(2);
    const deletionCalls = recordedCalls.filter((entry) => entry.path === '/account/deletions');
    expect(deletionCalls).toEqual([]);
  } finally {
    await mf.dispose();
  }
});
