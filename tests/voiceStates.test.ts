import { expect, test } from 'bun:test';
import type { GatewayDispatchPayload } from 'discord-api-types/v10';
import { VoiceStateStore } from '@/shared/voiceStates.js';

const HUMAN = { id: 'human', username: 'human', discriminator: '0', avatar: null };
const OTHER_HUMAN = { id: 'other-human', username: 'other-human', discriminator: '0', avatar: null };
const BOT = { id: 'bot', username: 'GreenBot', discriminator: '0', avatar: null, bot: true };
const OTHER_BOT = { id: 'other-bot', username: 'OtherBot', discriminator: '0', avatar: null, bot: true };

function dispatch(t: string, d: unknown): GatewayDispatchPayload {
  return { t, d } as unknown as GatewayDispatchPayload;
}

function memberOf(user: Record<string, unknown>): Record<string, unknown> {
  return { user, joined_at: '2024-01-01T00:00:00.000Z', roles: [], deaf: false, mute: false, flags: 0 };
}

function state(userId: string, channelId: string | null, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    user_id: userId,
    channel_id: channelId,
    session_id: 'session',
    deaf: false,
    mute: false,
    self_deaf: false,
    self_mute: false,
    self_video: false,
    suppress: false,
    request_to_speak_timestamp: null,
    ...extra
  };
}

function guildCreate(id: string, voiceStates: unknown[], members: unknown[] = []): GatewayDispatchPayload {
  return dispatch('GUILD_CREATE', { id, unavailable: false, member_count: 2, channels: [], voice_states: voiceStates, members });
}

function guildDelete(id: string, unavailable = false): GatewayDispatchPayload {
  return dispatch('GUILD_DELETE', { id, unavailable });
}

function voiceUpdate(guildId: string, data: Record<string, unknown>): GatewayDispatchPayload {
  return dispatch('VOICE_STATE_UPDATE', { guild_id: guildId, ...data });
}

function ready(shard: [number, number], guildIds: string[]): GatewayDispatchPayload {
  return dispatch('READY', {
    v: 10,
    user: BOT,
    guilds: guildIds.map((id) => ({ id })),
    session_id: 'session',
    resume_gateway_url: 'wss://gateway.discord.gg',
    shard
  });
}

test('availability requires a full guild snapshot and READY invalidates only its shard', () => {
  const store = new VoiceStateStore();
  expect(store.isAvailable('2')).toBe(false);
  expect(store.hasListeners('2', 'c1', 'bot')).toBeUndefined();
  expect(store.isAudible('2', 'bot', 'c1')).toBe(false);
  store.ingest(dispatch('GUILD_CREATE', { id: 'no-voice', unavailable: false, member_count: 2, channels: [], members: [] }));
  expect(store.isAvailable('no-voice')).toBe(false);
  expect(store.hasListeners('no-voice', 'c1', 'bot')).toBeUndefined();

  store.ingest(guildCreate('2', [state('human', 'c1', { member: memberOf(HUMAN) }), state('bot', 'c1', { member: memberOf(BOT) })]));
  store.ingest(guildCreate('3', []));
  store.ingest(guildCreate('4194304', [state('human', 'c1', { member: memberOf(HUMAN) })]));
  expect(store.isAvailable('2')).toBe(true);
  expect(store.isAvailable('3')).toBe(true);
  expect(store.hasListeners('2', 'c1', 'bot')).toBe(true);
  expect(store.hasListeners('3', 'c1', 'bot')).toBe(false);

  store.ingest(guildDelete('2', true));
  expect(store.isAvailable('2')).toBe(false);
  expect(store.hasListeners('2', 'c1', 'bot')).toBeUndefined();
  expect(store.getChannelId('2', 'human')).toBe('c1');

  store.ingest(ready([0, 2], ['3']));
  expect(store.getChannelId('2', 'human')).toBeUndefined();
  expect(store.isAvailable('3')).toBe(false);
  expect(store.isAvailable('4194304')).toBe(true);
  expect(store.getChannelId('4194304', 'human')).toBe('c1');
  expect(store.hasListeners('4194304', 'c1', 'bot')).toBe(true);

  store.ingest(guildCreate('3', [state('human', 'c2', { member: memberOf(HUMAN) })]));
  expect(store.isAvailable('3')).toBe(true);
  expect(store.hasListeners('3', 'c2', 'bot')).toBe(true);

  store.ingest(guildDelete('3'));
  expect(store.isAvailable('3')).toBe(false);
  expect(store.getChannelId('3', 'human')).toBeUndefined();
  expect(store.hasListeners('3', 'c2', 'bot')).toBeUndefined();
});

test('GUILD_CREATE resolves missing members from guild members and reports uncertainty', () => {
  const store = new VoiceStateStore();
  store.ingest(
    guildCreate(
      'g',
      [state('human', 'c-human'), state('other-bot', 'c-bot'), state('ghost-1', 'c-ghost'), state('other-bot', 'c-mixed'), state('ghost-2', 'c-mixed')],
      [memberOf(HUMAN), memberOf(OTHER_BOT)]
    )
  );
  expect(store.hasListeners('g', 'c-human', 'bot')).toBe(true);
  expect(store.hasListeners('g', 'c-human', 'human')).toBe(false);
  expect(store.hasListeners('g', 'c-bot', 'bot')).toBe(false);
  expect(store.hasListeners('g', 'c-ghost', 'bot')).toBeUndefined();
  expect(store.hasListeners('g', 'c-mixed', 'bot')).toBeUndefined();
});

test('VOICE_STATE_UPDATE classifies humans and bots, preserves partial updates, and handles leave, move, and return', () => {
  const store = new VoiceStateStore();
  store.ingest(guildCreate('g', []));
  const update = (userId: string, channelId: string | null, extra: Record<string, unknown> = {}) =>
    store.ingest(voiceUpdate('g', state(userId, channelId, extra)));

  update('human', 'c1', { member: memberOf(HUMAN) });
  expect(store.hasListeners('g', 'c1', 'bot')).toBe(true);

  update('other-bot', 'c1', { member: memberOf(OTHER_BOT) });
  expect(store.hasListeners('g', 'c1', 'bot')).toBe(true);

  update('human', 'c1', { mute: true, deaf: true, self_mute: true, self_deaf: true });
  expect(store.hasListeners('g', 'c1', 'bot')).toBe(true);
  expect(store.hasListeners('g', 'c1', 'bot', true)).toBe(false);
  update('human', 'c1', { deaf: true });
  expect(store.hasListeners('g', 'c1', 'bot')).toBe(true);
  expect(store.hasListeners('g', 'c1', 'bot', true)).toBe(false);
  update('human', 'c1', { self_deaf: true });
  expect(store.hasListeners('g', 'c1', 'bot')).toBe(true);
  expect(store.hasListeners('g', 'c1', 'bot', true)).toBe(false);
  update('human', 'c1', { mute: true, self_mute: true });
  expect(store.hasListeners('g', 'c1', 'bot', true)).toBe(true);

  update('human', null, { member: memberOf(HUMAN) });
  expect(store.hasListeners('g', 'c1', 'bot')).toBe(false);

  update('human', 'c1');
  expect(store.hasListeners('g', 'c1', 'bot')).toBeUndefined();
  update('human', null);
  update('human', 'c1', { member: memberOf(HUMAN) });
  expect(store.hasListeners('g', 'c1', 'bot')).toBe(true);

  update('human', 'c2');
  expect(store.hasListeners('g', 'c1', 'bot')).toBe(false);
  expect(store.hasListeners('g', 'c2', 'bot')).toBe(true);
  expect(store.getChannelId('g', 'human')).toBe('c2');

  update('stranger', 'c1');
  expect(store.hasListeners('g', 'c1', 'bot')).toBeUndefined();
  update('stranger', 'c1', { member: memberOf(OTHER_HUMAN) });
  expect(store.hasListeners('g', 'c1', 'bot')).toBe(true);
  update('stranger', 'c3');
  expect(store.hasListeners('g', 'c3', 'bot')).toBe(true);

  update('stranger', null);
  expect(store.hasListeners('g', 'c3', 'bot')).toBe(false);
  update('stranger', 'c3');
  expect(store.hasListeners('g', 'c3', 'bot')).toBeUndefined();
  update('stranger', 'c3', { member: memberOf(OTHER_HUMAN) });
  expect(store.hasListeners('g', 'c3', 'bot')).toBe(true);
});

test('isAudible requires an available matching channel and ignores deafness', () => {
  const store = new VoiceStateStore();
  store.ingest(guildCreate('g', [state('bot', 'c1', { member: memberOf(BOT), deaf: true, self_deaf: true })]));
  expect(store.isAudible('g', 'bot', 'c1')).toBe(true);
  expect(store.isAudible('g', 'bot', 'c2')).toBe(false);
  expect(store.isAudible('g', 'missing', 'c1')).toBe(false);

  for (const flag of ['mute', 'self_mute', 'suppress']) {
    store.ingest(guildCreate('g', [state('bot', 'c1', { member: memberOf(BOT), [flag]: true })]));
    expect(store.isAudible('g', 'bot', 'c1')).toBe(false);
    store.ingest(guildCreate('g', [state('bot', 'c1', { member: memberOf(BOT) })]));
    expect(store.isAudible('g', 'bot', 'c1')).toBe(true);
  }

  store.ingest(voiceUpdate('g', { user_id: 'bot', channel_id: 'c1', mute: true, member: memberOf(BOT) }));
  expect(store.isAudible('g', 'bot', 'c1')).toBe(false);
  store.ingest(voiceUpdate('g', { user_id: 'bot', channel_id: 'c1', self_deaf: true, member: memberOf(BOT) }));
  expect(store.isAudible('g', 'bot', 'c1')).toBe(false);

  store.ingest(guildDelete('g', true));
  expect(store.isAudible('g', 'bot', 'c1')).toBe(false);
  store.ingest(guildCreate('g', [state('bot', 'c1', { member: memberOf(BOT) })]));
  expect(store.isAudible('g', 'bot', 'c1')).toBe(true);
});
