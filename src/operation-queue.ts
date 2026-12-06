import { ForumError } from './errors.js';
interface Entry { run: () => Promise<unknown>; resolve: (value: unknown) => void; reject: (error: unknown) => void; controller: AbortController; timer?: ReturnType<typeof setTimeout>; signal?: AbortSignal; abort?: () => void; settled: boolean }
/** Bounded physical queue. Timed-out active work is quarantined until it actually stops. */
export class OperationQueue {
  private waiting: Entry[] = [];
  private active?: Entry;
  private closed = false;
  private quarantined = false;
  private idleWaiters: (() => void)[] = [];
  constructor(readonly maximum: number, readonly timeoutMs: number) {}
  status() { return { pending: this.waiting.length + Number(!!this.active), queued: this.waiting.length, active: !!this.active, quarantined: this.quarantined, maximum: this.maximum, timeoutMs: this.timeoutMs }; }
  run<T>(task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(new ForumError('SESSION_CLOSED', 'The browser queue has closed.'));
    if (signal?.aborted) return Promise.reject(new ForumError('REQUEST_CANCELLED', 'The browser operation was cancelled.'));
    if (this.quarantined) return Promise.reject(new ForumError('BROWSER_RECOVERY_REQUIRED', 'A cancelled or timed-out browser operation is still draining. Retry after it finishes.'));
    if (this.waiting.length + Number(!!this.active) >= this.maximum) return Promise.reject(new ForumError('CLIENT_BUSY', 'Too many pending browser operations.', { maximum: this.maximum }));
    return new Promise<T>((resolve, reject) => {
      const controller = new AbortController();
      const entry: Entry = { run: () => task(controller.signal), resolve: value => resolve(value as T), reject, controller, signal, settled: false };
      const interrupt = (code: string, message: string) => {
        if (entry.settled) return;
        controller.abort();
        this.finish(entry, new ForumError(code, message));
        if (this.active === entry) {
          this.quarantined = true;
          for (const queued of [...this.waiting]) this.finish(queued, new ForumError('BROWSER_RECOVERY_REQUIRED', 'An interrupted browser operation is still draining. Retry after it finishes.'));
        }
      };
      entry.abort = () => interrupt('REQUEST_CANCELLED', 'The browser operation was cancelled.');
      signal?.addEventListener('abort', entry.abort, { once: true });
      entry.timer = setTimeout(() => interrupt('BROWSER_TIMEOUT', 'The complete browser operation exceeded its deadline, including queue wait.'), this.timeoutMs);
      this.waiting.push(entry);
      this.pump();
    });
  }
  private finish(entry: Entry, error?: unknown, value?: unknown): void {
    if (entry.settled) return;
    entry.settled = true;
    clearTimeout(entry.timer);
    if (entry.abort) entry.signal?.removeEventListener('abort', entry.abort);
    const index = this.waiting.indexOf(entry);
    if (index >= 0) this.waiting.splice(index, 1);
    if (error) entry.reject(error); else entry.resolve(value);
    this.notifyIdle();
  }
  private pump(): void {
    if (this.active || !this.waiting.length || this.closed) return;
    const entry = this.waiting.shift()!;
    this.active = entry;
    void Promise.resolve().then(() => { if (entry.controller.signal.aborted) throw new ForumError('REQUEST_CANCELLED', 'The browser operation was cancelled.'); return entry.run(); }).then(value => this.finish(entry, undefined, value), error => this.finish(entry, error)).finally(() => {
      this.active = undefined;
      this.quarantined = false;
      this.pump();
      this.notifyIdle();
    });
  }
  idle(): Promise<void> { return !this.active && !this.waiting.length ? Promise.resolve() : new Promise(resolve => this.idleWaiters.push(resolve)); }
  private notifyIdle(): void { if (!this.active && !this.waiting.length) for (const resolve of this.idleWaiters.splice(0)) resolve(); }
  close(): void {
    this.closed = true;
    for (const entry of [...this.waiting, ...(this.active ? [this.active] : [])]) { entry.controller.abort(); this.finish(entry, new ForumError('SESSION_CLOSED', 'The browser queue has closed.')); }
  }
}
