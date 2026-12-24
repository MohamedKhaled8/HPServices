/**
 * Knows which database the site is on, and talks to the Supabase copy.
 *
 * Normal day: Firestore. Every saved change is also sent to the copy in the background.
 * Firestore's daily limit used up: the server confirms it and moves the whole site to the copy.
 * After the reset the server writes the waiting changes to Firestore and moves the site back.
 */
import type { ReadQuery, ReadResult, WriteOp } from './codec.ts';

export type SiteMode = 'off' | 'firebase' | 'supabase';

export interface SiteDatabaseEnv {
  /** Calls a Supabase function; throws RpcError when it answers with an error. */
  rpc: (fn: 'site_read' | 'site_write' | 'site_mode', args: object, keepalive?: boolean) => Promise<any>;
  /** Asks the site's server to check Firestore and switch if needed. Returns the mode after it. */
  server: (action: 'trip' | 'return' | 'finish') => Promise<SiteMode>;
  /** One direct Firestore read. Rejects with code resource-exhausted when the limit is used up. */
  probe: () => Promise<unknown>;
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  online: () => boolean;
  newId: () => string;
  wait: (ms: number) => Promise<void>;
}

export class RpcError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'RpcError';
    this.status = status;
  }
  /** The database understood and said no; sending it again changes nothing. */
  get final(): boolean {
    return this.status >= 400 && this.status < 500 && ![401, 408, 429].includes(this.status);
  }
}

const MODE_KEY = 'site_db_mode';
const QUEUE_KEY = 'site_db_mirror';
const QUEUE_MAX_CHARS = 400_000;
const MODE_MAX_AGE_MS = 12 * 60 * 60_000;
const PROBE_EVERY_MS = 60_000;
const RETURN_EVERY_MS = 5 * 60_000;
const FINISH_EVERY_MS = 10 * 60_000;

export const errorCode = (err: unknown): string => String((err as { code?: unknown } | null)?.code ?? '');

export const isQuotaError = (err: unknown): boolean =>
  errorCode(err).includes('resource-exhausted') || /resource.exhausted|quota exceeded/i.test(String((err as Error | null)?.message ?? ''));

/** Firestore did not answer, which can also be how a used-up limit looks. */
export const isNoAnswerError = (err: unknown): boolean =>
  ['unavailable', 'deadline-exceeded'].some((c) => errorCode(err).includes(c)) || /client is offline/i.test(String((err as Error | null)?.message ?? ''));

interface MirrorItem {
  rid: string;
  ops: WriteOp[];
}

export class SiteDatabase {
  private current: SiteMode = 'firebase';
  /** Without a ready copy the site is exactly as it was. 'unknown' until it first answers. */
  private copy: 'unknown' | 'ready' | 'off' = 'unknown';
  private readonly listeners = new Set<(mode: SiteMode) => void>();
  private lastProbe = -Infinity;
  private lastReturn = -Infinity;
  private lastFinish = -Infinity;
  private checking: Promise<void> | null = null;
  private queue: MirrorItem[] = [];
  private sending = false;
  private readonly env: SiteDatabaseEnv;

  constructor(env: SiteDatabaseEnv) {
    this.env = env;
    try {
      const [mode, at] = (env.storage?.getItem(MODE_KEY) ?? '').split('|');
      if (mode === 'supabase' && Date.now() - Number(at) < MODE_MAX_AGE_MS) this.current = 'supabase';
      this.queue = JSON.parse(env.storage?.getItem(QUEUE_KEY) ?? '[]') as MirrorItem[];
    } catch {
      this.queue = [];
    }
  }

  get onCopy(): boolean {
    return this.current === 'supabase';
  }

  /** Whether the copy holds the whole site and can be read on a normal day too. */
  async copyReady(): Promise<boolean> {
    if (this.copy === 'unknown') await this.refresh();
    return this.copy === 'ready';
  }

  onChange(fn: (mode: SiteMode) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private setMode(mode: SiteMode): void {
    this.copy = mode === 'off' ? 'off' : 'ready';
    if (mode === 'off') this.queue = [];
    const next = mode === 'supabase' ? 'supabase' : 'firebase';
    if (next === this.current) return;
    this.current = next;
    try {
      if (next === 'supabase') this.env.storage?.setItem(MODE_KEY, `supabase|${Date.now()}`);
      else this.env.storage?.removeItem(MODE_KEY);
    } catch {
      /* private browsing: the mode is asked again on the next load */
    }
    [...this.listeners].forEach((fn) => fn(next));
  }

  /** Asks the copy which database the site is on. Costs no Firestore reads. */
  async refresh(): Promise<void> {
    try {
      const mode = (await this.env.rpc('site_mode', {})) as SiteMode;
      this.setMode(mode);
      if (mode === 'off') this.askToFinish();
      void this.flush();
    } catch (err) {
      // The copy answers with an error: stay on, or go back to, Firestore. A lost connection changes nothing.
      if (err instanceof RpcError) this.setMode('off');
    }
  }

  /**
   * Firestore failed or is silent. Moves the site to the copy only when the limit is really used up.
   * Afterwards `onCopy` says where to go.
   */
  suspect(err?: unknown): Promise<void> {
    if (this.onCopy || !this.env.online()) return Promise.resolve();
    this.checking ??= this.check(isQuotaError(err)).finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  private async check(certain: boolean): Promise<void> {
    if (!certain && Date.now() - this.lastProbe < PROBE_EVERY_MS) return;
    this.lastProbe = Date.now();
    await this.refresh();
    if (this.onCopy || this.copy !== 'ready') return;
    if (!certain) {
      const answer = await Promise.race([this.env.probe().then(() => null, (e: unknown) => e), this.env.wait(5000).then(() => null)]);
      if (!isQuotaError(answer)) return;
    }
    try {
      this.setMode(await this.env.server('trip'));
    } catch {
      /* the server is not answering: Firestore's own error is reported */
    }
  }

  async read(queries: ReadQuery[]): Promise<ReadResult[]> {
    const answer = (await this.retry(() => this.env.rpc('site_read', { queries }))) as { mode: SiteMode; results: ReadResult[] };
    this.setMode(answer.mode);
    if (this.onCopy) this.askToReturn();
    return answer.results;
  }

  /** Saves on the copy. False: the site has moved back, save on Firestore instead. */
  async writeLive(ops: WriteOp[]): Promise<boolean> {
    const rid = this.env.newId();
    // The same id on every try, so an answer lost on the way does not save twice.
    const answer = await this.retry(() => this.env.rpc('site_write', { ops, rid, p_kind: 'live' }));
    this.setMode(answer.mode);
    return answer.ok === true;
  }

  private async retry(call: () => Promise<any>): Promise<any> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await call();
      } catch (err) {
        if (attempt >= 3 || (err instanceof RpcError && err.final)) throw err;
        await this.env.wait(400 * 2 ** attempt);
      }
    }
  }

  /** The first copy is not complete yet: any open page asks the server to finish it, in the background. */
  private askToFinish(): void {
    if (Date.now() - this.lastFinish < FINISH_EVERY_MS) return;
    this.lastFinish = Date.now();
    this.env.server('finish').then((mode) => this.setMode(mode), () => undefined);
  }

  private askToReturn(): void {
    if (Date.now() - this.lastReturn < RETURN_EVERY_MS) return;
    this.lastReturn = Date.now();
    this.env.server('return').then((mode) => this.setMode(mode), () => undefined);
  }

  /** Brings the copy up to date with something Firestore has already saved. Never delays the page. */
  mirror(ops: WriteOp[]): void {
    if (this.copy === 'off') return;
    this.queue.push({ rid: this.env.newId(), ops });
    this.saveQueue();
    void this.flush();
  }

  private saveQueue(): void {
    try {
      const text = JSON.stringify(this.queue);
      if (this.queue.length === 0 || text.length > QUEUE_MAX_CHARS) this.env.storage?.removeItem(QUEUE_KEY);
      else this.env.storage?.setItem(QUEUE_KEY, text);
    } catch {
      /* storage full: the daily comparison catches what is missed */
    }
  }

  private async flush(): Promise<void> {
    if (this.sending || this.copy !== 'ready') return;
    this.sending = true;
    try {
      while (this.queue.length > 0) {
        const { rid, ops } = this.queue[0];
        try {
          await this.env.rpc('site_write', { ops, rid, p_kind: 'mirror' }, true);
        } catch (err) {
          if (!(err instanceof RpcError && err.final)) return;
        }
        this.queue.shift();
        this.saveQueue();
      }
    } finally {
      this.sending = false;
    }
  }
}
