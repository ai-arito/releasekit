import { workLanguagesFromRow } from "./work-languages";

export async function resolveBannerWork(
  db: D1Database,
  workId: string,
): Promise<{
  id: string;
  circleId: string;
  languageSettings: { primaryLocale: string; locales: string[] } | null;
} | null> {
  const work = await db.prepare(
    `SELECT work.id, work.circle_id, work.primary_locale, work.enabled_locales_json
     FROM works work
     JOIN circles circle ON circle.id = work.circle_id AND circle.status = 'active'
     WHERE work.id = ? AND work.status = 'active'`,
  ).bind(workId).first<{
    id: string;
    circle_id: string;
    primary_locale: string | null;
    enabled_locales_json: string | null;
  }>();
  return work ? {
    id: work.id,
    circleId: work.circle_id,
    languageSettings: workLanguagesFromRow(work),
  } : null;
}

export async function resolveBannerCircle(
  db: D1Database,
  circleId: string,
): Promise<{
  id: string;
  works: Array<{
    id: string;
    languageSettings: { primaryLocale: string; locales: string[] } | null;
  }>;
} | null> {
  const [circles, works] = await db.batch([
    db.prepare("SELECT id FROM circles WHERE id = ? AND status = 'active'").bind(circleId),
    db.prepare(
      `SELECT id, primary_locale, enabled_locales_json
       FROM works
       WHERE circle_id = ? AND status = 'active'
       ORDER BY created_at ASC, id ASC`,
    ).bind(circleId),
  ]);
  if (!circles!.results.length) return null;
  type Work = { id: string; primary_locale: string | null; enabled_locales_json: string | null };
  return {
    id: circleId,
    works: (works!.results as Work[]).map((work) => ({
      id: work.id,
      languageSettings: workLanguagesFromRow(work),
    })),
  };
}
