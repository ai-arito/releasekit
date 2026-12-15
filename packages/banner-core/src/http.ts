export type BannerApiStatus =
  | 400
  | 401
  | 403
  | 404
  | 409
  | 413
  | 422
  | 429
  | 500
  | 503;

export class BannerApiError extends Error {
  constructor(
    public readonly status: BannerApiStatus,
    public readonly code: string,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "BannerApiError";
  }
}
