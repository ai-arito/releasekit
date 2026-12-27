import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { Hono } from 'hono';
import { buildSync } from 'esbuild';
import { core, root } from '../edge-pbt.mjs';

function loadWorker(service, captured) {
  const entries = { account: 'core/http.ts', clip: 'routes/browser.ts' };
  const entry = root + 'apps/' + service + '/worker/' + (entries[service] ?? 'index.ts');
  const { outputFiles } = buildSync({
    entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs',
    loader: { '.css': 'empty' }, define: { 'import.meta.env.DEV': 'false' },
    external: ['cloudflare:workers', '@sentry/cloudflare'],
  });
  const require = createRequire(entry);
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', outputFiles[0].text)(mod, mod.exports, id => {
    if (id === 'cloudflare:workers') return { WorkerEntrypoint: class {} };
    if (id === '@sentry/cloudflare') return {
      withSentry: (_, handler) => handler,
      captureException: error => captured.push(error),
    };
    return require(id);
  });
  return mod.exports;
}

for (const service of ['account', 'li1', 'banner', 'clip']) {
  test(service + ' retries transient D1 failures without reporting them to Sentry', async () => {
    const captured = [];
    const worker = loadWorker(service, captured);
    async function request(error) {
      const env = { SHORT_ORIGIN: 'https://short.example', ASSETS: { async fetch() { throw error; } } };
      const req = new Request('https://example.com/missing');
      if (service === 'account') {
        const app = new Hono();
        app.onError((err, c) => worker.errorResponse(c, err));
        app.get('/missing', () => { throw error; });
        return app.fetch(req);
      }
      if (service === 'clip') return worker.domainBrowser.fetch(req, env);
      return Object.assign(new worker.default(), { env }).fetch(req);
    }

    const response = await request(new Error('D1_ERROR: query failed', { cause: new Error('internal error') }));
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Retry-After'), '5');
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(response.headers.get('Cloudflare-CDN-Cache-Control'), 'no-store');
    assert.equal((await response.json()).error.code, 'DATABASE_OVERLOADED');
    assert.equal(captured.length, 0);

    const constraint = new Error('D1_ERROR: UNIQUE constraint failed');
    const failure = await request(constraint);
    assert.equal(failure.status, 500);
    assert.equal(failure.headers.get('Retry-After'), null);
    assert.equal((await failure.json()).error.code, 'INTERNAL_ERROR');
    assert.deepEqual(captured, [constraint]);
  });
}

const { retryTransientD1Read } = core('brand/src/d1');
const { ApiError } = core('../apps/account/worker/core/http');
const { authenticateIntegrationAccessToken } = core('../apps/account/worker/core/integration-access');
const overload = () => new Error('D1_ERROR: D1 DB is overloaded. Requests queued for too long.');

test('D1 reads recover with bounded exponential jitter', async () => {
  for (const [failures, random, expected] of [[1, -1, [50]], [2, 0.5, [75, 150]], [2, 2, [100, 200]]]) {
    const delays = [];
    let calls = 0;
    const value = await retryTransientD1Read(async () => {
      if (++calls <= failures) throw overload();
      return 'ok';
    }, { random: () => random, sleep: async ms => { delays.push(ms); } });
    assert.equal(value, 'ok');
    assert.equal(calls, failures + 1);
    assert.deepEqual(delays, expected);
  }
});

test('D1 reads clamp retries and propagate the final error unchanged', async () => {
  for (const [maxRetries, retries] of [[undefined, 2], [0, 0], [-1, 0], [100, 5]]) {
    const errors = [];
    const delays = [];
    await assert.rejects(retryTransientD1Read(async () => {
      const error = overload();
      errors.push(error);
      throw error;
    }, { maxRetries, baseDelayMs: 120, maxDelayMs: 180, random: () => 1,
      sleep: async ms => { delays.push(ms); } }), error => error === errors.at(-1));
    assert.equal(errors.length, retries + 1);
    assert.deepEqual(delays, [120, 180, 180, 180, 180].slice(0, retries));
  }
});

test('D1 reads immediately propagate permanent failures', async () => {
  for (const error of [new Error('D1_ERROR: SQLITE_CONSTRAINT'), new ApiError(401, 'INVALID_CLIENT', 'invalid'), new Error('internal error')]) {
    let calls = 0;
    await assert.rejects(retryTransientD1Read(async () => {
      calls++;
      throw error;
    }, { sleep: async () => assert.fail('unexpected retry delay') }), failure => failure === error);
    assert.equal(calls, 1);
  }
});

test('integration bearer authentication recovers once and surfaces persistent D1 overload', async () => {
  for (const failures of [1, 3]) {
    let calls = 0;
    const errors = Array.from({ length: failures }, overload);
    const DB = { prepare: () => ({ bind: () => ({
      async first() {
        if (++calls <= failures) throw errors[calls - 1];
        return {
          id: 'integration', circle_id: 'circle', status: 'active', external_integrations_enabled: 1,
          token_revoked_at: null, token_expires_at: Number.MAX_SAFE_INTEGER, grant_id: null,
          user_id: null, refresh_family_id: null, configured_permissions_json: '[]', configured_works_json: '["work"]',
        };
      },
    }) }) };
    const result = authenticateIntegrationAccessToken({ DB }, 'test-token');
    if (failures === 3) {
      await assert.rejects(result, error => error === errors[2]);
      assert.equal(calls, 3);
    } else {
      const actor = await result;
      assert.equal(actor.integrationId, 'integration');
      assert.deepEqual(actor.allowedWorkIds, ['work']);
      assert.equal(calls, 2);
    }
  }
});
