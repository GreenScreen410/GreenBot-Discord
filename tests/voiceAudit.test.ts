import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { Routes } from 'discord-api-types/v10';
import type { Player } from 'lavalink-client';
import type { GreenBotApp } from '@/shared/appContext.js';
import { discordVoiceMissing, discordVoiceUnavailable, startVoiceAudit } from '@/shared/voiceAudit.js';

interface FetchCall {
  route: string;
}

function fakePlayer(guildId: string, channelId = 'vc-1', sessionId = 'session-1'): Player {
  return {
    guildId,
    voiceChannelId: channelId,
    voice: { channelId, sessionId },
    node: { connected: true, sessionId: 'node-session-1' }
  } as unknown as Player;
}

function fakeApp(players: Player[], get: (route: string) => Promise<unknown>) {
  const calls: FetchCall[] = [];
  const app = {
    lavalink: { players: new Map(players.map((player) => [player.guildId, player])) },
    rest: {
      get: (route: string) => {
        calls.push({ route });
        return get(route);
      }
    }
  } as unknown as GreenBotApp;
  return { app, calls };
}

function guildOf(route: string): string {
  return route.split('/')[2] ?? '';
}

async function flush(): Promise<void> {
  for (let index = 0; index < 6; index++) await Promise.resolve();
}

async function advance(ms: number): Promise<void> {
  jest.advanceTimersByTime(ms);
  await flush();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(1_000_000);
});

afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

test('polls at most once per second globally and never on flag reads', async () => {
  const first = fakePlayer('guild-1');
  const second = fakePlayer('guild-2', 'vc-2', 'session-2');
  const byGuild = new Map([
    [first.guildId, first],
    [second.guildId, second]
  ]);
  const { app, calls } = fakeApp([first, second], async (route) => {
    const player = byGuild.get(guildOf(route));
    return { channel_id: player?.voiceChannelId, session_id: player?.voice.sessionId };
  });

  const stop = startVoiceAudit(app);
  try {
    expect(calls).toHaveLength(0);
    await advance(999);
    expect(calls).toHaveLength(0);
    await advance(1);
    expect(calls).toHaveLength(1);
    for (let index = 0; index < 10; index++) {
      expect(discordVoiceMissing(first)).toBe(false);
      expect(discordVoiceUnavailable(first)).toBe(false);
    }
    expect(calls).toHaveLength(1);
    await advance(999);
    expect(calls).toHaveLength(1);
    await advance(1);
    expect(calls).toHaveLength(2);
  } finally {
    stop();
  }
});

test('fairly rotates across at least 121 current players', async () => {
  const players = Array.from({ length: 121 }, (_, index) => fakePlayer(`guild-${index}`, `vc-${index}`, `session-${index}`));
  const byGuild = new Map(players.map((player) => [player.guildId, player]));
  const counts = new Map<string, number>();
  const { app, calls } = fakeApp(players, async (route) => {
    const guildId = guildOf(route);
    counts.set(guildId, (counts.get(guildId) ?? 0) + 1);
    const player = byGuild.get(guildId);
    return { channel_id: player?.voiceChannelId, session_id: player?.voice.sessionId };
  });

  const stop = startVoiceAudit(app);
  try {
    for (let index = 0; index < 600; index++) await advance(1_000);
    expect(calls).toHaveLength(600);
    expect(counts.size).toBe(121);
    expect(Math.min(...counts.values())).toBeGreaterThanOrEqual(4);
    expect(Math.max(...counts.values())).toBeLessThanOrEqual(5);
  } finally {
    stop();
  }
});

test('requires two consecutive definitive misses on the same identity and clears on errors/recovery', async () => {
  const player = fakePlayer('guild-1');
  let response: () => Promise<unknown> = async () => {
    throw Object.assign(new Error('Unknown Voice State'), { status: 404, code: 10065 });
  };
  const { app } = fakeApp([player], () => response());

  const stop = startVoiceAudit(app);
  try {
    await advance(1_000);
    expect(discordVoiceMissing(player)).toBe(false);
    expect(discordVoiceUnavailable(player)).toBe(true);

    await advance(120_000);
    expect(discordVoiceMissing(player)).toBe(true);
    expect(discordVoiceUnavailable(player)).toBe(true);

    response = async () => ({ channel_id: 'vc-1', session_id: 'session-1', mute: false, self_mute: true, suppress: false });
    await advance(120_000);
    expect(discordVoiceMissing(player)).toBe(false);
    expect(discordVoiceUnavailable(player)).toBe(true);

    response = async () => ({ channel_id: 'vc-1', session_id: 'session-1', mute: false, self_mute: false, suppress: true });
    await advance(120_000);
    expect(discordVoiceUnavailable(player)).toBe(true);

    response = async () => {
      throw Object.assign(new Error('Unknown Voice State'), { status: 404, code: 10004 });
    };
    await advance(120_000);
    expect(discordVoiceMissing(player)).toBe(false);
    expect(discordVoiceUnavailable(player)).toBe(true);

    response = async () => {
      throw Object.assign(new Error('Rate limited'), { status: 429, code: 0 });
    };
    await advance(120_000);
    expect(discordVoiceMissing(player)).toBe(false);
    expect(discordVoiceUnavailable(player)).toBe(false);

    response = async () => {
      throw Object.assign(new Error('Unknown Voice State'), { status: 404, code: 10065 });
    };
    await advance(120_000);
    expect(discordVoiceMissing(player)).toBe(false);
    expect(discordVoiceUnavailable(player)).toBe(true);
    await advance(120_000);
    expect(discordVoiceMissing(player)).toBe(true);
    expect(discordVoiceUnavailable(player)).toBe(true);

    response = async () => ({ channel_id: 'vc-1', session_id: 'session-1', mute: false, self_mute: false, suppress: false });
    await advance(120_000);
    expect(discordVoiceMissing(player)).toBe(false);
    expect(discordVoiceUnavailable(player)).toBe(false);
  } finally {
    stop();
  }
});

test('stale responses cannot apply after identity changes or stop, and polls never overlap', async () => {
  const player = fakePlayer('guild-1');
  const pending: Array<{ resolve: (value: unknown) => void; reject: (reason: unknown) => void }> = [];
  const { app, calls } = fakeApp(
    [player],
    () =>
      new Promise((resolve, reject) => {
        pending.push({ resolve, reject });
      })
  );

  const stop = startVoiceAudit(app);
  try {
    await advance(1_000);
    expect(calls).toHaveLength(1);
    await advance(5_000);
    expect(calls).toHaveLength(1);

    player.voiceChannelId = 'vc-moved';
    player.voice.channelId = 'vc-moved';
    player.voice.sessionId = 'session-moved';
    player.node.sessionId = 'node-session-moved';
    pending[0]?.reject(Object.assign(new Error('Unknown Voice State'), { status: 404, code: 10065 }));
    await flush();
    expect(discordVoiceMissing(player)).toBe(false);

    await advance(115_000);
    expect(calls).toHaveLength(2);
    pending[1]?.reject(Object.assign(new Error('Unknown Voice State'), { status: 404, code: 10065 }));
    await flush();
    expect(discordVoiceMissing(player)).toBe(false);

    await advance(120_000);
    expect(calls).toHaveLength(3);
    stop();
    pending[2]?.reject(Object.assign(new Error('Unknown Voice State'), { status: 404, code: 10065 }));
    await flush();
    expect(discordVoiceMissing(player)).toBe(false);
    await advance(120_000);
    expect(calls).toHaveLength(3);
  } finally {
    stop();
  }
});

test('unexpected channel or session responses block status positivity without marking absence', async () => {
  const channelPlayer = fakePlayer('guild-1');
  const sessionPlayer = fakePlayer('guild-2', 'vc-2', 'session-2');
  const { app } = fakeApp([channelPlayer, sessionPlayer], async (route) => {
    if (guildOf(route) === channelPlayer.guildId) return { channel_id: 'other-channel', session_id: 'session-1' };
    return { channel_id: 'vc-2', session_id: 'other-session' };
  });

  const stop = startVoiceAudit(app);
  try {
    await advance(1_000);
    expect(discordVoiceMissing(channelPlayer)).toBe(false);
    expect(discordVoiceUnavailable(channelPlayer)).toBe(true);
    await advance(1_000);
    expect(discordVoiceMissing(sessionPlayer)).toBe(false);
    expect(discordVoiceUnavailable(sessionPlayer)).toBe(true);
    expect(Routes.guildVoiceState('guild-1')).toBe('/guilds/guild-1/voice-states/@me');
  } finally {
    stop();
  }
});

test('node session changes invalidate earlier API evidence', async () => {
  const player = fakePlayer('guild-1');
  const { app } = fakeApp([player], async () => {
    throw Object.assign(new Error('Unknown Voice State'), { status: 404, code: 10065 });
  });

  const stop = startVoiceAudit(app);
  try {
    await advance(1_000);
    await advance(120_000);
    expect(discordVoiceMissing(player)).toBe(true);
    expect(discordVoiceUnavailable(player)).toBe(true);
    player.node.sessionId = 'node-session-2';
    expect(discordVoiceMissing(player)).toBe(false);
    expect(discordVoiceUnavailable(player)).toBe(false);
  } finally {
    stop();
  }
});
