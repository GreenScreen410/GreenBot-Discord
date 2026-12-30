import { afterEach, beforeEach, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { APIUser } from 'discord-api-types/v10';
import ready from '@/events/client/ready.js';
import type { GreenBotApp } from '@/shared/appContext.js';

const originalReadyFile = process.env.GREENBOT_READY_FILE;
let directory: string;
let marker: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'greenbot-ready-'));
  marker = join(directory, 'ready');
  process.env.GREENBOT_READY_FILE = marker;
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
  if (originalReadyFile === undefined) delete process.env.GREENBOT_READY_FILE;
  else process.env.GREENBOT_READY_FILE = originalReadyFile;
});

function fakeApp(nodeManager: EventEmitter) {
  return {
    lavalink: {
      nodeManager,
      init: async () => {}
    }
  } as unknown as GreenBotApp;
}

test('only a Lavalink ready packet marks readiness, and disconnect clears it', async () => {
  const nodeManager = new EventEmitter();
  await ready.execute(fakeApp(nodeManager), { id: '1', username: 'GreenBot' } as APIUser);
  expect(existsSync(marker)).toBe(false);

  nodeManager.emit('raw', {}, { op: 'stats' });
  expect(existsSync(marker)).toBe(false);

  nodeManager.emit('raw', {}, { op: 'ready', resumed: false });
  expect(existsSync(marker)).toBe(true);

  nodeManager.emit('disconnect', {}, { code: 1000 });
  expect(existsSync(marker)).toBe(false);

  nodeManager.emit('raw', {}, { op: 'ready' });
  expect(existsSync(marker)).toBe(true);
});

test('local runs without the marker environment register no Lavalink listeners', async () => {
  delete process.env.GREENBOT_READY_FILE;
  const nodeManager = new EventEmitter();
  await ready.execute(fakeApp(nodeManager), { id: '1', username: 'GreenBot' } as APIUser);
  expect(nodeManager.listenerCount('raw')).toBe(0);
  expect(nodeManager.listenerCount('disconnect')).toBe(0);
});

test('process startup clears a stale readiness marker', () => {
  writeFileSync(marker, 'stale');
  const result = Bun.spawnSync([process.execPath, '--no-env-file', 'src/index.ts'], {
    env: {
      NODE_ENV: 'development',
      GUILD_ID: '',
      CLIENT_ID: '1',
      TOKEN: 'test',
      DATABASE_URL: 'postgres://test:test@127.0.0.1:5432/test',
      SERVER_IP: '127.0.0.1',
      LAVALINK_PASSWORD: 'test',
      LAVALINK_STATE_PATH: join(directory, 'lavalink.json'),
      GREENBOT_READY_FILE: marker
    },
    timeout: 5_000
  });
  expect(result.exitCode).toBe(1);
  expect(result.stdout.toString() + result.stderr.toString()).toContain('GUILD_ID is required');
  expect(existsSync(marker)).toBe(false);
});
