import { AsyncLocalStorage } from 'node:async_hooks';
/** Per-MCP-call cancellation, never shared with another caller. */
export const requestSignal = new AsyncLocalStorage<AbortSignal | undefined>();
