import { test, expect } from './support/fixtures';

for (const theme of ['dark', 'light'] as const) {
  test(`${theme}: owner edit action is visible and opens the editor at 390px`, async ({ page, account }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/app/circles/${account.circleId}/members`);
    await page.waitForLoadState('networkidle');
    await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme);
    await expect(page.locator('html')).toHaveAttribute('data-theme', theme);

    const edit = page.getByRole('button', { name: 'UI 検証ユーザーを編集', exact: true });
    await expect(edit).toBeVisible();
    await expect(edit.getByText('編集', { exact: true })).toBeVisible();
    const contentWidth = await edit.locator('.button-content').evaluate(element => element.getBoundingClientRect().width);
    const buttonWidth = await edit.evaluate(element => element.getBoundingClientRect().width);
    expect(contentWidth).toBeGreaterThan(24);
    expect(buttonWidth).toBeGreaterThan(contentWidth);
    const screenshot = info.outputPath(`owner-edit-${theme}-390x844.png`);
    await page.screenshot({ path: screenshot });
    await info.attach(`owner-edit-${theme}-390x844`, { path: screenshot, contentType: 'image/png' });

    await edit.click();
    const editor = page.getByRole('dialog', { name: 'UI 検証ユーザーさんの役割と権限', exact: true });
    await expect(editor).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
  });
}
