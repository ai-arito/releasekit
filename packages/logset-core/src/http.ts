export type LogsetErrorStatus = 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 500 | 503;

export class LogsetApiError extends Error {
  constructor(
    public readonly status: LogsetErrorStatus,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "LogsetApiError";
  }
}
