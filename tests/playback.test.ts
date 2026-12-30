import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { Player } from 'lavalink-client';
import type { GreenBotApp } from '@/shared/appContext.js';
import { beginPendingPlay, endGuildStop, endPendingPlay, isGuildStopping } from '@/shared/lavalink.js';
import { countActivePlayers, startPlaybackSweep, sweepPlayers } from '@/shared/playback.js';
import * as voiceAudit from '@/shared/voiceAudit.js';

const BOT_ID = 'bot';
const GUILD_ID = 'guild';
const CHANNEL_ID = 'voice';
const T0 = 1_000_000;
const MINUTE = 60_000;

const audit = { missing: false, unavailable: false };
let restoreAudit: (() => void) | undefined;

function stubAudit(): void {
  const missing = spyOn(voiceAudit, 'discordVoiceMissing').mockImplementation(() => audit.missing);
  const unavailable = spyOn(voiceAudit, 'discordVoiceUnavailable').mockImplementation(() => audit.unavailable);
  restoreAudit = () => {
    missing.mockRestore();
    unavailable.mockRestore();
  };
}

class FakeVoiceStates {
  available = true;
  botChannelId: string | undefined = CHANNEL_ID;
  listeners: boolean | undefined = true;
  hearingListeners: boolean | undefined;
  audible = true;
  listenerCalls: (boolean | undefined)[] = [];

  isAvailable(): boolean {
    return this.available;
  }

  getChannelId(_guildId: string, userId: string): string | undefined {
    return userId === BOT_ID ? this.botChannelId : undefined;
  }

  hasListeners(_guildId: string, _channelId: string, _botUserId: string, hearingOnly?: boolean): boolean | undefined {
    this.listenerCalls.push(hearingOnly);
    return hearingOnly ? (this.hearingListeners ?? this.listeners) : this.listeners;
  }

  isAudible(): boolean {
    return this.audible;
  }
}

interface PlayerState {
  nodeConnected?: boolean;
  connected?: boolean;
  playing?: boolean;
  paused?: boolean;
  volume?: number;
  lavalinkVolume?: number;
  current?: boolean;
  repeatMode?: 'off' | 'track' | 'queue';
  channelId?: string;
  voiceSessionId?: string;
  nodeSessionId?: string;
}

function createPlayer(players: Map<string, Player>, overrides: PlayerState = {}): Player {
  const state = {
    nodeConnected: true,
    connected: true,
    playing: true,
    paused: false,
    volume: 100,
    lavalinkVolume: 100,
    current: true,
    repeatMode: 'off' as const,
    channelId: CHANNEL_ID,
    voiceSessionId: 'voice-session',
    nodeSessionId: 'node-session',
    ...overrides
  };
  const data = new Map<string, unknown>();
  const player = {
    guildId: GUILD_ID,
    voiceChannelId: state.channelId,
    node: { connected: state.nodeConnected, sessionId: state.nodeSessionId },
    voice: { channelId: state.channelId, sessionId: state.voiceSessionId },
    connected: state.connected,
    playing: state.playing,
    paused: state.paused,
    volume: state.volume,
    lavalinkVolume: state.lavalinkVolume,
    repeatMode: state.repeatMode,
    queue: { current: state.current ? {} : null, tracks: [] },
    getData: (key: string) => data.get(key),
    setData: (key: string, value: unknown) => {
      data.set(key, value);
      return player;
    },
    destroy: mock(async () => {
      if (players.get(GUILD_ID) === player) players.delete(GUILD_ID);
      return player;
    })
  } as unknown as Player;
  players.set(GUILD_ID, player);
  return player;
}

let voice: FakeVoiceStates;

function setup(overrides: PlayerState = {}) {
  const players = new Map<string, Player>();
  const player = createPlayer(players, overrides);
  const app = {
    user: { id: BOT_ID },
    voiceStates: voice,
    lavalink: {
      players,
      getPlayer: (guildId: string) => players.get(guildId)
    }
  } as unknown as GreenBotApp;
  return { app, players, player };
}

beforeEach(() => {
  audit.missing = false;
  audit.unavailable = false;
  voice = new FakeVoiceStates();
  stubAudit();
});

afterEach(() => {
  restoreAudit?.();
  restoreAudit = undefined;
});

test('countActivePlayers only counts audible, connected players with confirmed hearing listeners', () => {
  const { app, players } = setup();
  expect(countActivePlayers(app)).toBe(1);
  expect(voice.listenerCalls).toEqual([true]);

  const variants: [string, PlayerState][] = [
    ['node disconnected', { nodeConnected: false }],
    ['player disconnected', { connected: false }],
    ['paused', { paused: true }],
    ['zero volume', { volume: 0 }],
    ['zero lavalink volume', { lavalinkVolume: 0 }],
    ['no current track', { current: false }],
    ['not playing', { playing: false }]
  ];
  for (const [, state] of variants) {
    players.delete(GUILD_ID);
    createPlayer(players, state);
    expect(countActivePlayers(app)).toBe(0);
  }

  players.delete(GUILD_ID);
  createPlayer(players);
  voice.listeners = undefined;
  expect(countActivePlayers(app)).toBe(0);
  voice.listeners = false;
  expect(countActivePlayers(app)).toBe(0);
  voice.listeners = true;
  voice.audible = false;
  expect(countActivePlayers(app)).toBe(0);
  voice.audible = true;
  voice.available = false;
  expect(countActivePlayers(app)).toBe(0);
  voice.available = true;
  audit.missing = true;
  expect(countActivePlayers(app)).toBe(0);
  audit.missing = false;
  audit.unavailable = true;
  expect(countActivePlayers(app)).toBe(0);
  audit.unavailable = false;
  expect(countActivePlayers(app)).toBe(1);
});

test('deaf listeners are not counted but still prevent cleanup', async () => {
  const { app, player } = setup();
  voice.listeners = true;
  voice.hearingListeners = false;
  expect(countActivePlayers(app)).toBe(0);
  expect(voice.listenerCalls).toEqual([true]);

  voice.listenerCalls = [];
  await sweepPlayers(app, T0);
  await sweepPlayers(app, T0 + 2 * MINUTE);
  expect(player.destroy).not.toHaveBeenCalled();
  expect(voice.listenerCalls).toContain(undefined);
});

test('empty voice channel cleans up after 60 seconds, including paused repeat players', async () => {
  const { app, player } = setup({ paused: true, playing: false, repeatMode: 'track' });
  voice.listeners = false;
  const destroy = spyOn(player, 'destroy');

  await sweepPlayers(app, T0);
  await sweepPlayers(app, T0 + MINUTE - 1);
  expect(destroy).not.toHaveBeenCalled();

  await sweepPlayers(app, T0 + MINUTE);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(destroy).toHaveBeenCalledWith(expect.any(String), true);
  expect(app.lavalink.players.size).toBe(0);
});

test('a listener returning clears the stale empty timer', async () => {
  const { app, player } = setup();
  voice.listeners = false;
  await sweepPlayers(app, T0);
  await sweepPlayers(app, T0 + 30_000);

  voice.listeners = true;
  await sweepPlayers(app, T0 + 40_000);
  voice.listeners = false;
  await sweepPlayers(app, T0 + 50_000);
  await sweepPlayers(app, T0 + 60_000);
  expect(player.destroy).not.toHaveBeenCalled();

  await sweepPlayers(app, T0 + 110_000);
  expect(player.destroy).toHaveBeenCalledTimes(1);
});

test('unknown voice state and unavailable guild do not start cleanup timers', async () => {
  const { app, player } = setup();
  voice.listeners = undefined;
  await sweepPlayers(app, T0);
  await sweepPlayers(app, T0 + MINUTE);
  expect(player.destroy).not.toHaveBeenCalled();

  voice.listeners = false;
  voice.available = false;
  await sweepPlayers(app, T0 + 2 * MINUTE);
  await sweepPlayers(app, T0 + 3 * MINUTE);
  expect(player.destroy).not.toHaveBeenCalled();
});

test('confirmed bot absence cleans up after 60 seconds without disconnecting, but mute does not', async () => {
  const { app, player } = setup();
  const destroy = spyOn(player, 'destroy');
  voice.botChannelId = undefined;
  await sweepPlayers(app, T0);
  await sweepPlayers(app, T0 + MINUTE - 1);
  expect(destroy).not.toHaveBeenCalled();
  await sweepPlayers(app, T0 + MINUTE);
  expect(destroy).toHaveBeenCalledWith(expect.any(String), false);

  const muted = setup();
  voice.botChannelId = CHANNEL_ID;
  voice.audible = false;
  await sweepPlayers(muted.app, T0);
  await sweepPlayers(muted.app, T0 + 2 * MINUTE);
  expect(muted.player.destroy).not.toHaveBeenCalled();
});

test('disconnected player cleans up after 60 seconds while a disconnected node is skipped', async () => {
  const { app, player } = setup({ connected: false });
  await sweepPlayers(app, T0);
  await sweepPlayers(app, T0 + MINUTE);
  expect(player.destroy).toHaveBeenCalledTimes(1);

  const offlineNode = setup({ nodeConnected: false, connected: false });
  await sweepPlayers(offlineNode.app, T0);
  await sweepPlayers(offlineNode.app, T0 + 2 * MINUTE);
  expect(offlineNode.player.destroy).not.toHaveBeenCalled();
});

test('confirmed Discord voice missing cleans up without disconnecting and resets on change', async () => {
  const { app, player } = setup();
  const destroy = spyOn(player, 'destroy');
  audit.missing = true;
  voice.listeners = false;
  await sweepPlayers(app, T0);
  await sweepPlayers(app, T0 + MINUTE - 1);
  expect(destroy).not.toHaveBeenCalled();
  await sweepPlayers(app, T0 + MINUTE);
  expect(destroy).toHaveBeenCalledWith(expect.any(String), false);

  const recovered = setup();
  audit.missing = false;
  await sweepPlayers(recovered.app, T0);
  audit.missing = true;
  await sweepPlayers(recovered.app, T0 + 50_000);
  audit.missing = false;
  await sweepPlayers(recovered.app, T0 + MINUTE);
  audit.missing = true;
  await sweepPlayers(recovered.app, T0 + 2 * MINUTE);
  expect(recovered.player.destroy).not.toHaveBeenCalled();
});

test('channel change resets the timer and a replacement player is never destroyed', async () => {
  const { app, players, player } = setup();
  voice.listeners = false;
  await sweepPlayers(app, T0);
  player.voiceChannelId = 'other';
  await sweepPlayers(app, T0 + 50_000);
  await sweepPlayers(app, T0 + MINUTE);
  expect(player.destroy).not.toHaveBeenCalled();

  await sweepPlayers(app, T0 + 109_999);
  const replacement = createPlayer(players);
  await sweepPlayers(app, T0 + 110_000);
  expect(player.destroy).not.toHaveBeenCalled();
  expect(replacement.destroy).not.toHaveBeenCalled();
});

test('failure retries only after clearing the internal destroying flag on the same player', async () => {
  const { app, players, player } = setup();
  voice.listeners = false;
  let attempts = 0;
  const destroy = spyOn(player, 'destroy').mockImplementation(async () => {
    if (player.getData<boolean>('internal_destroystatus') === true) return player;
    player.setData('internal_destroystatus', true);
    attempts++;
    if (attempts === 1) throw new Error('shard unavailable');
    if (players.get(GUILD_ID) === player) players.delete(GUILD_ID);
    return player;
  });

  await sweepPlayers(app, T0);
  await sweepPlayers(app, T0 + MINUTE);
  expect(attempts).toBe(1);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(player.getData<boolean>('internal_destroystatus')).toBe(false);
  expect(isGuildStopping(GUILD_ID)).toBe(false);
  expect(players.get(GUILD_ID)).toBe(player);

  await sweepPlayers(app, T0 + MINUTE + 1);
  expect(attempts).toBe(2);
  expect(destroy).toHaveBeenCalledTimes(2);
  expect(players.get(GUILD_ID)).toBeUndefined();
});

test('does not call destroy or clear the flag while another destroy is in progress', async () => {
  const { app, player } = setup();
  voice.listeners = false;
  player.setData('internal_destroystatus', true);
  const destroy = spyOn(player, 'destroy');

  await sweepPlayers(app, T0);
  await sweepPlayers(app, T0 + MINUTE);
  expect(destroy).not.toHaveBeenCalled();
  expect(player.getData<boolean>('internal_destroystatus')).toBe(true);
  expect(isGuildStopping(GUILD_ID)).toBe(false);
});

test('cleanup cancels pending plays and releases the guild lock on failure', async () => {
  const { app, players, player } = setup();
  voice.listeners = false;
  const destroy = spyOn(player, 'destroy').mockRejectedValue(new Error('boom'));
  const pending = beginPendingPlay(GUILD_ID, CHANNEL_ID, player);
  let cancelled = false;
  pending.onCancel = () => {
    cancelled = true;
  };
  await sweepPlayers(app, T0);
  await sweepPlayers(app, T0 + MINUTE);
  expect(cancelled).toBe(true);
  endPendingPlay(pending);
  expect(destroy).toHaveBeenCalledTimes(1);
  expect(isGuildStopping(GUILD_ID)).toBe(false);
  expect(players.get(GUILD_ID)).toBe(player);
  if (isGuildStopping(GUILD_ID)) endGuildStop(GUILD_ID);
});

test('voice or node session change resets the cleanup timer', async () => {
  audit.missing = true;
  const missing = setup();
  const destroyMissing = spyOn(missing.player, 'destroy');
  await sweepPlayers(missing.app, T0);
  await sweepPlayers(missing.app, T0 + 50_000);
  missing.player.voice.sessionId = 'voice-session-2';
  await sweepPlayers(missing.app, T0 + MINUTE);
  expect(destroyMissing).not.toHaveBeenCalled();
  await sweepPlayers(missing.app, T0 + 2 * MINUTE);
  expect(destroyMissing).toHaveBeenCalledTimes(1);

  audit.missing = false;
  const reconnected = setup();
  voice.listeners = false;
  const destroyReconnected = spyOn(reconnected.player, 'destroy');
  await sweepPlayers(reconnected.app, T0);
  await sweepPlayers(reconnected.app, T0 + 50_000);
  reconnected.player.node.sessionId = 'node-session-2';
  await sweepPlayers(reconnected.app, T0 + MINUTE);
  expect(destroyReconnected).not.toHaveBeenCalled();
  await sweepPlayers(reconnected.app, T0 + 2 * MINUTE);
  expect(destroyReconnected).toHaveBeenCalledTimes(1);
});

test('startPlaybackSweep starts once and stops idempotently', () => {
  const { app } = setup();
  const stop = startPlaybackSweep(app);
  expect(startPlaybackSweep(app)).toBe(stop);
  stop();
  stop();
  const next = startPlaybackSweep(app);
  expect(next).not.toBe(stop);
  next();
});
