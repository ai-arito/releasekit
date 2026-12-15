import { consumeRateLimit, releaseRateLimit } from "./db";
import { ApiError } from "./http";
import { now } from "./crypto";

const DAY_SECONDS = 24 * 60 * 60;
const DAY_MS = DAY_SECONDS * 1000;

export const INVITATION_EMAIL_LIMITS = {
  firstDayPerUser: 20,
  firstWeekPerUser: 100,
  perUser: 300,
  perCircle: 500,
} as const;

export const CIRCLE_CREATION_LIMITS = {
  firstWeekPerDay: 3,
  perDay: 10,
  maxOwnedActiveCircles: 50,
} as const;

function accountAgeMs(createdAt: number): number {
  return now() - createdAt;
}

async function userCreatedAt(db: D1Database, userId: string): Promise<number> {
  const user = await db.prepare("SELECT created_at FROM users WHERE id = ?")
    .bind(userId).first<{ created_at: number }>();
  if (!user) throw new ApiError(401, "AUTHENTICATION_REQUIRED", "アカウントを利用できません。");
  return user.created_at;
}

export async function consumeInvitationEmailQuota(
  db: D1Database,
  input: { userId: string; circleId: string; count: number },
): Promise<void> {
  if (input.count === 0) return;
  const age = accountAgeMs(await userCreatedAt(db, input.userId));
  const userLimit = age < DAY_MS
    ? INVITATION_EMAIL_LIMITS.firstDayPerUser
    : age < 7 * DAY_MS
      ? INVITATION_EMAIL_LIMITS.firstWeekPerUser
      : INVITATION_EMAIL_LIMITS.perUser;
  const userKey = `invitation-email:user:${input.userId}`;
  if (!await consumeRateLimit(db, userKey, input.count, userLimit, DAY_SECONDS)) {
    throw new ApiError(
      429,
      "INVITATION_EMAIL_LIMIT_REACHED",
      userLimit === INVITATION_EMAIL_LIMITS.perUser
        ? `招待メールは1人1日${userLimit}通まで送れます。日本時間の午前9時以降にもう一度お試しください。`
        : `登録から間もないアカウントは、招待メールを1日${userLimit}通まで送れます。日本時間の午前9時以降にもう一度お試しください。`,
      { scope: "user", limit: userLimit },
    );
  }
  const circleKey = `invitation-email:circle:${input.circleId}`;
  if (!await consumeRateLimit(db, circleKey, input.count, INVITATION_EMAIL_LIMITS.perCircle, DAY_SECONDS)) {
    await releaseRateLimit(db, userKey, input.count, DAY_SECONDS);
    throw new ApiError(
      429,
      "INVITATION_EMAIL_LIMIT_REACHED",
      `このサークルから送れる招待メールは1日${INVITATION_EMAIL_LIMITS.perCircle}通までです。日本時間の午前9時以降にもう一度お試しください。`,
      { scope: "circle", limit: INVITATION_EMAIL_LIMITS.perCircle },
    );
  }
}

export async function consumeCircleCreationQuota(db: D1Database, userId: string): Promise<void> {
  const [createdAt, owned] = await Promise.all([
    userCreatedAt(db, userId),
    db.prepare(
      `SELECT COUNT(*) AS count
       FROM circle_members membership
       JOIN circles circle ON circle.id = membership.circle_id AND circle.status = 'active'
       WHERE membership.user_id = ? AND membership.role = 'owner'`,
    ).bind(userId).first<{ count: number }>(),
  ]);
  if ((owned?.count ?? 0) >= CIRCLE_CREATION_LIMITS.maxOwnedActiveCircles) {
    throw new ApiError(
      409,
      "CIRCLE_LIMIT_REACHED",
      `オーナーとして持てるサークルは${CIRCLE_CREATION_LIMITS.maxOwnedActiveCircles}件までです。使わないサークルを削除してからお試しください。`,
      { limit: CIRCLE_CREATION_LIMITS.maxOwnedActiveCircles },
    );
  }
  const limit = accountAgeMs(createdAt) < 7 * DAY_MS
    ? CIRCLE_CREATION_LIMITS.firstWeekPerDay
    : CIRCLE_CREATION_LIMITS.perDay;
  if (!await consumeRateLimit(db, `circle-creation:user:${userId}`, 1, limit, DAY_SECONDS)) {
    throw new ApiError(
      429,
      "CIRCLE_CREATION_LIMIT_REACHED",
      limit === CIRCLE_CREATION_LIMITS.perDay
        ? `サークルは1日${limit}件まで作成できます。日本時間の午前9時以降にもう一度お試しください。`
        : `登録から間もないアカウントは、サークルを1日${limit}件まで作成できます。日本時間の午前9時以降にもう一度お試しください。`,
      { limit },
    );
  }
}

export async function assertCircleOwnersBelowLimit(db: D1Database, circleId: string): Promise<void> {
  const full = await db.prepare(
    `SELECT COUNT(*) AS count
     FROM circle_members owner
     WHERE owner.circle_id = ? AND owner.role = 'owner'
       AND (
         SELECT COUNT(*)
         FROM circle_members membership
         JOIN circles circle ON circle.id = membership.circle_id AND circle.status = 'active'
         WHERE membership.user_id = owner.user_id AND membership.role = 'owner'
       ) >= ?`,
  ).bind(circleId, CIRCLE_CREATION_LIMITS.maxOwnedActiveCircles).first<{ count: number }>();
  if ((full?.count ?? 0) > 0) {
    throw new ApiError(
      409,
      "CIRCLE_LIMIT_REACHED",
      `このサークルのオーナーは、オーナーとして持てるサークルの上限（${CIRCLE_CREATION_LIMITS.maxOwnedActiveCircles}件）に達しています。使わないサークルを削除してから元に戻してください。`,
      { limit: CIRCLE_CREATION_LIMITS.maxOwnedActiveCircles },
    );
  }
}
