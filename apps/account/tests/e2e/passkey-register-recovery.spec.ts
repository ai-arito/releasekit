import { createHash, randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { expect, openTestDatabase, test } from './support/fixtures';
import { attachVirtualAuthenticator } from './support/passkey';

test.use({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).hostname === 'localhost'
    ? route.continue() : route.abort());
});

function tokenHash(token: string) {
  return createHash('sha256').update(token).digest('base64url');
}

async function login(page: Page, email: string) {
  const token = randomUUID();
  const db = openTestDatabase('users');
  db.prepare('INSERT INTO email_login_links(token_hash,email,return_to,created_at,expires_at) VALUES(?,?,?,?,?)')
    .run(tokenHash(token), email, '/app', Date.now(), Date.now() + 60_000);
  db.close();
  await page.goto('/login/email?token=' + token);
  await page.getByRole('button', { name: 'ログイン', exact: true }).click();
  await expect(page.getByRole('button', { name: 'この端末で作成' })).toBeVisible();
}

function ageSession(email: string) {
  const db = openTestDatabase('users');
  const result = db.prepare('UPDATE sessions SET created_at=? WHERE user_id=(SELECT id FROM users WHERE email=?) AND revoked_at IS NULL')
    .run(Date.now() - 11 * 60_000, email);
  db.close();
  expect(result.changes).toBe(1);
}

async function logout(page: Page, button: string, destination: string) {
  const response = page.waitForResponse(r => r.url().endsWith('/auth/logout'));
  await page.getByRole('button', { name: button, exact: true }).click();
  const result = await response;
  expect(result.request().method()).toBe('POST');
  expect(result.request().postDataJSON()).toEqual({ scope: 'all' });
  expect(result.ok()).toBeTruthy();
  await expect(page).toHaveURL(destination);
  await expect(page.getByRole('button', { name: 'パスキーでログイン', exact: true })).toBeVisible();
  expect((await page.request.get('/api/v1/account/me')).status()).toBe(401);
}

test('stale bootstrap recovers through email login and registers a passkey', async ({ page }, info) => {
  const email = randomUUID() + '@example.com';
  await login(page, email);
  ageSession(email);
  await page.goto('/register/passkey?next=%2Fapp');
  await expect(page.getByRole('button', { name: 'もう一度ログイン' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('02-account-reauth-required.png') });
  await logout(page, 'もう一度ログイン', '/login?next=%2Fapp%3Ffrom%3Daccount');
  await login(page, email);
  const authenticator = await attachVirtualAuthenticator(page);
  const saved = page.waitForResponse(r => r.url().endsWith('/account/me/passkeys'));
  await page.getByRole('button', { name: 'この端末で作成' }).click();
  expect((await saved).ok()).toBeTruthy();
  await expect(page).toHaveURL(/\/app(\?|$)/);
  expect(await authenticator.credentials()).toHaveLength(1);
  const snapshot = await page.request.get('/api/v1/account/me');
  expect((await snapshot.json()).data.passkeys).toHaveLength(1);
});

test('bootstrap expires while idle and rejects an external next', async ({ page }) => {
  const email = randomUUID() + '@example.com';
  await login(page, email);
  await page.goto('/register/passkey?next=//evil.com');
  const create = page.getByRole('button', { name: 'この端末で作成' });
  await expect(create).toBeVisible();
  ageSession(email);
  const response = page.waitForResponse(r => r.url().endsWith('/passkeys/bootstrap/options'));
  await create.click();
  const rejected = await response;
  expect(rejected.status()).toBe(401);
  expect((await rejected.json()).error.code).toBe('RECENT_LOGIN_REQUIRED');
  await logout(page, 'もう一度ログイン', '/login');
});

test('fresh bootstrap allows logout', async ({ page }, info) => {
  await login(page, randomUUID() + '@example.com');
  await expect(page.getByRole('button', { name: 'ログアウト' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('01-account-normal.png') });
  await logout(page, 'ログアウト', '/login');
});

test('verification renews signup for thirty minutes and expired signup can restart', async ({ page }, info) => {
  const token = randomUUID();
  const id = randomUUID();
  const db = openTestDatabase('users');
  const start = Date.now();
  db.prepare(`INSERT INTO signup_requests(id,email,display_name,verification_token_hash,webauthn_user_id,
    verification_method,email_delivery_status,email_delivery_updated_at,created_at,expires_at)
    VALUES(?,?,'Test',?,?,'email_link','queued',?,?,?)`)
    .run(id, id + '@example.com', tokenHash(token), randomUUID(), start, start - 29 * 60_000, start + 60_000);
  await page.goto('/register/verify?token=' + token);
  await page.getByRole('button', { name: '登録を続ける' }).click();
  await page.getByLabel('表示名').fill('Test');
  const row = db.prepare('SELECT expires_at - email_verified_at AS duration FROM signup_requests WHERE id=?').get(id);
  expect(Math.abs(Number(row?.duration) - 30 * 60_000)).toBeLessThan(5_000);
  db.prepare('UPDATE signup_requests SET expires_at=? WHERE id=?').run(Date.now() - 1000, id);
  db.close();
  const response = page.waitForResponse(r => r.url().endsWith('/passkey/registration/options'));
  await page.getByRole('button', { name: 'この端末で作成' }).click();
  expect((await (await response).json()).error.code).toBe('SIGNUP_SESSION_EXPIRED');
  const retry = page.getByRole('link', { name: '登録をやり直す' });
  await expect(retry).toBeVisible();
  await page.screenshot({ path: info.outputPath('03-signup-expired.png') });
  await retry.click();
  await expect(page).toHaveURL('/register');
});
