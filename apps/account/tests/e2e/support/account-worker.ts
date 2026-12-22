import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

export function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

export function readBuiltVars(): Record<string, string> {
  const builtConfig = JSON.parse(
    readFileSync(path.resolve('dist/releasekit_account/wrangler.json'), 'utf8'),
  ) as { vars: Record<string, string> };
  return builtConfig.vars;
}
