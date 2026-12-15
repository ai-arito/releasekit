import { now } from "./crypto";

export function isMissingNotificationSettingsTable(error: unknown): boolean {
  return error instanceof Error
    && /(?:^|:\s*)no such table: notification_settings(?:$|:)/u.test(error.message);
}

export async function loginNoticeEnabled(db: D1Database, userId: string): Promise<boolean> {
  try {
    const row = await db.prepare(
      "SELECT login_notice FROM notification_settings WHERE user_id = ?",
    ).bind(userId).first<{ login_notice: number }>();
    return row === null ? true : Boolean(row.login_notice);
  } catch (error) {
    if (isMissingNotificationSettingsTable(error)) return true;
    throw error;
  }
}

export async function setLoginNotice(db: D1Database, userId: string, enabled: boolean): Promise<void> {
  await db.prepare(
    `INSERT INTO notification_settings (user_id, login_notice, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET login_notice = excluded.login_notice, updated_at = excluded.updated_at`,
  ).bind(userId, enabled ? 1 : 0, now()).run();
}
