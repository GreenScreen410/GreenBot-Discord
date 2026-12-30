import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LavalinkPlayer, Track } from 'lavalink-client';
import play from '@/commands/music/play.js';
import skip from '@/commands/music/skip.js';
import stop from '@/commands/music/stop.js';
import type { CommandContext } from '@/core/index.js';
import type { GreenBotApp } from '@/shared/appContext.js';
import {
  beginPendingPlay,
  createLavalink,
  destroyEmptyPlayer,
  endPendingPlay,
  isGuildStopping,
  saveLavalinkState,
  startQueuedPlayback
} from '@/shared/lavalink.js';
import { logger } from '@/shared/logger.js';
import { VoiceStateStore } from '@/shared/voiceStates.js';
import { createTestApp } from './app.js';

const envKeys = ['LAVALINK_STATE_PATH', 'SERVER_IP', 'LAVALINK_PASSWORD'];
const originalEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'greenbot-lavalink-'));
  process.env.LAVALINK_STATE_PATH = join(directory, 'session.json');
  process.env.SERVER_IP = '127.0.0.1';
  process.env.LAVALINK_PASSWORD = 'test';
});

afterEach(() => {
  jest.useRealTimers();
  rmSync(directory, { recursive: true, force: true });
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function setup() {
  const app = createTestApp() as GreenBotApp;
  Object.defineProperty(app, 'user', { value: { id: '1' } });
  app.gateway.sendToGuildShard = async () => {};
  app.voiceStates = new VoiceStateStore();
  const manager = createLavalink(app);
  app.lavalink = manager;
  const node = manager.nodeManager.nodes.values().next().value;
  if (!node) throw new Error('Expected a Lavalink node');
  return { app, manager, node };
}

function track(title: string): Track {
  return {
    encoded: title,
    info: {
      title,
      identifier: title,
      author: 'author',
      duration: 60000,
      sourceName: 'youtube',
      artworkUrl: null,
      uri: '',
      isSeekable: true,
      isStream: false,
      isrc: null
    },
    pluginInfo: {}
  };
}

function remoteTrack(title: string) {
  const { duration, ...info } = track(title).info;
  return { encoded: title, info: { ...info, length: duration }, pluginInfo: {} };
}

type Setup = ReturnType<typeof setup>;
type SearchResultValue = Awaited<ReturnType<Setup['node']['search']>>;

function searchResult(tracks: Track[]): SearchResultValue {
  return { loadType: 'search', tracks, playlist: null, pluginInfo: {}, exception: null } as SearchResultValue;
}

function playlistResult(tracks: Track[]): SearchResultValue {
  return {
    loadType: 'playlist',
    tracks,
    playlist: { name: 'list', title: 'list', uri: '', duration: tracks.length * 60000, selectedTrack: null },
    pluginInfo: {},
    exception: null
  } as SearchResultValue;
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100 && !condition(); attempt++) await Bun.sleep(0);
  expect(condition()).toBe(true);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function connectNode(node: Setup['node'], sessionId = 'session') {
  Object.defineProperty(node, 'connected', { configurable: true, value: true });
  node.sessionId = sessionId;
}

function playerUpdate(manager: Setup['manager'], node: Setup['node'], guildId = '2') {
  manager.nodeManager.emit('raw', node, {
    op: 'playerUpdate',
    guildId,
    state: { connected: true, position: 0, time: Date.now(), ping: 0 }
  });
}

function startFakeClock() {
  jest.useFakeTimers();
  jest.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
}

function advance(ms: number) {
  jest.advanceTimersByTime(ms);
}

const remotePlayer: LavalinkPlayer = {
  guildId: '2',
  volume: 75,
  filters: {},
  paused: false,
  voice: { endpoint: 'local', token: 'test', sessionId: 'voice' },
  state: { connected: true, position: 42, time: Date.now(), ping: 0 }
};

function resumedRemote(guildId: string, title: string) {
  return { ...remotePlayer, guildId, voice: { ...remotePlayer.voice, channelId: '3' }, track: remoteTrack(title) };
}

const repeatCases = [
  { mode: 'track', current: 'ended', tracks: ['next'] },
  { mode: 'queue', current: 'next', tracks: ['ended'] },
  { mode: 'off', current: 'next', tracks: [] }
] as const;

function seedRepeatPlayer({ manager, node }: Setup, mode: (typeof repeatCases)[number]['mode']) {
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.repeatMode = mode;
  player.queue.current = track('ended');
  player.queue.tracks.push(track('next'));
  return player;
}

async function resumeWithDuplicate(manager: Setup['manager'], node: Setup['node']) {
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  const resume = () => manager.nodeManager.emit('resumed', node, { op: 'ready', sessionId: 'session', resumed: true }, [remotePlayer]);
  resume();
  resume();
  await Bun.sleep(0);
  resume();
  await Bun.sleep(0);
  return update;
}

function command(app: GreenBotApp, query: string) {
  return {
    app,
    lavalink: app.lavalink,
    guildId: '2',
    channelId: '6',
    user: { id: query, username: query },
    options: { query },
    t: (key: string) => key,
    deferReply: async () => {},
    editReply: async () => {}
  } as unknown as CommandContext;
}

test('resuming is enabled on the new session after the raw ready event', async () => {
  const { manager, node } = setup();
  const sessions: (string | null | undefined)[] = [];
  node.updateSession = async () => {
    sessions.push(node.sessionId);
    return null;
  };
  node.sessionId = 'expired';
  manager.nodeManager.emit('raw', node, { op: 'ready', sessionId: 'current', resumed: false });
  node.sessionId = 'current';
  await Promise.resolve();
  expect(sessions).toEqual(['current']);
  expect(node.options.sessionId).toBe('current');
});

test('restarting restores a pending track once, including its resolve method', async () => {
  const first = setup();
  first.node.sessionId = 'session';
  const player = first.manager.createPlayer({ guildId: '2', voiceChannelId: '3', node: first.node });
  player.queue.tracks.push(first.manager.utils.buildUnresolvedTrack({ title: 'pending' }, { id: '4' }));
  saveLavalinkState(first.manager);

  const { manager, node } = setup();
  expect(node.options.sessionId).toBe('session');
  const resume = () => manager.nodeManager.emit('resumed', node, { op: 'ready', sessionId: 'session', resumed: true }, [{ ...remotePlayer, paused: true }]);
  resume();
  await Promise.resolve();
  resume();
  const restored = manager.getPlayer('2');
  expect(restored?.position).toBe(42);
  expect(restored?.voiceChannelId).toBe('3');
  expect(restored?.queue.tracks).toHaveLength(1);
  const pending = restored?.queue.tracks[0];
  expect(pending && manager.utils.isUnresolvedTrack(pending)).toBe(true);
  expect(pending && typeof (pending as { resolve?: unknown }).resolve).toBe('function');
});

test('a track that ended during restart advances to the next queued track', async () => {
  const first = setup();
  first.node.sessionId = 'session';
  const player = first.manager.createPlayer({ guildId: '2', voiceChannelId: '3', node: first.node });
  player.queue.tracks.push(track('next'));
  saveLavalinkState(first.manager);

  const { manager, node } = setup();
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  manager.nodeManager.emit('resumed', node, { op: 'ready', sessionId: 'session', resumed: true }, [remotePlayer]);
  await Bun.sleep(0);
  expect(update).toHaveBeenCalledTimes(1);
  expect(update.mock.calls[0][0]).toMatchObject({ noReplace: true, playerOptions: { track: { encoded: 'next' } } });
  expect(manager.getPlayer('2')?.queue.tracks).toHaveLength(0);
});

test('an active resumed track keeps playing without replacing it or advancing the queue', async () => {
  const { manager, node } = setup();
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.queue.tracks.push(track('next'));
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  const { duration, ...info } = track('active').info;
  const current = { encoded: 'active', info: { ...info, length: duration }, pluginInfo: {} };
  manager.nodeManager.emit('resumed', node, { op: 'ready', sessionId: 'session', resumed: true }, [{ ...remotePlayer, track: current }]);
  await Bun.sleep(0);
  expect(player.queue.current?.info.title).toBe('active');
  expect(player.queue.tracks[0].info.title).toBe('next');
  expect(update).not.toHaveBeenCalled();
});

for (const scenario of ['restart', 'reconnect'] as const) {
  for (const { mode, current, tracks } of repeatCases) {
    test(`${scenario === 'restart' ? 'restarting' : 'reconnecting'} during ${mode} repeat preserves queue semantics`, async () => {
      let state: Setup;
      if (scenario === 'restart') {
        const first = setup();
        first.node.sessionId = 'session';
        seedRepeatPlayer(first, mode);
        saveLavalinkState(first.manager);
        state = setup();
      } else {
        state = setup();
        seedRepeatPlayer(state, mode);
      }
      const update = await resumeWithDuplicate(state.manager, state.node);
      const restored = state.manager.getPlayer('2');
      expect(update).toHaveBeenCalledTimes(1);
      expect(update.mock.calls[0][0]).toMatchObject({ noReplace: true, playerOptions: { track: { encoded: current } } });
      expect(restored?.queue.current?.info.title).toBe(current);
      expect(restored?.queue.tracks.map((t) => t.info.title)).toEqual([...tracks]);
    });
  }
}

test('a duplicate resume with a changed state time is ignored until the next raw ready', async () => {
  const state = setup();
  const { manager, node } = state;
  node.updateSession = async () => null;
  node.sessionId = 'session';
  const player = seedRepeatPlayer(state, 'queue');
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  const ready = { op: 'ready' as const, sessionId: 'session', resumed: true as const };
  const resume = (time: number) => manager.nodeManager.emit('resumed', node, ready, [{ ...remotePlayer, state: { ...remotePlayer.state, time } }]);

  resume(remotePlayer.state.time);
  await Bun.sleep(0);
  expect(update).toHaveBeenCalledTimes(1);
  expect(player.queue.current?.info.title).toBe('next');
  expect(player.queue.tracks.map((t) => t.info.title)).toEqual(['ended']);

  resume(remotePlayer.state.time + 5);
  await Bun.sleep(0);
  expect(update).toHaveBeenCalledTimes(1);
  expect(player.queue.current?.info.title).toBe('next');
  expect(player.queue.tracks.map((t) => t.info.title)).toEqual(['ended']);

  manager.nodeManager.emit('raw', node, ready);
  await Bun.sleep(0);
  resume(remotePlayer.state.time + 10);
  await Bun.sleep(0);
  expect(update).toHaveBeenCalledTimes(2);
  expect(update.mock.calls[1][0]).toMatchObject({ noReplace: true, playerOptions: { track: { encoded: 'ended' } } });
  expect(player.queue.current?.info.title).toBe('ended');
  expect(player.queue.tracks.map((t) => t.info.title)).toEqual(['next']);
});

test('an active resumed track is not replaced by repeat handling', async () => {
  const { manager, node } = setup();
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.repeatMode = 'queue';
  player.queue.current = track('old');
  player.queue.tracks.push(track('next'));
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  manager.nodeManager.emit('resumed', node, { op: 'ready', sessionId: 'session', resumed: true }, [{ ...remotePlayer, track: remoteTrack('active') }]);
  await Bun.sleep(0);
  expect(player.queue.current?.info.title).toBe('active');
  expect(player.queue.tracks.map((t) => t.info.title)).toEqual(['next']);
  expect(update).not.toHaveBeenCalled();
});

test('a paused resumed player is restored without starting playback', async () => {
  const { manager, node } = setup();
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.repeatMode = 'queue';
  player.queue.current = track('old');
  player.queue.tracks.push(track('next'));
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  manager.nodeManager.emit('resumed', node, { op: 'ready', sessionId: 'session', resumed: true }, [
    { ...remotePlayer, paused: true, track: remoteTrack('active') }
  ]);
  await Bun.sleep(0);
  expect(player.paused).toBe(true);
  expect(player.queue.current?.info.title).toBe('active');
  expect(player.queue.tracks.map((t) => t.info.title)).toEqual(['next']);
  expect(update).not.toHaveBeenCalled();
});

test('old snapshots without a persisted current track advance without crashing', async () => {
  const statePath = process.env.LAVALINK_STATE_PATH;
  if (!statePath) throw new Error('Expected LAVALINK_STATE_PATH');
  writeFileSync(
    statePath,
    JSON.stringify({
      sessionId: 'session',
      players: { '2': { voiceChannelId: '3', repeatMode: 'track', tracks: [track('next')], previous: [] } }
    }),
    'utf8'
  );
  const { manager, node } = setup();
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  manager.nodeManager.emit('resumed', node, { op: 'ready', sessionId: 'session', resumed: true }, [remotePlayer]);
  await Bun.sleep(0);
  expect(update).toHaveBeenCalledTimes(1);
  expect(update.mock.calls[0][0]).toMatchObject({ noReplace: true, playerOptions: { track: { encoded: 'next' } } });
  expect(manager.getPlayer('2')?.queue.current?.info.title).toBe('next');
});

test('an exhausted off-mode queue on reconnect cleans up the idle player', async () => {
  const { manager, node } = setup();
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.queue.current = track('ended');
  const destroy = spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  manager.nodeManager.emit('resumed', node, { op: 'ready', sessionId: 'session', resumed: true }, [remotePlayer]);
  await Bun.sleep(0);
  expect(manager.getPlayer('2')).toBeUndefined();
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(update).not.toHaveBeenCalled();
});

test('an expired session removes old players without deleting on the new node session', async () => {
  const { manager, node } = setup();
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.connected = true;
  player.queue.current = track('expired');
  const destroy = spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
  node.updateSession = async () => null;
  node.sessionId = 'expired';
  manager.nodeManager.emit('raw', node, { op: 'ready', sessionId: 'fresh', resumed: false });
  node.sessionId = 'fresh';
  await Bun.sleep(0);
  expect(manager.getPlayer('2')).toBeUndefined();
  expect(destroy).not.toHaveBeenCalled();
});

test('two concurrent play commands join and start once, leaving the second track queued', async () => {
  const { app, manager, node } = setup();
  const join = spyOn(app.gateway, 'sendToGuildShard');
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  manager.nodeManager.leastUsedNodes = () => [node];
  app.voiceStates.getChannelId = () => '3';
  node.search = async (query) => ({
    loadType: 'search',
    tracks: [track(typeof query === 'string' ? query : query.query)],
    playlist: null,
    pluginInfo: {},
    exception: null
  });
  await Promise.all([play.execute(command(app, 'first')), play.execute(command(app, 'second'))]);
  // The first request has returned but the TrackStart event has not yet arrived.
  await play.execute(command(app, 'third'));
  expect(join).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledTimes(1);
  expect(manager.getPlayer('2')?.queue.current?.info.title).toBe('first');
  expect(manager.getPlayer('2')?.queue.tracks.map((t) => t.info.title)).toEqual(['second', 'third']);
});

test('a rejected play request allows the same track to be retried', async () => {
  const { manager, node } = setup();
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.queue.tracks.push(track('first'));
  spyOn(node, 'updatePlayer').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(remotePlayer);
  await expect(startQueuedPlayback(player)).rejects.toThrow('offline');
  await startQueuedPlayback(player);
  expect(player.queue.current?.info.title).toBe('first');
  expect(player.queue.tracks).toHaveLength(0);
});

test('leaving voice while searching cancels playback before joining', async () => {
  const { app, manager, node } = setup();
  manager.nodeManager.leastUsedNodes = () => [node];
  app.voiceStates.getChannelId = () => '3';
  node.search = async () => {
    app.voiceStates.getChannelId = () => undefined;
    return { loadType: 'search', tracks: [track('first')], playlist: null, pluginInfo: {}, exception: null };
  };
  const ctx = Object.assign(command(app, 'first'), { error: { pleaseJoinVoiceChannel: async () => 'left' } });
  expect(await play.execute(ctx)).toBe('left');
  expect(manager.players.size).toBe(0);
});

test('skip only reports success after Lavalink accepts the request', async () => {
  const { app, manager, node } = setup();
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.queue.current = track('first');
  player.queue.tracks.push(track('next'));
  const ctx = command(app, 'first');
  const reply = spyOn(ctx, 'editReply');
  spyOn(player, 'skip').mockRejectedValue(new Error('offline'));
  await expect(skip.execute(ctx)).rejects.toThrow('offline');
  expect(reply).not.toHaveBeenCalled();
});

test('stop cancels pending searches in its guild without a player and allows fresh searches', async () => {
  const { app, manager, node } = setup();
  const join = spyOn(app.gateway, 'sendToGuildShard');
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  manager.nodeManager.leastUsedNodes = () => [node];
  app.voiceStates.getChannelId = () => '3';
  const searches: ((result: SearchResultValue) => void)[] = [];
  node.search = () => new Promise((resolve) => searches.push(resolve));

  const first = command(app, 'first');
  const second = command(app, 'second');
  const firstReply = spyOn(first, 'editReply');
  const secondReply = spyOn(second, 'editReply');
  const firstPlay = play.execute(first);
  const secondPlay = play.execute(second);
  await waitFor(() => searches.length === 2);

  const stopCtx = command(app, 'stopper');
  const stopReply = spyOn(stopCtx, 'editReply');
  await stop.execute(stopCtx);
  expect(stopReply).toHaveBeenCalledTimes(1);
  expect(manager.players.size).toBe(0);

  for (const resolve of searches) resolve(searchResult([track('cancelled')]));
  await Promise.all([firstPlay, secondPlay]);
  expect(firstReply).toHaveBeenCalledWith({ content: '음악 검색이 취소되었습니다.' });
  expect(secondReply).toHaveBeenCalledWith({ content: '음악 검색이 취소되었습니다.' });
  expect(update).not.toHaveBeenCalled();
  expect(join).not.toHaveBeenCalled();

  node.search = async (query) => searchResult([track(typeof query === 'string' ? query : query.query)]);
  await play.execute(command(app, 'fresh'));
  expect(manager.getPlayer('2')?.queue.current?.info.title).toBe('fresh');
  expect(join).toHaveBeenCalledTimes(1);
});

test('an outside user cannot cancel an initial search', async () => {
  const { app, manager, node } = setup();
  spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  manager.nodeManager.leastUsedNodes = () => [node];
  app.voiceStates.getChannelId = (_guildId, userId) => (userId === 'outsider' ? '4' : '3');
  let resolveSearch: ((result: SearchResultValue) => void) | undefined;
  let searchStarted = false;
  node.search = () =>
    new Promise((resolve) => {
      searchStarted = true;
      resolveSearch = resolve;
    });

  const playCtx = command(app, 'searcher');
  const playReply = spyOn(playCtx, 'editReply');
  const pendingPlay = play.execute(playCtx);
  await waitFor(() => searchStarted);
  const stopCtx = Object.assign(command(app, 'outsider'), {
    error: { pleaseJoinSameVoiceChannel: async () => 'same-channel-only' }
  });
  expect(await stop.execute(stopCtx)).toBe('same-channel-only');

  resolveSearch?.(searchResult([track('found')]));
  await pendingPlay;
  expect(manager.getPlayer('2')?.queue.current?.info.title).toBe('found');
  expect(playReply).toHaveBeenCalledTimes(1);
});

test('retrying a failed play request does not duplicate the track but still allows intentional duplicates', async () => {
  const { app, manager, node } = setup();
  manager.nodeManager.leastUsedNodes = () => [node];
  app.voiceStates.getChannelId = () => '3';
  node.search = async (query) => searchResult([track(typeof query === 'string' ? query : query.query)]);
  spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
  const update = spyOn(node, 'updatePlayer').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(remotePlayer);

  await expect(play.execute(command(app, 'same'))).rejects.toThrow('offline');
  expect(manager.players.size).toBe(0);
  await play.execute(command(app, 'same'));
  expect(manager.getPlayer('2')?.queue.current?.info.title).toBe('same');
  expect(manager.getPlayer('2')?.queue.tracks).toHaveLength(0);
  expect(update).toHaveBeenCalledTimes(2);

  await play.execute(command(app, 'same'));
  expect(manager.getPlayer('2')?.queue.tracks.map((item) => item.info.title)).toEqual(['same']);
});

test('retrying a failed playlist play removes every track from the failed addition', async () => {
  const { app, manager, node } = setup();
  manager.nodeManager.leastUsedNodes = () => [node];
  app.voiceStates.getChannelId = () => '3';
  node.search = async () => playlistResult([track('one'), track('two')]);
  spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
  spyOn(node, 'updatePlayer').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(remotePlayer);

  await expect(play.execute(command(app, 'list'))).rejects.toThrow('offline');
  expect(manager.players.size).toBe(0);
  await play.execute(command(app, 'list'));
  expect(manager.getPlayer('2')?.queue.current?.info.title).toBe('one');
  expect(manager.getPlayer('2')?.queue.tracks.map((item) => item.info.title)).toEqual(['two']);
});

test('stop rejects users outside the player channel while the bot channel is unreported', async () => {
  const { app, manager, node } = setup();
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.queue.current = track('current');
  const destroy = spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
  app.voiceStates.getChannelId = (_guildId, userId) => {
    if (userId === '1' || userId === 'no-channel') return undefined;
    return userId === 'outsider' ? '4' : '3';
  };
  const rejected = async (userId: string) => {
    const ctx = Object.assign(command(app, userId), {
      error: { pleaseJoinSameVoiceChannel: async () => 'same-channel-only' }
    });
    return stop.execute(ctx);
  };

  expect(await rejected('outsider')).toBe('same-channel-only');
  expect(await rejected('no-channel')).toBe('same-channel-only');
  expect(destroy).not.toHaveBeenCalled();
  expect(manager.getPlayer('2')).toBe(player);

  await stop.execute(command(app, 'same'));
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(manager.getPlayer('2')).toBeUndefined();
});

test('stop blocks new play in its guild while deferring and releases the block on finally', async () => {
  const { app, manager, node } = setup();
  app.voiceStates.getChannelId = () => '3';
  manager.nodeManager.leastUsedNodes = () => [node];
  node.search = async (query) => searchResult([track(typeof query === 'string' ? query : query.query)]);
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.queue.current = track('old');
  spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
  const update = spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);

  let releaseDefer: (() => void) | undefined;
  const deferGate = new Promise<void>((resolve) => {
    releaseDefer = resolve;
  });
  let stopDeferred = false;
  const stopCtx = Object.assign(command(app, 'stopper'), {
    deferReply: async () => {
      stopDeferred = true;
      await deferGate;
    }
  });
  const stopping = stop.execute(stopCtx);
  await waitFor(() => stopDeferred);

  const blockedCtx = Object.assign(command(app, 'blocked'), {
    error: { tooFast: async () => 'tooFast' }
  });
  const blockedReply = spyOn(blockedCtx, 'editReply');
  expect(await play.execute(blockedCtx)).toBe('tooFast');
  expect(blockedReply).not.toHaveBeenCalled();
  expect(update).not.toHaveBeenCalled();
  expect(player.queue.tracks).toHaveLength(0);

  releaseDefer?.();
  await stopping;
  expect(manager.getPlayer('2')).toBeUndefined();

  const freshCtx = command(app, 'fresh');
  const freshReply = spyOn(freshCtx, 'editReply');
  await play.execute(freshCtx);
  expect(manager.getPlayer('2')?.queue.current?.info.title).toBe('fresh');
  expect(freshReply).toHaveBeenCalledTimes(1);
});

test('stop does not destroy a player already cleaned up during its defer', async () => {
  const { app, manager, node } = setup();
  app.voiceStates.getChannelId = () => '3';
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  const destroy = spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
  let releaseDefer: (() => void) | undefined;
  const deferGate = new Promise<void>((resolve) => {
    releaseDefer = resolve;
  });
  let stopDeferred = false;
  const stopCtx = Object.assign(command(app, 'stopper'), {
    deferReply: async () => {
      stopDeferred = true;
      await deferGate;
    }
  });
  const stopping = stop.execute(stopCtx);
  await waitFor(() => stopDeferred);

  await destroyEmptyPlayer(player);
  releaseDefer?.();
  await stopping;
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(manager.getPlayer('2')).toBeUndefined();
});

test('failed queue addition rolls back only the new copy of a reused track', async () => {
  const { app, manager, node } = setup();
  app.voiceStates.getChannelId = () => '3';
  manager.nodeManager.leastUsedNodes = () => [node];
  const reused = track('same');
  const other = track('other');
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.queue.tracks.push(reused, other);
  node.search = async () => searchResult([reused]);
  spyOn(player.queue.utils, 'save').mockRejectedValueOnce(new Error('save failed'));

  await expect(play.execute(command(app, 'same'))).rejects.toThrow('save failed');
  expect(player.queue.tracks).toHaveLength(2);
  expect(player.queue.tracks[0]).toBe(reused);
  expect(player.queue.tracks[1]).toBe(other);
});

test('stop without a player does not block another channel play while deferring', async () => {
  const { app, manager, node } = setup();
  manager.nodeManager.leastUsedNodes = () => [node];
  spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  app.voiceStates.getChannelId = (_guildId, userId) => {
    if (userId === 'searcher') return '3';
    if (userId === 'stopper') return '4';
    return undefined;
  };
  let resolveSearch: ((result: SearchResultValue) => void) | undefined;
  let searchStarted = false;
  node.search = () =>
    new Promise((resolve) => {
      searchStarted = true;
      resolveSearch = resolve;
    });

  const playCtx = command(app, 'searcher');
  const playReply = spyOn(playCtx, 'editReply');
  const playing = play.execute(playCtx);
  await waitFor(() => searchStarted);

  let releaseDefer: (() => void) | undefined;
  const deferGate = new Promise<void>((resolve) => {
    releaseDefer = resolve;
  });
  let stopDeferred = false;
  const stopCtx = Object.assign(command(app, 'stopper'), {
    deferReply: async () => {
      stopDeferred = true;
      await deferGate;
    },
    error: { musicQueueIsEmpty: async () => 'empty' }
  });
  const stopping = stop.execute(stopCtx);
  await waitFor(() => stopDeferred);

  try {
    resolveSearch?.(searchResult([track('found')]));
    await playing;
    expect(manager.getPlayer('2')?.queue.current?.info.title).toBe('found');
    expect(playReply).toHaveBeenCalledTimes(1);
  } finally {
    releaseDefer?.();
  }
  expect(await stopping).toBe('empty');
  expect(manager.getPlayer('2')?.queue.current?.info.title).toBe('found');
});

test('stop after moving the bot cancels a search started on that player', async () => {
  const { app, manager, node } = setup();
  manager.nodeManager.leastUsedNodes = () => [node];
  spyOn(node, 'updatePlayer').mockResolvedValue(remotePlayer);
  spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
  const channels = new Map([
    ['1', '3'],
    ['7', '3'],
    ['admin', '4']
  ]);
  app.voiceStates.getChannelId = (_guildId, userId) => channels.get(userId);
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.queue.current = track('current');
  let resolveSearch: ((result: SearchResultValue) => void) | undefined;
  let searchStarted = false;
  node.search = () =>
    new Promise((resolve) => {
      searchStarted = true;
      resolveSearch = resolve;
    });

  const playCtx = command(app, '7');
  playCtx.options.query = 'slow';
  const playReply = spyOn(playCtx, 'editReply');
  const playing = play.execute(playCtx);
  await waitFor(() => searchStarted);

  player.voiceChannelId = '4';
  channels.set('1', '4');
  const stopCtx = command(app, 'admin');
  const stopReply = spyOn(stopCtx, 'editReply');
  await stop.execute(stopCtx);
  expect(stopReply).toHaveBeenCalledTimes(1);
  expect(manager.getPlayer('2')).toBeUndefined();

  resolveSearch?.(searchResult([track('slow')]));
  await playing;
  expect(manager.getPlayer('2')).toBeUndefined();
  expect(playReply).toHaveBeenCalledWith({ content: '음악 검색이 취소되었습니다.' });
});

test('sustained untracked orphan playerUpdates are destroyed remotely after grace', async () => {
  startFakeClock();
  const { app, manager, node } = setup();
  connectNode(node);
  const send = spyOn(app.gateway, 'sendToGuildShard');
  let release: (() => void) | undefined;
  const destroy = spyOn(node, 'destroyPlayer').mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      })
  );

  playerUpdate(manager, node);
  advance(30_000);
  playerUpdate(manager, node);
  advance(29_999);
  expect(destroy).not.toHaveBeenCalled();
  advance(1);

  expect(destroy).toHaveBeenCalledTimes(1);
  expect(destroy).toHaveBeenCalledWith('2');
  expect(isGuildStopping('2')).toBe(true);
  release?.();
  await flush();
  expect(isGuildStopping('2')).toBe(false);
  expect(send).not.toHaveBeenCalled();
});

test('single orphan updates and gaps over 30s reset evidence without destroying', async () => {
  startFakeClock();
  const { manager, node } = setup();
  connectNode(node);
  const destroy = spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);

  playerUpdate(manager, node);
  advance(60_000);
  expect(destroy).not.toHaveBeenCalled();

  playerUpdate(manager, node);
  advance(20_000);
  playerUpdate(manager, node);
  advance(40_000);
  expect(destroy).not.toHaveBeenCalled();

  playerUpdate(manager, node);
  advance(30_000);
  playerUpdate(manager, node);
  advance(30_000);
  expect(destroy).toHaveBeenCalledTimes(1);
});

test('player creation discards orphan evidence from before the local player existed', async () => {
  startFakeClock();
  const { manager, node } = setup();
  connectNode(node);
  const destroy = spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);

  playerUpdate(manager, node);
  advance(10_000);
  playerUpdate(manager, node);
  advance(10_000);
  manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  manager.deletePlayer('2');
  advance(10_000);
  playerUpdate(manager, node);
  advance(10_000);
  playerUpdate(manager, node);
  advance(20_000);
  expect(destroy).not.toHaveBeenCalled();
  advance(10_000);
  playerUpdate(manager, node);
  advance(20_000);
  expect(destroy).toHaveBeenCalledTimes(1);
});

test('pending play and node session changes discard orphan evidence', async () => {
  startFakeClock();
  {
    const { manager, node } = setup();
    connectNode(node);
    const destroy = spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
    playerUpdate(manager, node);
    advance(10_000);
    playerUpdate(manager, node);
    const pending = beginPendingPlay('2', '3');
    advance(50_000);
    expect(destroy).not.toHaveBeenCalled();
    endPendingPlay(pending);
  }
  for (const reset of ['session', 'ready', 'disconnect'] as const) {
    const { manager, node } = setup();
    connectNode(node);
    const destroy = spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
    playerUpdate(manager, node);
    advance(10_000);
    playerUpdate(manager, node);
    if (reset === 'session') node.sessionId = 'other';
    if (reset === 'ready') manager.nodeManager.emit('raw', node, { op: 'ready', sessionId: 'fresh', resumed: true });
    if (reset === 'disconnect') manager.nodeManager.emit('disconnect', node, { code: 1006, reason: 'closed' });
    advance(50_000);
    expect(destroy).not.toHaveBeenCalled();
  }
});

test('failed orphan destroy is logged, releases the guild stop guard, and retries after fresh evidence', async () => {
  startFakeClock();
  const { manager, node } = setup();
  connectNode(node);
  const warn = spyOn(logger, 'warn');
  const destroy = spyOn(node, 'destroyPlayer').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(undefined);

  playerUpdate(manager, node);
  advance(30_000);
  playerUpdate(manager, node);
  advance(30_000);
  await flush();
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalled();
  expect(isGuildStopping('2')).toBe(false);

  playerUpdate(manager, node);
  advance(30_000);
  playerUpdate(manager, node);
  advance(30_000);
  await flush();
  expect(destroy).toHaveBeenCalledTimes(2);
  expect(isGuildStopping('2')).toBe(false);
});

test('outdated resumed payloads are ignored after a new ready even with the same session id', async () => {
  startFakeClock();
  const { manager, node } = setup();
  connectNode(node);
  node.updateSession = async () => null;
  const destroy = spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
  const readyA = { op: 'ready' as const, sessionId: 'session', resumed: true as const };
  const readyB = { op: 'ready' as const, sessionId: 'session', resumed: true as const };

  manager.nodeManager.emit('raw', node, readyA);
  manager.nodeManager.emit('disconnect', node, { code: 1006, reason: 'closed' });
  manager.nodeManager.emit('raw', node, readyB);
  manager.nodeManager.emit('resumed', node, readyA, [resumedRemote('202', 'old')]);
  manager.nodeManager.emit('resumed', node, readyB, [resumedRemote('303', 'active')]);
  await flush();

  expect(manager.getPlayer('202')).toBeUndefined();
  expect(manager.getPlayer('303')).toBeDefined();
  playerUpdate(manager, node, '303');
  advance(30_000);
  playerUpdate(manager, node, '303');
  advance(30_000);
  expect(destroy).not.toHaveBeenCalled();
});

test('outdated resumed payloads after disconnect without a new ready are ignored', async () => {
  const { manager, node } = setup();
  node.updateSession = async () => null;
  node.sessionId = 'session';
  const ready = { op: 'ready' as const, sessionId: 'session', resumed: true as const };
  manager.nodeManager.emit('raw', node, ready);
  manager.nodeManager.emit('disconnect', node, { code: 1006, reason: 'closed' });
  manager.nodeManager.emit('resumed', node, ready, [resumedRemote('202', 'old')]);
  await flush();
  expect(manager.getPlayer('202')).toBeUndefined();
});

test('an invalid resumed player list does not block orphan cleanup', async () => {
  startFakeClock();
  const { manager, node } = setup();
  connectNode(node);
  node.updateSession = async () => null;
  const destroy = spyOn(node, 'destroyPlayer').mockResolvedValue(undefined);
  const ready = { op: 'ready' as const, sessionId: 'session', resumed: true as const };
  manager.nodeManager.emit('raw', node, ready);
  playerUpdate(manager, node);
  advance(60_000);
  expect(destroy).not.toHaveBeenCalled();

  manager.nodeManager.emit('resumed', node, ready, null as unknown as LavalinkPlayer[]);
  playerUpdate(manager, node);
  advance(30_000);
  playerUpdate(manager, node);
  advance(30_000);
  expect(destroy).toHaveBeenCalledTimes(1);
});

test('an outdated resumed player loop stops processing players after a new ready', async () => {
  const { app, manager, node } = setup();
  node.updateSession = async () => null;
  node.sessionId = 'session';
  let release: (() => void) | undefined;
  app.gateway.sendToGuildShard = (guildId) => {
    if (guildId !== '202') return Promise.resolve();
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  };
  const readyA = { op: 'ready' as const, sessionId: 'session', resumed: true as const };
  const readyB = { op: 'ready' as const, sessionId: 'session', resumed: true as const };
  manager.nodeManager.emit('raw', node, readyA);
  manager.nodeManager.emit('resumed', node, readyA, [resumedRemote('202', 'old-202'), resumedRemote('203', 'old-203')]);
  manager.nodeManager.emit('raw', node, readyB);
  manager.nodeManager.emit('resumed', node, readyB, [resumedRemote('303', 'active-303')]);
  await flush();
  expect(release).toBeDefined();
  release?.();
  await flush();

  expect(manager.getPlayer('203')).toBeUndefined();
  expect(manager.getPlayer('303')).toBeDefined();
});
