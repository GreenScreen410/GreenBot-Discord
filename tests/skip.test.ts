import { expect, spyOn, test } from 'bun:test';
import { LavalinkManager, type LavalinkPlayer, type Player, type Track } from 'lavalink-client';
import skip from '@/commands/music/skip.js';
import type { CommandContext } from '@/core/index.js';

function track(title: string): Track {
  return { encoded: title, info: { title }, pluginInfo: {} } as unknown as Track;
}

function fixture(tracks: Track[], skipto?: number, onUpdate?: (player: Player, replies: () => number) => void | Promise<void>) {
  const manager = new LavalinkManager({
    nodes: [{ id: '1', host: '127.0.0.1', port: 2333, authorization: 'test' }],
    sendToShard: () => {}
  });
  const node = manager.nodeManager.nodes.values().next().value;
  if (!node) throw new Error('Expected a Lavalink node');
  const player = manager.createPlayer({ guildId: '2', voiceChannelId: '3', node });
  player.queue.current = track('A');
  player.queue.tracks.push(...tracks);
  let replyCount = 0;
  const replies = () => replyCount;
  const ctx = {
    app: { voiceStates: { isInSameChannel: () => true }, user: { id: '1' } },
    lavalink: { getPlayer: () => player },
    guildId: '2',
    user: { id: 'user' },
    options: { skipto },
    t: (key: string) => key,
    deferReply: async () => {},
    editReply: async () => {
      replyCount++;
    },
    error: { tooFast: async () => 'tooFast' }
  } as unknown as CommandContext;
  const update = spyOn(node, 'updatePlayer').mockImplementation(async () => {
    await onUpdate?.(player, replies);
    return {} as LavalinkPlayer;
  });
  return { player, node, ctx, update, replies };
}

const titles = (player: Player) => player.queue.tracks.map((item) => item.info.title);

test('failed skip restores duplicate skipped tracks, appends, and flag', async () => {
  const duplicate = track('B');
  const { player, ctx, replies } = fixture([duplicate, duplicate, track('D')], 3, (p) => {
    p.queue.tracks.push(track('E'));
    throw new Error('offline');
  });
  player.setData('internal_skipped', false);

  await expect(skip.execute(ctx)).rejects.toThrow('offline');

  expect(player.queue.tracks).toHaveLength(4);
  expect(player.queue.tracks[0]).toBe(duplicate);
  expect(player.queue.tracks[1]).toBe(duplicate);
  expect(titles(player)).toEqual(['B', 'B', 'D', 'E']);
  expect(player.getData<boolean | undefined>('internal_skipped')).toBe(false);
  expect(replies()).toBe(0);
});

test('failed skip by 1 restores flag and queue without replying', async () => {
  const { player, ctx, replies } = fixture([track('B'), track('C')], 1, () => {
    throw new Error('offline');
  });
  player.setData('internal_skipped', true);

  await expect(skip.execute(ctx)).rejects.toThrow('offline');

  expect(titles(player)).toEqual(['B', 'C']);
  expect(player.getData<boolean | undefined>('internal_skipped')).toBe(true);
  expect(replies()).toBe(0);
});

test('failed skip on a paused player restores playing and paused state', async () => {
  const { player, node, ctx, update, replies } = fixture([track('B'), track('C'), track('D')], 3);
  update.mockRestore();
  node.sessionId = 's';
  player.playing = false;
  player.paused = true;
  player.setData('internal_skipped', false);
  spyOn(node, 'request').mockRejectedValue(new Error('offline'));

  await expect(skip.execute(ctx)).rejects.toThrow('offline');

  expect(player.playing).toBe(false);
  expect(player.paused).toBe(true);
  expect(player.getData<boolean | undefined>('internal_skipped')).toBe(false);
  expect(titles(player)).toEqual(['B', 'C', 'D']);
  expect(replies()).toBe(0);
});

test('failed stop with no pending tracks restores stop flags and keeps appends', async () => {
  const { player, ctx, replies } = fixture([], undefined, (p) => {
    p.queue.tracks.push(track('E'));
    throw new Error('offline');
  });
  player.setData('internal_stopPlaying', false);
  player.setData('internal_autoplayStopPlaying', false);

  await expect(skip.execute(ctx)).rejects.toThrow('offline');

  expect(titles(player)).toEqual(['E']);
  expect(player.queue.current?.info.title).toBe('A');
  expect(player.getData<boolean | undefined>('internal_stopPlaying')).toBe(false);
  expect(player.getData<boolean | undefined>('internal_autoplayStopPlaying')).toBe(false);
  expect(replies()).toBe(0);
});

test('overlapping skip is rejected with tooFast and the lock is released for retry', async () => {
  let calls = 0;
  let nestedResult: unknown;
  const result = fixture([track('B'), track('C'), track('D')], 2, async () => {
    if (++calls > 1) return;
    nestedResult = await skip.execute(result.ctx);
    throw new Error('offline');
  });

  await expect(skip.execute(result.ctx)).rejects.toThrow('offline');

  expect(nestedResult).toBe('tooFast');
  expect(result.update).toHaveBeenCalledTimes(1);
  expect(titles(result.player)).toEqual(['B', 'C', 'D']);
  expect(result.player.getData<boolean | undefined>('internal_skipped')).toBeUndefined();
  expect(result.replies()).toBe(0);

  await skip.execute(result.ctx);
  expect(result.update).toHaveBeenCalledTimes(2);
  expect(titles(result.player)).toEqual(['C', 'D']);
  expect(result.replies()).toBe(1);
});

test('successful skip targets D and replies only after the update is accepted', async () => {
  const { player, ctx, update, replies } = fixture([track('B'), track('C'), track('D')], 3, (_p, count) => {
    expect(count()).toBe(0);
  });

  await skip.execute(ctx);

  expect(update).toHaveBeenCalledTimes(1);
  expect(update.mock.calls[0][0]).toMatchObject({ guildId: '2', playerOptions: { track: { encoded: null }, paused: false } });
  expect(titles(player)).toEqual(['D']);
  expect(player.queue.current?.info.title).toBe('A');
  expect(replies()).toBe(1);
});
