import type { LavalinkManager, Player, PlaylistInfo, SearchResult, Track, UnresolvedSearchResult, UnresolvedTrack } from 'lavalink-client';
import { type CommandContext, opt, ui } from '@/core/index.js';
import type { GreenBotApp } from '@/shared/appContext.js';
import { defineCommand } from '@/shared/bot.js';
import type { ErrorHandler } from '@/shared/error.js';
import type { TranslateFn } from '@/shared/i18n.js';
import { beginPendingPlay, destroyEmptyPlayer, endPendingPlay, isGuildStopping, type PendingPlay, startQueuedPlayback } from '@/shared/lavalink.js';

const CANCELLED_MESSAGE = '음악 검색이 취소되었습니다.';

type PlayContext = CommandContext & {
  app: GreenBotApp;
  lavalink: LavalinkManager;
  t: TranslateFn;
  error: ErrorHandler;
  guildId: string;
  channelId: string;
  options: { query: string };
};

function msToTime(ms: number): string {
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  const seconds = Math.floor((ms % 60000) / 1000);
  return `${hours.toString().padStart(2, '0')}:${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;
}

function playlistEmbed(playlist: PlaylistInfo, count: number, t: TranslateFn) {
  return ui.embed({
    color: ui.randomColor(),
    title: t('command.play.title'),
    description: playlist.name,
    url: playlist.uri,
    thumbnail: playlist.thumbnail ? { url: playlist.thumbnail } : undefined,
    fields: [
      { name: t('command.play.track_count'), value: String(count) },
      { name: t('command.play.duration'), value: msToTime(playlist.duration) }
    ]
  });
}

function trackEmbed({ info }: Track | UnresolvedTrack, t: TranslateFn) {
  const duration = info.isStream ? 'Live' : info.duration ? msToTime(info.duration) : 'N/A';
  return ui.embed({
    color: ui.randomColor(),
    title: t('command.play.title'),
    description: info.title,
    url: info.uri,
    thumbnail: info.artworkUrl ? { url: info.artworkUrl } : undefined,
    fields: [
      { name: t('command.play.author'), value: info.author ?? 'N/A' },
      { name: t('command.play.source_name'), value: info.sourceName ?? 'N/A' },
      { name: t('command.play.duration'), value: duration }
    ]
  });
}

function consumeAddedTrack(remaining: Map<Track | UnresolvedTrack, number>, track: Track | UnresolvedTrack): boolean {
  const count = remaining.get(track) ?? 0;
  if (count === 0) return false;
  remaining.set(track, count - 1);
  return true;
}

function removeAddedTracks(player: Player, addedTracks: (Track | UnresolvedTrack)[]): void {
  const remaining = new Map<Track | UnresolvedTrack, number>();
  for (const added of addedTracks) remaining.set(added, (remaining.get(added) ?? 0) + 1);
  const kept: (Track | UnresolvedTrack)[] = [];
  const { tracks } = player.queue;
  for (let i = tracks.length - 1; i >= 0; i--) {
    if (!consumeAddedTrack(remaining, tracks[i])) kept.push(tracks[i]);
  }
  tracks.length = 0;
  for (let i = kept.length - 1; i >= 0; i--) tracks.push(kept[i]);
}

async function rollbackAddition(player: Player, addedTracks: (Track | UnresolvedTrack)[]): Promise<void> {
  removeAddedTracks(player, addedTracks);
  await destroyEmptyPlayer(player);
}

async function enqueue(player: Player, result: SearchResult | UnresolvedSearchResult, t: TranslateFn, pending: PendingPlay) {
  const playlist = result.loadType === 'playlist' && result.playlist;
  const addedTracks = playlist ? result.tracks : [result.tracks[0]];
  try {
    await player.queue.add(playlist ? result.tracks : result.tracks[0]);
    if (pending.cancelled) {
      await rollbackAddition(player, addedTracks);
      return null;
    }
    await startQueuedPlayback(player);
    if (pending.cancelled) {
      await rollbackAddition(player, addedTracks);
      return null;
    }
  } catch (error) {
    await rollbackAddition(player, addedTracks);
    throw error;
  }
  return playlist ? playlistEmbed(playlist, result.tracks.length, t) : trackEmbed(result.tracks[0], t);
}

function isStalePlayer(ctx: PlayContext, pending: PendingPlay): boolean {
  if (!pending.player) return false;
  return ctx.lavalink.getPlayer(ctx.guildId) !== pending.player || pending.player.voiceChannelId !== pending.voiceChannelId;
}

function shouldCancelPlay(ctx: PlayContext, pending: PendingPlay): boolean {
  return pending.cancelled || isStalePlayer(ctx, pending);
}

function getSearchSource(ctx: PlayContext, pending: PendingPlay) {
  const player = ctx.lavalink.getPlayer(ctx.guildId);
  pending.player ??= player;
  return player ?? ctx.lavalink.nodeManager.leastUsedNodes()[0];
}

function isPostEnqueueCancelled(ctx: PlayContext, pending: PendingPlay, player: Player): boolean {
  return pending.cancelled || ctx.lavalink.getPlayer(ctx.guildId) !== player;
}

async function runPlay(ctx: PlayContext, pending: PendingPlay, voiceChannelId: string, replyCancelled: () => Promise<unknown>): Promise<unknown> {
  const source = getSearchSource(ctx, pending);
  if (!source) return ctx.error.unknownError();
  const result = await source.search({ query: ctx.options.query }, { id: ctx.user.id, username: ctx.user.username });
  if (shouldCancelPlay(ctx, pending)) {
    await replyCancelled();
    return;
  }
  if (isGuildStopping(ctx.guildId)) return ctx.error.tooFast();
  if (!result.tracks.length) return ctx.error.invalidArgument();
  if (ctx.app.voiceStates.getChannelId(ctx.guildId, ctx.user.id) !== voiceChannelId) return ctx.error.pleaseJoinVoiceChannel();

  // createPlayer reuses a player if another request finished searching first.
  const player = ctx.lavalink.createPlayer({
    guildId: ctx.guildId,
    voiceChannelId,
    textChannelId: ctx.channelId,
    selfDeaf: true,
    selfMute: false,
    volume: 100,
    instaUpdateFiltersFix: true,
    applyVolumeAsFilter: false
  });

  if (player.voiceChannelId !== voiceChannelId) return ctx.error.pleaseJoinSameVoiceChannel();
  pending.player = player;

  const embed = await enqueue(player, result, ctx.t, pending);
  if (!embed || isPostEnqueueCancelled(ctx, pending, player)) {
    await replyCancelled();
    return;
  }
  endPendingPlay(pending);
  await ctx.editReply({ embeds: [embed] });
}

export default defineCommand({
  name: { en: 'play', ko: '재생' },
  description: { en: 'Play a music.', ko: '음악을 재생합니다.' },
  options: {
    query: opt.string({
      name: { en: 'query', ko: '음악' },
      description: { en: 'Enter the title or link.', ko: '제목, 또는 링크를 입력해 주세요.' },
      required: true
    })
  },

  async execute(ctx) {
    const voiceChannelId = ctx.app.voiceStates.getChannelId(ctx.guildId, ctx.user.id);
    if (!voiceChannelId) return ctx.error.pleaseJoinVoiceChannel();
    if (!ctx.app.voiceStates.isInSameChannel(ctx.guildId, ctx.user.id, ctx.app.user.id)) return ctx.error.pleaseJoinSameVoiceChannel();
    if (isGuildStopping(ctx.guildId)) return ctx.error.tooFast();
    const pending = beginPendingPlay(ctx.guildId, voiceChannelId, ctx.lavalink.getPlayer(ctx.guildId));
    let deferred = false;
    let cancelReply: Promise<unknown> | undefined;
    const replyCancelled = () => {
      cancelReply ??= ctx.editReply({ content: CANCELLED_MESSAGE }).catch(() => undefined);
      return cancelReply;
    };
    pending.onCancel = () => {
      if (deferred) void replyCancelled();
    };
    try {
      await ctx.deferReply();
      deferred = true;
      if (shouldCancelPlay(ctx, pending)) {
        await replyCancelled();
        return;
      }
      if (isGuildStopping(ctx.guildId)) return ctx.error.tooFast();
      return await runPlay(ctx, pending, voiceChannelId, replyCancelled);
    } catch (error) {
      if (pending.cancelled) {
        await replyCancelled();
        return;
      }
      throw error;
    } finally {
      endPendingPlay(pending);
    }
  }
});
