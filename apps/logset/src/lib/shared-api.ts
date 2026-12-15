import type { ZodType } from 'zod';
import { api, ApiClientError } from './api';
export async function sharedApi<T>(path: string, schema: ZodType<T>, init?: RequestInit): Promise<T> {
  const result = schema.safeParse(await api<unknown>(`/shared${path}`, init));
  if (!result.success) throw new ApiClientError(503, 'INVALID_SERVICE_RESPONSE', 'サービスの応答を確認できませんでした。');
  return result.data;
}
