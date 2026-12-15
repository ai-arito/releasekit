import type { BreakdownEntry, IssueFacetBreakdown } from "./clip-sentry";

export const MAX_ISSUE_FACETS_PER_TYPE = 32;

export type IssueFacetType = "os" | "version" | "gpu";

export type FacetEntry = Readonly<{
  facetType: IssueFacetType;
  facetValue: string;
}>;

export type IssueFacetRow = {
  facet_type: IssueFacetType;
  facet_value: string;
  occurrence_count: number;
  last_seen_at: number;
};

export function normalizeFacetValue(raw: string | null | undefined, maxLen = 128): string {
  if (!raw) return "";
  return raw
    .replace(/[\u0000-\u001f\u007f]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, maxLen);
}

export function normalizeOsFacetValue(
  osName: string | null | undefined,
  osVersion?: string | null,
  platform?: string | null,
): string {
  const name = normalizeFacetValue(osName, 64);
  const ver = normalizeFacetValue(osVersion, 64);
  const combined = name ? (ver ? `${name} ${ver}` : name) : "";
  if (combined && combined.toLowerCase() !== "unknown") {
    return combined.slice(0, 128);
  }
  const fallback = normalizeFacetValue(platform, 128);
  if (fallback && fallback.toLowerCase() !== "unknown") {
    return fallback;
  }
  return "";
}

export function extractEventFacets(input: {
  osName?: string | null;
  osVersion?: string | null;
  platform?: string | null;
  gameVersion?: string | null;
  gpuName?: string | null;
}): FacetEntry[] {
  const facets: FacetEntry[] = [];
  const osValue = normalizeOsFacetValue(input.osName, input.osVersion, input.platform);
  if (osValue) {
    facets.push({ facetType: "os", facetValue: osValue });
  }
  const versionValue = normalizeFacetValue(input.gameVersion, 128);
  if (versionValue) {
    facets.push({ facetType: "version", facetValue: versionValue });
  }
  const gpuValue = normalizeFacetValue(input.gpuName, 128);
  if (gpuValue) {
    facets.push({ facetType: "gpu", facetValue: gpuValue });
  }
  return facets;
}

export function buildSingleFacetUpsertStatement(
  db: D1Database,
  params: {
    issueId: string;
    projectId: string;
    facetType: IssueFacetType;
    facetValue: string;
    occurrences: number;
    lastSeenAt: number;
  },
): D1PreparedStatement {
  const safeOccurrences = Math.max(1, Math.floor(params.occurrences));
  return db.prepare(
    `INSERT INTO issue_facets (
      issue_id, project_id, facet_type, facet_value, occurrence_count, last_seen_at
    )
    SELECT ?1, ?2, ?3, ?4, ?5, ?6
    WHERE EXISTS (
      SELECT 1 FROM issue_facets
      WHERE issue_id = ?1 AND facet_type = ?3 AND facet_value = ?4
    ) OR (
      SELECT COUNT(*) FROM issue_facets
      WHERE issue_id = ?1 AND facet_type = ?3
    ) < ?7
    ON CONFLICT(issue_id, facet_type, facet_value) DO UPDATE SET
      occurrence_count = issue_facets.occurrence_count + excluded.occurrence_count,
      last_seen_at = MAX(issue_facets.last_seen_at, excluded.last_seen_at)`,
  ).bind(
    params.issueId,
    params.projectId,
    params.facetType,
    params.facetValue,
    safeOccurrences,
    params.lastSeenAt,
    MAX_ISSUE_FACETS_PER_TYPE,
  );
}

export function buildUpsertIssueFacetStatements(
  db: D1Database,
  params: {
    projectId: string;
    issueId: string;
    facets: readonly FacetEntry[];
    occurrences: number;
    occurredAt: number;
  },
): D1PreparedStatement[] {
  return params.facets.map((facet) =>
    buildSingleFacetUpsertStatement(db, {
      issueId: params.issueId,
      projectId: params.projectId,
      facetType: facet.facetType,
      facetValue: facet.facetValue,
      occurrences: params.occurrences,
      lastSeenAt: params.occurredAt,
    }),
  );
}

export function buildMergeIssueFacetStatements(
  db: D1Database,
  params: {
    projectId: string;
    sourceIssueId: string;
    targetIssueId: string;
    sourceFacets: readonly IssueFacetRow[];
  },
): D1PreparedStatement[] {
  const stmts: D1PreparedStatement[] = params.sourceFacets.map((row) =>
    buildSingleFacetUpsertStatement(db, {
      issueId: params.targetIssueId,
      projectId: params.projectId,
      facetType: row.facet_type,
      facetValue: row.facet_value,
      occurrences: row.occurrence_count,
      lastSeenAt: row.last_seen_at,
    }),
  );
  stmts.push(
    db.prepare("DELETE FROM issue_facets WHERE issue_id = ?").bind(params.sourceIssueId),
  );
  return stmts;
}

export function buildMoveEventFacetStatements(
  db: D1Database,
  params: {
    projectId: string;
    sourceIssueId: string;
    targetIssueId: string;
    targetFacets: readonly FacetEntry[];
    sourceFacets: readonly FacetEntry[];
    occurrences: number;
    occurredAt: number;
  },
): D1PreparedStatement[] {
  const safeOccurrences = Math.max(1, Math.floor(params.occurrences));
  const stmts: D1PreparedStatement[] = [];
  for (const facet of params.targetFacets) {
    stmts.push(
      buildSingleFacetUpsertStatement(db, {
        issueId: params.targetIssueId,
        projectId: params.projectId,
        facetType: facet.facetType,
        facetValue: facet.facetValue,
        occurrences: safeOccurrences,
        lastSeenAt: params.occurredAt,
      }),
    );
  }
  for (const facet of params.sourceFacets) {
    stmts.push(
      db.prepare(
        `UPDATE issue_facets
         SET occurrence_count = MAX(0, occurrence_count - ?)
         WHERE issue_id = ? AND facet_type = ? AND facet_value = ?`,
      ).bind(safeOccurrences, params.sourceIssueId, facet.facetType, facet.facetValue),
      db.prepare(
        `DELETE FROM issue_facets
         WHERE issue_id = ? AND facet_type = ? AND facet_value = ? AND occurrence_count <= 0`,
      ).bind(params.sourceIssueId, facet.facetType, facet.facetValue),
    );
  }
  return stmts;
}

export function buildUpgradeOsFacetStatements(
  db: D1Database,
  params: {
    projectId: string;
    issueId: string;
    oldOsValue: string;
    newOsValue: string;
    occurrences: number;
    occurredAt: number;
  },
): D1PreparedStatement[] {
  const safeOccurrences = Math.max(1, Math.floor(params.occurrences));
  if (!params.newOsValue || params.newOsValue === params.oldOsValue) {
    return [];
  }
  const stmts: D1PreparedStatement[] = [];
  if (params.oldOsValue) {
    stmts.push(
      db.prepare(
        `UPDATE issue_facets
         SET occurrence_count = MAX(0, occurrence_count - ?)
         WHERE issue_id = ? AND facet_type = 'os' AND facet_value = ?`,
      ).bind(safeOccurrences, params.issueId, params.oldOsValue),
      db.prepare(
        `DELETE FROM issue_facets
         WHERE issue_id = ? AND facet_type = 'os' AND facet_value = ? AND occurrence_count <= 0`,
      ).bind(params.issueId, params.oldOsValue),
    );
  }
  stmts.push(
    buildSingleFacetUpsertStatement(db, {
      issueId: params.issueId,
      projectId: params.projectId,
      facetType: "os",
      facetValue: params.newOsValue,
      occurrences: safeOccurrences,
      lastSeenAt: params.occurredAt,
    }),
  );
  return stmts;
}

export async function readIssueFacets(
  db: D1Database,
  issueId: string,
): Promise<IssueFacetBreakdown> {
  const rows = (await db.prepare(
    `SELECT facet_type, facet_value, occurrence_count
     FROM issue_facets
     WHERE issue_id = ?
     ORDER BY occurrence_count DESC, last_seen_at DESC, facet_value ASC`,
  ).bind(issueId).all<{
    facet_type: IssueFacetType;
    facet_value: string;
    occurrence_count: number;
  }>()).results;

  const os: BreakdownEntry[] = [];
  const version: BreakdownEntry[] = [];
  const gpu: BreakdownEntry[] = [];
  for (const row of rows) {
    const entry: BreakdownEntry = {
      value: row.facet_value,
      count: Number(row.occurrence_count),
    };
    if (row.facet_type === "os") os.push(entry);
    else if (row.facet_type === "version") version.push(entry);
    else if (row.facet_type === "gpu") gpu.push(entry);
  }
  return { os, version, gpu };
}
