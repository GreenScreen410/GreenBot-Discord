import { logger } from './logger.js';

const KOREANBOTS_API_BASE = 'https://koreanbots.dev/api/v2';
const INITIAL_DELAY_MS = 60_000;
const SYNC_INTERVAL_MS = 30 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;

export interface KoreanbotsSyncApp {
  readonly applicationId: string;
  readonly cache: { readonly totalGuilds: number };
  readonly gateway: { readonly shardCount: number };
}

export interface KoreanbotsSyncOptions {
  token?: string;
  nodeEnv?: string;
  initialDelayMs?: number;
  intervalMs?: number;
  fetchImpl?: typeof fetch;
}

export type KoreanbotsSyncResult = 'ok' | 'skipped' | 'unauthorized' | 'error';

export async function reportKoreanbotsStats(app: KoreanbotsSyncApp, token: string, fetchImpl: typeof fetch = fetch): Promise<KoreanbotsSyncResult> {
  const servers = app.cache.totalGuilds;
  const shards = app.gateway.shardCount;
  if (servers <= 0 || shards <= 0) return 'skipped';

  try {
    const response = await fetchImpl(`${KOREANBOTS_API_BASE}/bots/${encodeURIComponent(app.applicationId)}/stats`, {
      method: 'POST',
      headers: {
        Authorization: token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ servers, shards }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    });

    if (response.ok) {
      logger.info({ servers, shards }, 'Updated Koreanbots server stats');
      return 'ok';
    }
    if (response.status === 401 || response.status === 403) {
      logger.error({ status: response.status }, 'Koreanbots token rejected; disabling stats sync');
      return 'unauthorized';
    }
    logger.warn({ status: response.status }, 'Failed to update Koreanbots server stats');
    return 'error';
  } catch (error: unknown) {
    logger.warn({ err: error }, 'Failed to update Koreanbots server stats');
    return 'error';
  }
}

/** Periodically posts server and shard counts to Koreanbots in production. */
export function startKoreanbotsSync(app: KoreanbotsSyncApp, options: KoreanbotsSyncOptions = {}): () => void {
  const token = (options.token ?? process.env.KOREANBOTS_TOKEN)?.trim() ?? '';
  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
  if (!token || nodeEnv !== 'production') return () => {};

  const initialDelayMs = options.initialDelayMs ?? INITIAL_DELAY_MS;
  const intervalMs = options.intervalMs ?? SYNC_INTERVAL_MS;
  const fetchImpl = options.fetchImpl ?? fetch;

  let stopped = false;
  let inFlight = false;
  let initialTimer: ReturnType<typeof setTimeout> | undefined;
  let intervalTimer: ReturnType<typeof setInterval> | undefined;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (initialTimer !== undefined) clearTimeout(initialTimer);
    if (intervalTimer !== undefined) clearInterval(intervalTimer);
    initialTimer = undefined;
    intervalTimer = undefined;
  };

  const tick = () => {
    if (stopped || inFlight) return;
    inFlight = true;
    void reportKoreanbotsStats(app, token, fetchImpl)
      .then((result) => {
        if (result === 'unauthorized') stop();
      })
      .finally(() => {
        inFlight = false;
      });
  };

  initialTimer = setTimeout(() => {
    initialTimer = undefined;
    if (stopped) return;
    tick();
    intervalTimer = setInterval(tick, intervalMs);
    intervalTimer.unref();
  }, initialDelayMs);
  initialTimer.unref();

  return stop;
}
