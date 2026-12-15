import type { IssuedServiceLink, LinkSourceBackfillRecord, LinkSourceBackfillRequest, LinkSourceBackfillResponse, ServiceLinkIssueRequest } from "@service-arito/brand/contracts";
import { now, randomToken } from "./crypto";
import { Li1ApiError } from "./http";
import { linkCacheTag, queuePurge } from "./link-cache";
import { auditLink } from "./links";
import type { Li1Runtime } from "./runtime";

type SourceRow = { id: string; code: string; circle_id: string; work_id: string | null; source: "manual" | "banner" | "logset"; destination_url: string };
type Issuance = { link_id: string; circle_id: string; work_id: string; destination_url: string };

function sourceConflict(): never { throw new Li1ApiError(409, "SOURCE_CONFLICT", "発行記録とリンクの内容が一致しません。"); }

function canonicalIssueUrl(input: ServiceLinkIssueRequest): string {
  const url = new URL(input.destinationUrl);
  if (url.username || url.password || url.hash) throw new Li1ApiError(422, "VALIDATION_ERROR", "公開URLを確認してください。");
  if (input.source === "banner") {
    const locale = url.searchParams.get("locale");
    let canonicalLocale: string | undefined;
    try { if (locale) canonicalLocale = Intl.getCanonicalLocales(locale)[0]; } catch {}
    if (url.origin !== "https://banner.releasekit.example.com" || url.pathname !== `/public/v1/works/${input.workId}/banners.json`
      || !canonicalLocale || canonicalLocale !== locale || [...url.searchParams.keys()].length !== 1
      || input.issuanceId !== `${input.workId}:${locale}`) {
      throw new Li1ApiError(422, "VALIDATION_ERROR", "バナーの公開JSON URLと作品を確認してください。");
    }
  } else {
    const allowedLogsetPaths = new Set([`/o/${input.issuanceId}.json`, `/p/${input.issuanceId}`]);
    if (url.origin !== "https://logset.releasekit.example.com" || !/^[A-Za-z0-9_-]{16}$/u.test(input.issuanceId)
      || !allowedLogsetPaths.has(url.pathname) || url.search) {
      throw new Li1ApiError(422, "VALIDATION_ERROR", "更新履歴の公開URLと出力を確認してください。");
    }
  }
  if (url.href !== input.destinationUrl) throw new Li1ApiError(422, "VALIDATION_ERROR", "正規の公開URLを指定してください。");
  return url.href;
}

function issued(row: SourceRow, input: ServiceLinkIssueRequest, shortOrigin: string): IssuedServiceLink {
  if (row.circle_id !== input.circleId || row.work_id !== input.workId || row.destination_url !== input.destinationUrl || row.source !== input.source) sourceConflict();
  return { id: row.id, code: row.code, fixedUrl: `${shortOrigin}/${row.code}`, destinationUrl: row.destination_url, workId: input.workId, source: input.source };
}

async function recordedIssue(runtime: Pick<Li1Runtime, "db" | "shortOrigin">, input: ServiceLinkIssueRequest): Promise<IssuedServiceLink | null> {
  const record = await runtime.db.prepare("SELECT link_id, circle_id, work_id, destination_url FROM link_issuances WHERE source = ? AND issuance_id = ?")
    .bind(input.source, input.issuanceId).first<Issuance>();
  if (!record) return null;
  if (record.circle_id !== input.circleId || record.work_id !== input.workId || record.destination_url !== input.destinationUrl) sourceConflict();
  const row = await runtime.db.prepare("SELECT id, code, circle_id, work_id, source, destination_url FROM links WHERE id = ?").bind(record.link_id).first<SourceRow>();
  if (!row) sourceConflict();
  return issued(row, input, runtime.shortOrigin);
}

async function findOldestReusableLinkInRecentWindow(
  db: D1Database,
  circleId: string,
  workId: string,
  destinationUrl: string,
): Promise<SourceRow | undefined> {
  const candidates = await db.prepare(`SELECT id, code, circle_id, work_id, source, destination_url FROM links
    WHERE circle_id = ? AND work_id = ? AND destination_url = ?
      AND NOT EXISTS (SELECT 1 FROM link_suspensions s WHERE s.code = links.code)
    ORDER BY created_at DESC, id DESC LIMIT 100`).bind(circleId, workId, destinationUrl).all<SourceRow>();
  return candidates.results.at(-1);
}

export async function issueServiceLink(
  runtime: Pick<Li1Runtime, "db" | "shortOrigin" | "limitOperation" | "flushPublicCachePurges">,
  input: ServiceLinkIssueRequest,
): Promise<IssuedServiceLink> {
  canonicalIssueUrl(input);
  const record = await recordedIssue(runtime, input);
  if (record) return record;
  if (await runtime.db.prepare("SELECT circle_id FROM suspended_circles WHERE circle_id = ?").bind(input.circleId).first()) {
    throw new Li1ApiError(403, "FORBIDDEN", "このサークルでは発行できません。");
  }
  await runtime.limitOperation(`circle:${input.circleId}:actor:${input.userId}`);
  const existing = await findOldestReusableLinkInRecentWindow(runtime.db, input.circleId, input.workId, input.destinationUrl);
  if (existing && existing.source !== "manual" && existing.source !== input.source) sourceConflict();
  const current = now();
  for (let attempt = 0; attempt < 5; attempt++) {
    const row: SourceRow = existing ?? { id: crypto.randomUUID(), code: randomToken(5), circle_id: input.circleId,
      work_id: input.workId, source: input.source, destination_url: input.destinationUrl };
    const statements = existing ? [
      runtime.db.prepare(`INSERT INTO link_issuances (source, issuance_id, link_id, circle_id, work_id, destination_url, created_at)
        SELECT ?1, ?2, id, circle_id, work_id, destination_url, ?3 FROM links WHERE id = ?4 AND circle_id = ?5
          AND work_id = ?6 AND destination_url = ?7 AND source IN ('manual', ?1)
          AND NOT EXISTS (SELECT 1 FROM link_suspensions s WHERE s.code = links.code)`)
        .bind(input.source, input.issuanceId, current, row.id, input.circleId, input.workId, input.destinationUrl),
      runtime.db.prepare(`UPDATE links SET source = ?1 WHERE id = ?2 AND EXISTS
        (SELECT 1 FROM link_issuances i WHERE i.source = ?1 AND i.issuance_id = ?3 AND i.link_id = links.id)`)
        .bind(input.source, row.id, input.issuanceId),
    ] : [
      runtime.db.prepare(`INSERT INTO links (id, code, circle_id, work_id, source, destination_url, forward_query, memo, created_by_user_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, '', ?, ?, ?)`)
        .bind(row.id, row.code, input.circleId, input.workId, input.source, input.destinationUrl, input.userId, current, current),
      runtime.db.prepare(`INSERT INTO link_issuances (source, issuance_id, link_id, circle_id, work_id, destination_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(input.source, input.issuanceId, row.id, input.circleId, input.workId, input.destinationUrl, current),
      auditLink(runtime.db, input.userId, row, "create", { after: input.destinationUrl }),
      queuePurge(runtime.db, [linkCacheTag(row.code)]),
    ];
    try {
      const results = await runtime.db.batch(statements);
      if (existing && results[0]?.meta.changes !== 1) sourceConflict();
      if (!existing) runtime.flushPublicCachePurges();
      return issued({ ...row, source: input.source }, input, runtime.shortOrigin);
    } catch (error) {
      if (String(error).includes("LINK_LIMIT_REACHED")) throw new Li1ApiError(409, "LINK_LIMIT_REACHED", "サークルのリンク数が上限の10,000件に達しています。");
      if (String(error).includes("UNIQUE")) {
        const concurrent = await recordedIssue(runtime, input);
        if (concurrent) return concurrent;
        if (!existing && attempt < 4) continue;
      }
      throw error;
    }
  }
  throw new Li1ApiError(503, "SERVICE_UNAVAILABLE", "固定URLを発行できませんでした。");
}

type Plan = { code: string; circle_id: string; work_id: string | null; before_source: SourceRow["source"]; before_work_id: string | null; applied_at: number | null };
const sameEvidence = (plan: Plan, record: LinkSourceBackfillRecord) => plan.code === record.code && plan.circle_id === record.circleId && plan.work_id === record.workId;

export async function backfillLinkSources(db: D1Database, input: LinkSourceBackfillRequest): Promise<LinkSourceBackfillResponse> {
  const conflicts = new Map<string, "source" | "work" | "missing">();
  const byCode = new Map<string, LinkSourceBackfillRecord>();
  const byEvidence = new Map<string, LinkSourceBackfillRecord>();
  for (const record of input.records) {
    const previous = byCode.get(record.code);
    if (previous && previous.source !== record.source) conflicts.set(record.code, "source");
    else if (previous && (previous.circleId !== record.circleId || previous.workId !== record.workId)) conflicts.set(record.code, "work");
    byCode.set(record.code, record);
    const key = `${record.source}:${record.evidenceId}`;
    const same = byEvidence.get(key);
    if (same && (same.code !== record.code || same.circleId !== record.circleId || same.workId !== record.workId)) {
      conflicts.set(same.code, "source"); conflicts.set(record.code, "source");
    }
    byEvidence.set(key, record);
  }
  let matched = 0, updated = 0, unchanged = 0;
  const pending: { record: LinkSourceBackfillRecord; row: SourceRow; plan: Plan | null }[] = [];
  for (const record of byEvidence.values()) {
    if (conflicts.has(record.code)) continue;
    const row = await db.prepare("SELECT id, code, circle_id, work_id, source, destination_url FROM links WHERE code = ?").bind(record.code).first<SourceRow>();
    if (!row) { conflicts.set(record.code, "missing"); continue; }
    if (row.circle_id !== record.circleId || (row.work_id !== null && row.work_id !== record.workId)) { conflicts.set(record.code, "work"); continue; }
    if (row.source !== "manual" && row.source !== record.source) { conflicts.set(record.code, "source"); continue; }
    const codeEvidence = await db.prepare("SELECT source, circle_id, work_id FROM link_source_backfills WHERE code = ?")
      .bind(record.code).all<{ source: string; circle_id: string; work_id: string | null }>();
    if (codeEvidence.results.some(evidence => evidence.source !== record.source)) { conflicts.set(record.code, "source"); continue; }
    if (codeEvidence.results.some(evidence => evidence.circle_id !== record.circleId || evidence.work_id !== record.workId)) { conflicts.set(record.code, "work"); continue; }
    const previousEvidence = await db.prepare("SELECT code, circle_id, work_id, before_source, before_work_id, applied_at FROM link_source_backfills WHERE source = ? AND evidence_id = ?")
      .bind(record.source, record.evidenceId).all<Plan>();
    if (previousEvidence.results.some(plan => !sameEvidence(plan, record))) { conflicts.set(record.code, "source"); continue; }
    const plan = await db.prepare(`SELECT code, circle_id, work_id, before_source, before_work_id, applied_at FROM link_source_backfills
      WHERE migration_id = ? AND source = ? AND evidence_id = ?`).bind(input.migrationId, record.source, record.evidenceId).first<Plan>();
    if (!input.dryRun && !plan) throw new Li1ApiError(409, "SOURCE_CONFLICT", "同じ移行IDと証拠でdry-runを実行してください。");
    if (plan && !sameEvidence(plan, record)) { conflicts.set(record.code, "source"); continue; }
    pending.push({ record, row, plan });
  }
  for (const { record, row, plan } of pending) {
    matched++;
    if (input.dryRun) {
      await db.prepare(`INSERT INTO link_source_backfills (migration_id, source, evidence_id, code, circle_id, work_id, before_source, before_work_id)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (migration_id, source, evidence_id) DO NOTHING`)
        .bind(input.migrationId, record.source, record.evidenceId, record.code, record.circleId, record.workId, row.source, row.work_id).run();
      if (row.source === record.source && row.work_id === record.workId) unchanged++;
      continue;
    }
    if (plan!.applied_at !== null || (row.source === record.source && row.work_id === record.workId)) { unchanged++; continue; }
    if (row.source !== plan!.before_source || row.work_id !== plan!.before_work_id) { conflicts.set(record.code, "work"); continue; }
    const nextWork = row.work_id ?? record.workId;
    const [change] = await db.batch([
      db.prepare(`UPDATE links SET source = ?1, work_id = ?2 WHERE code = ?3 AND circle_id = ?4 AND source = ?5 AND work_id IS ?6`)
        .bind(record.source, nextWork, record.code, record.circleId, plan!.before_source, plan!.before_work_id),
      db.prepare(`UPDATE link_source_backfills SET applied_at = ?1 WHERE migration_id = ?2 AND source = ?3 AND evidence_id = ?4
        AND EXISTS (SELECT 1 FROM links WHERE code = ?5 AND circle_id = ?6 AND source = ?3 AND work_id IS ?7)`)
        .bind(now(), input.migrationId, record.source, record.evidenceId, record.code, record.circleId, nextWork),
    ]);
    if (change?.meta.changes === 1) updated++;
    else conflicts.set(record.code, "source");
  }
  return { matched, updated, unchanged, conflicts: [...conflicts].map(([code, reason]) => ({ code, reason })) };
}
