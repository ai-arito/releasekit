import { z } from "zod";
import {
  CLIP_TOOL_CATALOG,
  CLIP_TOOL_INPUT_SCHEMAS,
  CLIP_TOOL_NAMES,
  CLIP_TOOL_USAGE_SCOPE,
  type ClipToolName,
} from "./clip-tools-meta";
import { ApiError } from "./http";
import { buildPluginBundleForMcp } from "./plugin-builder";
import {
  deleteIssue,
  ensureProjectSettings,
  exportIssuesForAi,
  getCrashForensics,
  getEventDetail,
  getFeedbackDetail,
  getIssueDetail,
  getProjectDsnSetup,
  getProjectPluginConfig,
  getProjectSetup,
  linkReleaseChangelog,
  listFeedbackReports,
  listIssueEvents,
  listIssues,
  listProjectStats,
  listReleaseHealth,
  readProjectHourlyTrend,
  rotateIngestToken,
  sendTestError,
  updateFeedbackReport,
  updateIssue,
  updateProjectSettings,
} from "./sentry-store";
import { SYMBOL_UPLOAD_TOKEN_TTL_SEC, issueSymbolUploadToken } from "./symbol-proxy";
import { checkMissingSymbols, listDebugFiles, resymbolicateIssue } from "./symbolicator";
import type { AuthorizedCircle, AuthorizedWork, ClipEnv, HubCallerAuthorization } from "./types";

export function accountHubToolCatalog() {
  return CLIP_TOOL_NAMES.map((name) => ({
    name,
    ...CLIP_TOOL_CATALOG[name],
    usageScope: CLIP_TOOL_USAGE_SCOPE,
    inputSchema: z.toJSONSchema(CLIP_TOOL_INPUT_SCHEMAS[name], { io: "input" }),
  }));
}

function requireCircle(
  authorization: HubCallerAuthorization,
  circleId: string,
  requiredPermission: "clip.view" | "clip.manage",
): AuthorizedCircle {
  const circle = authorization.circles.find((entry) => entry.id === circleId);
  if (!circle || !circle.permissions.includes("clip.view") || !circle.permissions.includes(requiredPermission)) {
    throw new ApiError(403, "PERMISSION_REQUIRED", "このサークルでこの操作を行う権限がありません。");
  }
  return circle;
}

function requireWork(
  authorization: HubCallerAuthorization,
  circleId: string,
  projectId: string,
  requiredPermission: "clip.view" | "clip.manage",
): { circle: AuthorizedCircle; work: AuthorizedWork } {
  const circle = requireCircle(authorization, circleId, requiredPermission);
  const work = circle.works.find((entry) => entry.id === projectId);
  if (!work) {
    throw new ApiError(403, "PERMISSION_REQUIRED", "この作品にアクセスする権限がありません。");
  }
  return { circle, work };
}

export async function executeClipTool(
  env: ClipEnv,
  authorization: HubCallerAuthorization,
  name: ClipToolName,
  rawInput: unknown,
): Promise<unknown> {
  if (env.SERVICE_EMERGENCY_STOP === "true") {
    throw new ApiError(503, "SERVICE_STOPPED", "サービスを緊急停止しています。");
  }
  const bridge = env.clipIngestBridge;

  switch (name) {
    case "list_projects": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.list_projects.parse(rawInput);
      const circle = requireCircle(authorization, input.circleId, "clip.view");
      const scopes = circle.works.map((work) => ({ circleId: circle.id, projectId: work.id }));
      const statsMap = await listProjectStats(env.DB, scopes);
      return {
        circleId: circle.id,
        circleName: circle.name,
        projects: circle.works.map((work) => {
          const stats = statsMap.get(work.id);
          return {
            projectId: work.id,
            name: work.name,
            enabled: stats?.enabled ?? true,
            openIssues: stats?.openIssues ?? 0,
            totalOccurrences: stats?.totalOccurrences ?? 0,
            lastSeenAt: stats?.lastSeenAt ?? null,
          };
        }),
      };
    }

    case "get_project_setup": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.get_project_setup.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.view");
      const setup = bridge
        ? await bridge.getProjectSetup(input)
        : await getProjectSetup(env, input);
      return { projectName: work.name, ...setup };
    }

    case "get_dsn_setup": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.get_dsn_setup.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.view");
      const dsnSetup = bridge
        ? await bridge.getProjectDsnSetup(input)
        : await getProjectDsnSetup(env, input);
      return {
        projectName: work.name,
        ...dsnSetup,
        recommendedSdks: {
          unity: "sentry-unity",
          unreal: "sentry-unreal",
          godot: "sentry-godot",
          web: "@sentry/browser",
          custom: "sentry-native",
          rpgmaker: "ClipErrorCollector.js (via clip_get_plugin_bundle)",
          tyrano: "clip_error plugin (via clip_get_plugin_bundle)",
        },
      };
    }

    case "get_release_health": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.get_release_health.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.view");
      const [releases, hourlyTrend] = await Promise.all([
        listReleaseHealth(env.DB, input, {
          environment: input.environment,
          limit: input.limit,
        }),
        readProjectHourlyTrend(env.DB, input.projectId, 24),
      ]);
      return {
        projectId: input.projectId,
        projectName: work.name,
        releases,
        hourlyTrend,
      };
    }

    case "update_project_settings": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.update_project_settings.parse(rawInput);
      if (
        input.enabled === undefined
        && input.retainRawMinidump === undefined
        && input.usePublicSymbols === undefined
        && input.aiExplainEnabled === undefined
        && input.spikeThresholdPerMin === undefined
      ) {
        throw new ApiError(422, "VALIDATION_ERROR", "enabled / retainRawMinidump / usePublicSymbols / aiExplainEnabled / spikeThresholdPerMin のいずれかを指定してください。");
      }
      requireWork(authorization, input.circleId, input.projectId, "clip.manage");
      const patch = {
        enabled: input.enabled,
        retainRawMinidump: input.retainRawMinidump,
        usePublicSymbols: input.usePublicSymbols,
        aiExplainEnabled: input.aiExplainEnabled,
        spikeThresholdPerMin: input.spikeThresholdPerMin,
      };
      return bridge
        ? bridge.updateProjectSettings(input, patch)
        : updateProjectSettings(env, input, patch);
    }

    case "rotate_ingest_token": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.rotate_ingest_token.parse(rawInput);
      requireWork(authorization, input.circleId, input.projectId, "clip.manage");
      return bridge
        ? bridge.rotateIngestToken(input)
        : rotateIngestToken(env, input);
    }

    case "get_plugin_bundle": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.get_plugin_bundle.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.view");
      const config = bridge
        ? await bridge.getProjectPluginConfig(input)
        : await getProjectPluginConfig(env, input);
      return {
        projectName: work.name,
        ...buildPluginBundleForMcp(input.engine, {
          ...config,
          gameVersion: input.gameVersion ?? "1.0.0",
        }),
      };
    }

    case "send_test_error": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.send_test_error.parse(rawInput);
      requireWork(authorization, input.circleId, input.projectId, "clip.manage");
      const engine = input.engine ?? "rpgmaker";
      return bridge
        ? bridge.sendTestError(input, engine)
        : sendTestError(env, input, engine);
    }

    case "list_issues": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.list_issues.parse(rawInput);
      requireWork(authorization, input.circleId, input.projectId, "clip.view");
      return listIssues(env.DB, input, {
        status: input.status,
        engine: input.engine,
        environment: input.environment,
        crashCategory: input.crashCategory,
        version: input.version,
        os: input.os,
        gpu: input.gpu,
        tag: input.tag,
        query: input.query,
        sort: input.sort,
        limit: input.limit,
        offset: input.offset,
      });
    }

    case "get_issue": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.get_issue.parse(rawInput);
      requireWork(authorization, input.circleId, input.projectId, "clip.view");
      return getIssueDetail(env.DB, input, input.issueId, input.eventLimit, env.CLIP_EVENTS);
    }

    case "list_issue_events": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.list_issue_events.parse(rawInput);
      requireWork(authorization, input.circleId, input.projectId, "clip.view");
      return listIssueEvents(env.DB, input, input.issueId, input.limit, input.offset);
    }

    case "get_event": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.get_event.parse(rawInput);
      requireWork(authorization, input.circleId, input.projectId, "clip.view");
      return getEventDetail(env.DB, input, input.eventId, env.CLIP_EVENTS);
    }

    case "update_issue": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.update_issue.parse(rawInput);
      if (input.status === undefined && input.note === undefined) {
        throw new ApiError(422, "VALIDATION_ERROR", "status または note のいずれかを指定してください。");
      }
      requireWork(authorization, input.circleId, input.projectId, "clip.manage");
      return updateIssue(env.DB, input, input.issueId, {
        status: input.status,
        note: input.note,
      });
    }

    case "delete_issue": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.delete_issue.parse(rawInput);
      requireWork(authorization, input.circleId, input.projectId, "clip.manage");
      return deleteIssue(env.DB, input, input.issueId);
    }

    case "export_issues_for_ai": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.export_issues_for_ai.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.view");
      return exportIssuesForAi(env.DB, input, work.name, {
        status: input.status,
        engine: input.engine,
        limit: input.limit,
        format: input.format,
      });
    }

    case "check_missing_symbols": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.check_missing_symbols.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.view");
      const result = await checkMissingSymbols(env, input);
      return { projectId: input.projectId, projectName: work.name, ...result };
    }

    case "resymbolicate_issue": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.resymbolicate_issue.parse(rawInput);
      requireWork(authorization, input.circleId, input.projectId, "clip.manage");
      return bridge
        ? bridge.resymbolicateIssue(input, input.issueId)
        : resymbolicateIssue(env, input, input.issueId);
    }

    case "list_debug_files": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.list_debug_files.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.view");
      const files = await listDebugFiles(env.DB, input, input.limit);
      return { projectId: input.projectId, projectName: work.name, files };
    }

    case "get_crash_forensics": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.get_crash_forensics.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.view");
      const report = await getCrashForensics(env, input, {
        issueId: input.issueId,
        eventId: input.eventId,
      });
      return { projectId: input.projectId, projectName: work.name, ...report };
    }

    case "create_symbol_upload_token": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.create_symbol_upload_token.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.manage");
      if (bridge) {
        const issued = await bridge.issueSymbolUploadToken(input);
        return { projectId: input.projectId, projectName: work.name, ...issued };
      }
      const settings = await ensureProjectSettings(env, { circleId: input.circleId, projectId: input.projectId });
      const issued = await issueSymbolUploadToken(env, {
        circleId: input.circleId,
        projectId: input.projectId,
        tokenRotatedAt: settings.token_rotated_at,
      });
      const origin = env.APP_ORIGIN.replace(/\/+$/u, "");
      return {
        projectId: input.projectId,
        projectName: work.name,
        token: issued.token,
        expiresAt: issued.expiresAt,
        ttlSeconds: SYMBOL_UPLOAD_TOKEN_TTL_SEC,
        commandExample: `SENTRY_AUTH_TOKEN=${issued.token} sentry-cli --url ${origin} debug-files upload --org ${input.circleId} --project ${input.projectId} ./symbols`,
        directUploadEndpoint: `${origin}/api/v1/projects/${encodeURIComponent(input.projectId)}/symbols/dif`,
      };
    }

    case "link_release_changelog": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.link_release_changelog.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.manage");
      const release = await linkReleaseChangelog(env.DB, input, {
        version: input.version,
        environment: input.environment,
        logsetEntryId: input.logsetEntryId,
        logsetUrl: input.logsetUrl,
        logsetTitle: input.logsetTitle,
      });
      return { projectId: input.projectId, projectName: work.name, release };
    }

    case "list_feedback": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.list_feedback.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.view");
      const result = await listFeedbackReports(env.DB, input, {
        status: input.status,
        environment: input.environment,
        query: input.query,
        limit: input.limit,
        offset: input.offset,
      });
      return { projectId: input.projectId, projectName: work.name, ...result };
    }

    case "get_feedback": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.get_feedback.parse(rawInput);
      const { work } = requireWork(authorization, input.circleId, input.projectId, "clip.view");
      const detail = await getFeedbackDetail(env.DB, input, input.feedbackId);
      return { projectId: input.projectId, projectName: work.name, ...detail };
    }

    case "update_feedback": {
      const input = CLIP_TOOL_INPUT_SCHEMAS.update_feedback.parse(rawInput);
      if (input.status === undefined && input.note === undefined) {
        throw new ApiError(422, "VALIDATION_ERROR", "status または note のいずれかを指定してください。");
      }
      requireWork(authorization, input.circleId, input.projectId, "clip.manage");
      return updateFeedbackReport(env.DB, input, input.feedbackId, {
        status: input.status,
        note: input.note,
      });
    }
  }
}
