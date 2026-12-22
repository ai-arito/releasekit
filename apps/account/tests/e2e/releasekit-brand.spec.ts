import { expect, test } from './support/fixtures';
import * as mail from '../../worker/core/email';

test('public metadata and AI search disclosures identify ReleaseKit', async ({ page }) => {
  await page.goto('/docs/ai-search');
  await expect.soft(page.locator('meta[name="description"]')).toHaveAttribute('content', /ReleaseKit/);
  const article = page.getByRole('article');
  await expect.soft(article).toContainText('ReleaseKit が入力文');
  await expect.soft(article).toContainText('ReleaseKit は入力文を保存しません');
});

test('all account emails display ReleaseKit above the heading and omit the former brand', async ({ page }) => {
  const email = 'member@example.com';
  const newEmail = 'new@example.com';
  const url = 'https://releasekit.app/login';
  const occurredAt = Date.UTC(2026, 0, 1);
  const expiresAt = occurredAt + 86_400_000;
  const event = { email, occurredAt, userAgent: 'Firefox/135', ipAddress: '192.0.2.1' };
  const reverted = { restoredEmail: email, removedEmail: newEmail, occurredAt, restoreExpiresAt: expiresAt };
  const messages = {
    renderRegistrationEmail: mail.renderRegistrationEmail(email, url),
    renderEmailLoginEmail: mail.renderEmailLoginEmail(email, url, null),
    renderLoginNotificationEmail: mail.renderLoginNotificationEmail({ ...event, authenticationMethod: 'email' }, url),
    renderSecurityChangeNotificationEmail: mail.renderSecurityChangeNotificationEmail({
      ...event, change: { kind: 'identity_linked', provider: 'google', providerEmail: email },
    }, url),
    renderPasskeyAddCodeEmail: mail.renderPasskeyAddCodeEmail({ ...event, code: '123456' }, url),
    renderEmailChangeEmail: mail.renderEmailChangeEmail(newEmail, url),
    renderEmailChangeNoticeEmail: mail.renderEmailChangeNoticeEmail(email, newEmail, url),
    renderEmailChangedEmail: mail.renderEmailChangedEmail({ oldEmail: email, newEmail, occurredAt, revertExpiresAt: expiresAt }, url),
    renderEmailChangeRevertedEmail: mail.renderEmailChangeRevertedEmail(reverted, url),
    renderEmailChangeRevertedFromOldEmail: mail.renderEmailChangeRevertedFromOldEmail(reverted, url),
    renderEmailChangeRestoredEmail: mail.renderEmailChangeRestoredEmail(reverted, url),
    renderAccountDeletionRequestedEmail: mail.renderAccountDeletionRequestedEmail({ ...event, deletesAt: expiresAt }, url),
    renderAccountRestoredEmail: mail.renderAccountRestoredEmail({ ...event, authenticationMethod: 'passkey' }, url),
    renderInvitationEmail: mail.renderInvitationEmail({
      to: email, circleName: 'Demo', inviterName: 'Member', url, expiresAt, grantLines: ['作品の閲覧'],
    }),
  } satisfies Record<Extract<keyof typeof mail, `render${string}Email`>, { html: string; text: string }>;

  for (const [name, { html, text }] of Object.entries(messages)) {
    await test.step(name, async () => {
      await page.setContent(html);
      const body = page.locator('body');
      expect.soft(await body.innerText()).toMatch(/^ReleaseKit\s/);
      for (const content of [html, await body.textContent(), text]) {
        expect.soft(content).not.toMatch(/\.\s*arito/i);
      }
    });
  }
});

test('linked identity errors and the embed guide use current product names', async ({ page, account }) => {
  expect(account.circleId).toBeTruthy();
  await page.goto('/app/account/security?link_error=IDENTITY_ALREADY_LINKED');
  await expect(page.getByText('この外部アカウントは、別の ReleaseKit アカウントに連携済みです。', { exact: true })).toBeVisible();
  await page.goto('/docs/links/embed-guide');
  await page.getByRole('tab', { name: 'プログラムから読み込む（開発者向け）' }).click();
  for (const name of ['バナー', '更新履歴']) {
    await expect(page.getByRole('heading', { name, exact: true, level: 3 })).toBeVisible();
  }
});
