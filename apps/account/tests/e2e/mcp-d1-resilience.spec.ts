import { expect, test } from '@playwright/test';
import { limitClientRegistration } from '../../worker/core/oauth-registration';
import { d1LegacyMcpHandler } from '../../worker/mcp/account-mcp-d1';
import { scheduleMcpUsage } from '../../worker/mcp/usage';
import type { Bindings } from '../../worker/types';
import { ApiError } from '../../worker/core/http';
import { mcpAccessError, toolError } from '../../worker/mcp/errors';

test('MCP reports transient D1 errors as retryable without exposing database details', async () => {
  for (const error of [
    new Error('D1_ERROR: D1 DB is overloaded'),
    new Error('D1_ERROR: internal error'),
    new Error('D1_ERROR: query failed', { cause: new Error('Network connection lost') }),
    new Error('query failed', { cause: new Error('D1_ERROR: Reset because its code was updated') }),
  ]) {
    const response = mcpAccessError(error);
    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.headers.get('Retry-After')).toBe('5');
    expect(await response.json()).toEqual({ error: 'DATABASE_OVERLOADED' });
    expect(toolError(error)).toEqual({
      isError: true,
      content: [{ type: 'text', text: JSON.stringify({
        code: 'DATABASE_OVERLOADED', message: '現在アクセスが集中しています。しばらくしてからもう一度お試しください。',
      }) }],
    });
  }
});

test('MCP rethrows unexpected access failures and masks them in tool results', () => {
  for (const error of [
    new Error('D1_ERROR: UNIQUE constraint failed: users.email'),
    new Error('D1_ERROR: FOREIGN KEY constraint failed'),
    new Error('Network connection lost'),
  ]) {
    expect(() => mcpAccessError(error)).toThrow(error);
    expect(toolError(error)).toEqual({
      isError: true,
      content: [{ type: 'text', text: JSON.stringify({ code: 'INTERNAL_ERROR', message: '処理中に問題が発生しました。' }) }],
    });
  }
});

test('MCP preserves explicit API errors', async () => {
  const error = new ApiError(401, 'ACCOUNT_INACTIVE', 'このアカウントは利用できません。');
  const response = mcpAccessError(error);
  expect(response.status).toBe(401);
  expect(response.headers.get('Retry-After')).toBeNull();
  expect(await response.json()).toEqual({ error: error.code });
  expect(toolError(error)).toEqual({
    isError: true,
    content: [{ type: 'text', text: JSON.stringify({ code: error.code, message: error.message }) }],
  });
});

function failingBindings(error: Error): Bindings {
  const limiter = { limit: async () => ({ success: true }) };
  return {
    DB: { withSession() { return this; }, prepare() { throw error; } },
    OAUTH_REGISTER_IP_LIMITER: limiter,
    OAUTH_REGISTER_GLOBAL_LIMITER: limiter,
    DAILY_OAUTH_REGISTER_LIMIT: '10',
  } as unknown as Bindings;
}

function register(error: Error) {
  const request = new Request('https://releasekit.app/oauth/register', { method: 'POST' });
  return limitClientRegistration(request, failingBindings(error), 'registration', '/oauth/register');
}

function legacy(error: Error) {
  const props = { userId: 'user', clientId: 'client', scopes: [], circleIds: [] };
  const handle = d1LegacyMcpHandler(failingBindings(error), props, () => { throw new Error('unexpected initialization'); }, () => false);
  return handle(new Request('https://releasekit.app/mcp', { headers: { 'Mcp-Session-Id': 'session' } }));
}

test('OAuth registration and legacy MCP return uncached retryable D1 responses', async () => {
  const error = new Error('D1_ERROR: query failed', { cause: new Error('Network connection lost') });
  const oauth = await register(error);
  const mcp = await legacy(error);
  for (const response of [oauth, mcp]) {
    expect(response?.status).toBe(503);
    expect(response?.headers.get('Retry-After')).toBe('5');
    expect(response?.headers.get('Cache-Control')).toBe('private, no-store');
    expect(response?.headers.get('Cloudflare-CDN-Cache-Control')).toBe('no-store');
  }
  expect(await oauth?.json()).toMatchObject({ error: { code: 'DATABASE_OVERLOADED', requestId: 'registration' } });
  expect(await mcp.json()).toEqual({ error: 'DATABASE_OVERLOADED' });
});

test('registration and legacy MCP preserve existing non-transient errors', async () => {
  const constraint = new Error('D1_ERROR: UNIQUE constraint failed');
  await expect(register(constraint)).rejects.toBe(constraint);
  const limited = await register(new ApiError(429, 'RATE_LIMITED', 'limit'));
  expect(limited?.status).toBe(429);
  for (const [error, code] of [
    [constraint, 'MCP_SESSION_UNAVAILABLE'],
    [new Error('MCP_RETAINED_STORAGE_FULL'), 'MCP_RETAINED_STORAGE_FULL'],
  ] as const) {
    const response = await legacy(error);
    expect(response.status).toBe(503);
    expect(response.headers.get('Retry-After')).toBeNull();
    expect(await response.json()).toEqual({ error: code });
  }
});

test('MCP usage writes settle waitUntil even when the database fails', async () => {
  for (const message of ['D1_ERROR: internal error', 'D1_ERROR: syntax error']) {
    const pending: Promise<unknown>[] = [];
    scheduleMcpUsage({ waitUntil: promise => { pending.push(promise); } }, failingBindings(new Error(message)).DB,
      { userId: 'user', clientId: 'client' });
    expect(pending).toHaveLength(1);
    await expect(pending[0]).resolves.toBeUndefined();
  }
});
