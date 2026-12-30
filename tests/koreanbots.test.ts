import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { type KoreanbotsSyncApp, reportKoreanbotsStats, startKoreanbotsSync } from '@/shared/koreanbots.js';

interface RecordedRequest {
  url: string;
  method?: string;
  headers: Record<string, string>;
  body: { servers: number; shards: number };
}

function fakeApp(totalGuilds = 10_500, shardCount = 10): KoreanbotsSyncApp & { guilds: number; shards: number } {
  const state = {
    applicationId: '767371161083314236',
    guilds: totalGuilds,
    shards: shardCount,
    get cache() {
      return { totalGuilds: state.guilds };
    },
    get gateway() {
      return { shardCount: state.shards };
    }
  };
  return state;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

async function advance(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms);
  await flush();
}

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test('does not schedule requests outside production or without a token', async () => {
  let called = 0;
  const fetchImpl = (async () => {
    called++;
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;

  const stopDev = startKoreanbotsSync(fakeApp(), { token: 'secret', nodeEnv: 'development', initialDelayMs: 100, intervalMs: 100, fetchImpl });
  const stopEmpty = startKoreanbotsSync(fakeApp(), { token: '   ', nodeEnv: 'production', initialDelayMs: 100, intervalMs: 100, fetchImpl });
  try {
    await advance(500);
    expect(called).toBe(0);
  } finally {
    stopDev();
    stopEmpty();
  }
});

test('posts server and shard counts after the initial delay and on each interval', async () => {
  const requests: RecordedRequest[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    requests.push({
      url: String(input),
      method: init?.method,
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: JSON.parse(String(init?.body)) as { servers: number; shards: number }
    });
    return new Response(JSON.stringify({ code: 200, version: 2 }), { status: 200 });
  }) as unknown as typeof fetch;

  const app = fakeApp(10_512, 10);
  const stop = startKoreanbotsSync(app, {
    token: 'kb-token',
    nodeEnv: 'production',
    initialDelayMs: 60_000,
    intervalMs: 1_800_000,
    fetchImpl
  });

  try {
    await advance(59_999);
    expect(requests).toHaveLength(0);

    await advance(1);
    expect(requests).toEqual([
      {
        url: 'https://koreanbots.dev/api/v2/bots/767371161083314236/stats',
        method: 'POST',
        headers: { Authorization: 'kb-token', 'Content-Type': 'application/json' },
        body: { servers: 10_512, shards: 10 }
      }
    ]);

    app.guilds = 10_530;
    await advance(1_800_000);
    expect(requests).toHaveLength(2);
    expect(requests[1]?.body).toEqual({ servers: 10_530, shards: 10 });
  } finally {
    stop();
  }

  await advance(1_800_000);
  expect(requests).toHaveLength(2);
});

test('skips posting while guild cache is empty and posts once populated', async () => {
  let called = 0;
  const fetchImpl = (async () => {
    called++;
    return new Response('{}', { status: 200 });
  }) as unknown as typeof fetch;

  const app = fakeApp(0, 10);
  const stop = startKoreanbotsSync(app, {
    token: 'kb-token',
    nodeEnv: 'production',
    initialDelayMs: 1_000,
    intervalMs: 5_000,
    fetchImpl
  });

  try {
    await advance(1_000);
    expect(called).toBe(0);

    app.guilds = 10_500;
    await advance(5_000);
    expect(called).toBe(1);
  } finally {
    stop();
  }
});

test('disables sync permanently on 401 or 403 responses', async () => {
  let called = 0;
  const fetchImpl = (async () => {
    called++;
    return new Response('{}', { status: 401 });
  }) as unknown as typeof fetch;

  const stop = startKoreanbotsSync(fakeApp(), {
    token: 'bad-token',
    nodeEnv: 'production',
    initialDelayMs: 1_000,
    intervalMs: 5_000,
    fetchImpl
  });

  try {
    await advance(1_000);
    expect(called).toBe(1);
    await advance(30_000);
    expect(called).toBe(1);
  } finally {
    stop();
  }
});

test('retries on the next interval after transient failures without overlapping requests', async () => {
  const pending: Array<(res: Response) => void> = [];
  let attempt = 0;
  const fetchImpl = (async () => {
    attempt++;
    if (attempt === 1) return new Response('{}', { status: 429 });
    if (attempt === 2) throw new Error('network down');
    return new Promise<Response>((resolve) => {
      pending.push(resolve);
    });
  }) as unknown as typeof fetch;

  const stop = startKoreanbotsSync(fakeApp(), {
    token: 'kb-token',
    nodeEnv: 'production',
    initialDelayMs: 1_000,
    intervalMs: 5_000,
    fetchImpl
  });

  try {
    await advance(1_000);
    expect(attempt).toBe(1);

    await advance(5_000);
    expect(attempt).toBe(2);

    await advance(5_000);
    expect(attempt).toBe(3);

    // Still in flight, so the next tick must not overlap.
    await advance(5_000);
    expect(attempt).toBe(3);

    pending[0]?.(new Response('{}', { status: 200 }));
    await flush();

    await advance(5_000);
    expect(attempt).toBe(4);
  } finally {
    stop();
  }
});

test('reportKoreanbotsStats returns distinct outcomes', async () => {
  const app = fakeApp(100, 1);
  expect(await reportKoreanbotsStats(fakeApp(0, 1), 'tok', fetch)).toBe('skipped');
  expect(await reportKoreanbotsStats(app, 'tok', (async () => new Response('{}', { status: 200 })) as unknown as typeof fetch)).toBe('ok');
  expect(await reportKoreanbotsStats(app, 'tok', (async () => new Response('{}', { status: 403 })) as unknown as typeof fetch)).toBe('unauthorized');
  expect(await reportKoreanbotsStats(app, 'tok', (async () => new Response('{}', { status: 500 })) as unknown as typeof fetch)).toBe('error');
});
