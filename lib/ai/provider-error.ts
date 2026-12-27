export class ProviderError extends Error {
  constructor(public readonly provider: string, public readonly code: string, message: string, public readonly status = 503, public readonly details: { upstreamStatus?: number; retryAfterMs?: number; rateLimitHeaders?: Record<string, string>; attempts?: number } = {}) {
    super(message);
    this.name = "ProviderError";
  }
}
