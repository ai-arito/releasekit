import type { Context } from "hono";
import type { AppEnv } from "../types";
import { now, randomToken, sha256 } from "./crypto";
import { isMissingRememberedBrowsersTable } from "./db";
import { loginNoticeEnabled } from "./notification-settings";
import { BROWSER_RECOGNITION_COOKIE, readCookie, writeBrowserRecognitionCookie } from "./http";

const browserRecognitionMaxAgeSeconds = 180 * 24 * 60 * 60;
const browserRecognitionMaxAgeMilliseconds = browserRecognitionMaxAgeSeconds * 1000;

function isBrowserToken(value: string | undefined): value is string {
  if (!value || !/^[A-Za-z0-9_-]{43}$/u.test(value)) return false;
  try {
    const binary = atob(value.replaceAll("-", "+").replaceAll("_", "/") + "=");
    const canonical = btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
    return binary.length === 32 && canonical === value;
  } catch {
    return false;
  }
}

export async function recognizeBrowser(c: Context<AppEnv>, userId: string): Promise<boolean> {
  const suppliedToken = readCookie(c, BROWSER_RECOGNITION_COOKIE);
  const token = isBrowserToken(suppliedToken) ? suppliedToken : randomToken(32);
  const tokenHash = await sha256(token);
  const current = now();
  const expiresAt = current + browserRecognitionMaxAgeMilliseconds;
  let isNewBrowser: boolean;
  try {
    const registration = await c.env.DB.prepare(
      `INSERT INTO remembered_browsers (user_id, token_hash, expires_at)
       VALUES (?, ?, ?)
       ON CONFLICT(user_id, token_hash) DO UPDATE SET expires_at = excluded.expires_at
       WHERE remembered_browsers.expires_at <= ?`,
    ).bind(userId, tokenHash, expiresAt, current).run();
    isNewBrowser = registration.meta.changes > 0;

    if (!isNewBrowser) {
      await c.env.DB.prepare(
        `UPDATE remembered_browsers SET expires_at = ?
         WHERE user_id = ? AND token_hash = ? AND expires_at > ?`,
      ).bind(expiresAt, userId, tokenHash, current).run();
    }
  } catch (error) {
    if (isMissingRememberedBrowsersTable(error)) return true;
    throw error;
  }

  writeBrowserRecognitionCookie(c, token, browserRecognitionMaxAgeSeconds);
  return isNewBrowser && await loginNoticeEnabled(c.env.DB, userId);
}
