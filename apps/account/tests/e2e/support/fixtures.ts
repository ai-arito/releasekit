import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { test as base, expect } from '@playwright/test';
import { attachVirtualAuthenticator } from './passkey';

type Account = { circleId: string; workId: string };
export function openTestDatabase(table: 'users' | 'links' | 'banners' | 'circle_members' | 'changelog_outputs' | 'error_issues' | 'permission_groups'): DatabaseSync {
  const directory = path.resolve(process.env.E2E_OUTPUT_DIR ?? 'e2e-results', 'state/v3/d1/miniflare-D1DatabaseObject');
  const files = readdirSync(directory).filter(file => file.endsWith('.sqlite') && file !== 'metadata.sqlite');
  const matches = files.filter(file => {
    const probe = new DatabaseSync(path.join(directory, file), { readOnly: true });
    try {
      probe.exec('PRAGMA busy_timeout=5000;');
      return Boolean(probe.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table));
    } finally {
      probe.close();
    }
  });
  if (matches.length !== 1) throw new Error(`${table} D1 ファイル数が不正: ${matches.length} (全 ${files.length} 件)`);
  const db = new DatabaseSync(path.join(directory, matches[0]!));
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
  return db;
}

export function seedWorkPages(circleId: string) {
  const db = openTestDatabase('users');
  const otherId = randomUUID();
  const now = Date.now();
  const works: Array<{ id: string; name: string }> = [];
  try {
    db.exec('BEGIN');
    db.prepare("INSERT INTO circles(id,name,status,created_at,updated_at) VALUES(?,'切替先サークル','active',?,?)").run(otherId, now, now);
    db.prepare("INSERT INTO circle_members(circle_id,user_id,role,joined_at) SELECT ?,user_id,role,? FROM circle_members WHERE circle_id=?").run(otherId, now, circleId);
    const add = db.prepare("INSERT INTO works(id,circle_id,name,status,created_at,updated_at) VALUES(?,?,?,'active',?,?)");
    for (let i = 100; i <= 316; i++) {
      const work = { id: randomUUID(), name: 'Work' + i };
      works.push(work);
      add.run(work.id, circleId, work.name, now, now);
      if (i <= 204) add.run(randomUUID(), otherId, 'Other' + i, now, now);
    }
    db.exec('COMMIT');
    return { works, otherId };
  } finally {
    db.close();
  }
}

export const test = base.extend<{ account: Account }>({
  account: async ({ page }, use) => {
    await page.route('**/*', route => {
      const host = new URL(route.request().url()).hostname;
      return host === 'localhost' || host === '127.0.0.1' ? route.continue() : route.abort('blockedbyclient');
    });
    const db = openTestDatabase('users');
    const id = randomUUID(), circleId = randomUUID(), workId = randomUUID();
    const now = Date.now();
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const jwk = publicKey.export({ format: 'jwk' });
    const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(jwk.x!, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(jwk.y!, 'base64url')]);
    const credentialId = randomBytes(32);
    db.prepare("INSERT INTO users(id,email,email_verified_at,display_name,theme,status,webauthn_user_id,created_at,updated_at) VALUES(?,?,?,'UI 検証ユーザー','dark','active',?,?,?)").run(id, `${id}@example.com`, now, id, now, now);
    db.prepare("INSERT INTO passkeys(credential_id,user_id,webauthn_user_id,public_key,counter,device_type,backed_up,transports_json,name,created_at) VALUES(?,?,?,?,0,'singleDevice',0,'[\"internal\"]','E2E passkey',?)").run(credentialId.toString('base64url'), id, id, cose, now);
    db.prepare("INSERT INTO circles(id,name,status,created_at,updated_at) VALUES(?,'UI 検証サークル','active',?,?)").run(circleId, now, now);
    db.prepare("INSERT INTO circle_entitlements(circle_id,external_integrations_enabled,updated_at) VALUES(?,1,?)").run(circleId, now);
    db.prepare("INSERT INTO circle_members(circle_id,user_id,role,joined_at) VALUES(?,?,'owner',?)").run(circleId, id, now);
    db.prepare("INSERT INTO works(id,circle_id,name,status,created_at,updated_at) VALUES(?,?,'UI 検証作品','active',?,?)").run(workId, circleId, now, now);
    db.close();
    const authenticator = await attachVirtualAuthenticator(page);
    await authenticator.add({ credentialId: credentialId.toString('base64'), isResidentCredential: true, rpId: 'localhost', privateKey: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'), userHandle: Buffer.from(id).toString('base64'), signCount: 0 });
    await page.goto('/login', { waitUntil: 'domcontentloaded' });
    const verified = page.waitForResponse(response => response.url().endsWith('/auth/passkey/login/verify'));
    await page.getByRole('button', { name: 'パスキーでログイン', exact: true }).click();
    expect((await verified).ok()).toBeTruthy();
    await expect(page).toHaveURL(/\/app$/);
    await expect(page.getByRole('heading', { name: '概要', exact: true })).toBeVisible();
    await expect(page.getByText('読み込み中', { exact: true })).toHaveCount(0);
    const tour = page.locator('[data-onboarding-tour="account"]');
    if (await tour.isVisible()) {
      await page.keyboard.press('Escape');
      await expect(tour).toHaveCount(0);
    }
    await page.waitForLoadState('networkidle');
    await use({ circleId, workId });
    await page.waitForLoadState('networkidle');
  },
});
export { expect };
