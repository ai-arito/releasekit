import { WorkerEntrypoint } from 'cloudflare:workers';

const requests = [];
export class AccountHubInternalApi extends WorkerEntrypoint {
  async flushPublicCachePurges() {
    requests.push({ host: 'banner', path: '/flushPublicCachePurges' });
    return { outcome: 'idle' };
  }

  async purgeTags(_tags) {
    return { success: true };
  }

  async getProjectSetup(scope) {
    return {
      ok: true,
      data: {
        projectId: scope.projectId,
        circleId: scope.circleId,
        enabled: true,
        retainRawMinidump: false,
        usePublicSymbols: true,
        aiExplainEnabled: true,
        spikeThresholdPerMin: 100,
        ingestEndpoint: `https://clip.releasekit.example.com/ingest/v1/${scope.projectId}`,
        envelopeEndpoint: `https://clip.releasekit.example.com/api/${scope.projectId}/envelope/`,
        storeEndpoint: `https://clip.releasekit.example.com/api/${scope.projectId}/store/`,
        dsnHint: '0123...cdef',
        dsnRotatedAt: Date.now(),
        tokenHint: 'clip_tok_...stub',
        tokenRotatedAt: Date.now(),
        mcpEndpoint: 'https://releasekit.app/mcp',
        supportedEngines: ['rpgmaker', 'tyrano', 'unity', 'godot', 'unreal', 'web', 'custom'],
      },
    };
  }

  async updateProjectSettings(scope, patch) {
    const base = await this.getProjectSetup(scope);
    return { ok: true, data: { ...base.data, ...patch } };
  }

  async rotateIngestToken(scope) {
    return this.getProjectSetup(scope);
  }

  async getProjectDsnSetup(scope) {
    return {
      ok: true,
      data: {
        projectId: scope.projectId,
        publicKey: '0123456789abcdef0123456789abcdef',
        dsn: `https://0123456789abcdef0123456789abcdef@clip.releasekit.example.com/${scope.projectId}`,
        envelopeEndpoint: `https://clip.releasekit.example.com/api/${scope.projectId}/envelope/`,
        storeEndpoint: `https://clip.releasekit.example.com/api/${scope.projectId}/store/`,
        minidumpEndpoint: `https://clip.releasekit.example.com/api/${scope.projectId}/minidump/?sentry_key=0123456789abcdef0123456789abcdef`,
        keyRotatedAt: Date.now(),
      },
    };
  }

  async rotateProjectDsnKey(scope) {
    const dsn = await this.getProjectDsnSetup(scope);
    const setup = await this.getProjectSetup(scope);
    return { ok: true, data: { dsn: dsn.data, setup: setup.data } };
  }

  async getProjectPluginConfig(scope) {
    return {
      ok: true,
      data: {
        projectId: scope.projectId,
        ingestToken: 'clip_tok_e2e_stub_token',
        endpoint: `https://clip.releasekit.example.com/ingest/v1/${scope.projectId}`,
        publicKey: '0123456789abcdef0123456789abcdef',
        dsn: `https://0123456789abcdef0123456789abcdef@clip.releasekit.example.com/${scope.projectId}`,
        envelopeEndpoint: `https://clip.releasekit.example.com/api/${scope.projectId}/envelope/`,
        storeEndpoint: `https://clip.releasekit.example.com/api/${scope.projectId}/store/`,
      },
    };
  }

  async sendTestError(_scope, _engine) {
    return {
      ok: true,
      data: {
        issueId: '00000000-0000-4000-8000-000000000001',
        eventId: '00000000-0000-4000-8000-000000000002',
        externalId: 'e2e-test-error',
        acceptance: 'stored',
      },
    };
  }

  async resymbolicateIssue(_scope, issueId) {
    return { ok: true, data: { issueId, resymbolicated: 0, queued: 0 } };
  }

  async issueSymbolUploadToken(scope) {
    return {
      ok: true,
      data: {
        token: 'clip_sym_e2e_stub_token',
        expiresAt: Date.now() + 3600_000,
        ttlSeconds: 3600,
        commandExample: `SENTRY_AUTH_TOKEN=clip_sym_e2e_stub_token sentry-cli --url https://clip.releasekit.example.com debug-files upload --org ${scope.circleId} --project ${scope.projectId} ./symbols`,
        directUploadEndpoint: `https://clip.releasekit.example.com/api/v1/projects/${scope.projectId}/symbols/dif`,
      },
    };
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/tools/list') {
      requests.push({ host: url.hostname, path: url.pathname });
      if (url.hostname === 'clip.internal') {
        return Response.json({
          tools: [
            {
              name: 'list_projects',
              title: 'List Projects',
              description: 'List Clip projects in a circle',
              inputSchema: { type: 'object', properties: {}, additionalProperties: false },
              readOnly: true,
              destructive: false,
              usageScope: 'circle',
            },
            {
              name: 'update_settings',
              title: 'Update Clip Settings',
              description: 'Update Clip settings in a circle',
              inputSchema: { type: 'object', properties: {}, additionalProperties: false },
              readOnly: false,
              destructive: false,
              usageScope: 'circle',
            },
          ],
        });
      }
      if (url.hostname === 'li1.internal') {
        return Response.json({
          tools: [
            {
              name: 'list_links',
              title: 'List Links',
              description: 'List fixed links in a circle',
              inputSchema: { type: 'object', properties: {}, additionalProperties: false },
              readOnly: true,
              destructive: false,
              usageScope: 'circle',
            },
            {
              name: 'create_link',
              title: 'Create Link',
              description: 'Create a fixed link in a circle',
              inputSchema: { type: 'object', properties: {}, additionalProperties: false },
              readOnly: false,
              destructive: false,
              usageScope: 'circle',
            },
          ],
        });
      }
      if (url.hostname === 'banner.internal') {
        return Response.json({
          tools: [
            {
              name: 'list_works',
              title: 'List Works',
              description: 'List works in a circle',
              inputSchema: { type: 'object', properties: {}, additionalProperties: false },
              readOnly: true,
              destructive: false,
              usageScope: 'circle',
            },
          ],
        });
      }
      return Response.json({ tools: [] });
    }
    const body = await request.json();
    requests.push({ host: url.hostname, path: url.pathname, body });
    if (url.pathname === '/account/deletions') {
      return Response.json({ data: { deleted: true } });
    }
    if (url.pathname === '/work-summary') {
      return Response.json({ data: { works: body.targets.map(target => ({ ...target, summary: { status: 'not-used' } })) } });
    }
    if (url.pathname === '/tools/call') {
      return Response.json({
        data: {
          service: url.hostname,
          tool: body.name,
          permissions: body.authorization?.circles?.[0]?.permissions ?? [],
          circle: body.authorization?.circles?.[0] ?? null,
        },
      });
    }
    return Response.json({ error: { code: 'E2E_UNEXPECTED_SERVICE_CALL', message: `${url.hostname}${url.pathname}` } }, { status: 503 });
  }
}
export default { fetch() { return Response.json(requests); } };
