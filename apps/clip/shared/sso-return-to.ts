export const SSO_RETURN_TO_MAX_LENGTH = 2_048;

export class InvalidReturnToError extends Error {
  readonly code = "INVALID_RETURN_TO";
  constructor() {
    super("ログイン後の移動先を確認してください。");
  }
}

function isAllowedAppPath(path: string): boolean {
  return path === "/app" || path.startsWith("/app/");
}

function reject(): never {
  throw new InvalidReturnToError();
}

function rejectEncodedControlOrBackslash(value: string): void {
  try {
    if (/[\\\x00-\x1f\x7f-\x9f]/u.test(decodeURIComponent(value))) reject();
  } catch {
    reject();
  }
  let unwrapped = value;
  for (;;) {
    if (/%(?:0[0-9a-f]|1[0-9a-f]|7f|5c|c2%(?:8|9)[0-9a-f])/iu.test(unwrapped)) reject();
    const next = unwrapped.replace(/%25/giu, "%");
    if (next === unwrapped) break;
    unwrapped = next;
  }
}

function rejectEncodedPathSeparators(rawPath: string): void {
  if (/%(?:2f|5c|25)/iu.test(rawPath)) reject();
}

export function safeReturnTo(value: string | undefined, origin: string): string {
  if (value === undefined) return "/app";
  if (
    !value.startsWith("/")
    || value.startsWith("//")
    || value.length > SSO_RETURN_TO_MAX_LENGTH
    || /[\\\x00-\x20\x7f-\x9f]/u.test(value)
  ) {
    reject();
  }

  rejectEncodedControlOrBackslash(value);

  const rawPath = value.split(/[?#]/u, 1)[0]!;
  if (!isAllowedAppPath(rawPath)) reject();
  rejectEncodedPathSeparators(rawPath);

  let target: URL;
  try {
    target = new URL(value, origin);
  } catch {
    reject();
  }
  if (target.origin !== new URL(origin).origin || !isAllowedAppPath(target.pathname)) reject();
  const decodedPath = decodeURIComponent(target.pathname);
  const normalized = new URL(decodedPath, origin);
  if (normalized.origin !== target.origin || !isAllowedAppPath(normalized.pathname)) reject();

  const result = `${target.pathname}${target.search}${target.hash}`;
  if (result.length > SSO_RETURN_TO_MAX_LENGTH) reject();
  return result;
}
