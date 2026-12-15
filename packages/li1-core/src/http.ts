export type Li1ApiErrorStatus = 400 | 401 | 403 | 404 | 409 | 410 | 413 | 422 | 429 | 500 | 503;

export class Li1ApiError extends Error {
  constructor(
    public readonly status: Li1ApiErrorStatus,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
    public readonly retryAfter?: string,
  ) {
    super(message);
    this.name = "Li1ApiError";
  }
}
