export class ForumError extends Error {
  constructor(public readonly code: string, message: string, public readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ForumError';
  }
}

export function errorResult(error: unknown): { code: string; message: string; details?: Record<string, unknown> } {
  if (error instanceof ForumError) return { code: error.code, message: error.message, details: error.details };
  if (error instanceof Error && 'code' in error) return { code: String(error.code), message: error.message };
  return { code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : 'Unknown error' };
}
