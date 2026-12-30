import type { Player } from 'lavalink-client';
import { opt, ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

const pendingSkips = new WeakSet<Player>();

async function performSkip(player: Player, skipto: number): Promise<void> {
  if (player.queue.tracks.length === 0) {
    const stopping = player.getData('internal_stopPlaying');
    const autoplayStopping = player.getData('internal_autoplayStopPlaying');
    try {
      await player.stopPlaying();
    } catch (error) {
      player.setData('internal_stopPlaying', stopping);
      player.setData('internal_autoplayStopPlaying', autoplayStopping);
      throw error;
    }
    return;
  }

  const skipped = skipto > 1 ? player.queue.tracks.slice(0, skipto - 1) : [];
  const trackCount = player.queue.tracks.length;
  const current = player.queue.current;
  const wasPlaying = player.playing;
  const wasPaused = player.paused;
  const wasSkipped = player.getData('internal_skipped');
  let removed = false;
  try {
    const operation = player.skip(skipto);
    removed = skipped.length > 0 && player.queue.tracks.length === trackCount - skipped.length;
    await operation;
  } catch (error) {
    if (player.queue.current !== current) throw error;
    if (removed) player.queue.tracks.splice(0, 0, ...skipped);
    player.playing = wasPlaying;
    player.paused = wasPaused;
    player.setData('internal_skipped', wasSkipped);
    throw error;
  }
}

export default defineCommand({
  name: { en: 'skip', ko: '넘기기' },
  description: { en: 'Skips the currently playing music.', ko: '재생중인 음악을 넘깁니다.' },
  options: {
    skipto: opt.integer({
      name: { en: 'skipto', ko: '순서' },
      description: { en: 'Skip to the specified track.', ko: '지정한 곡으로 넘깁니다.' }
    })
  },

  async execute(ctx) {
    if (!ctx.app.voiceStates.isInSameChannel(ctx.guildId, ctx.user.id, ctx.app.user.id)) return ctx.error.pleaseJoinSameVoiceChannel();
    await ctx.deferReply();
    const player = ctx.lavalink.getPlayer(ctx.guildId);
    const currentTrack = player?.queue.current;
    if (!currentTrack) return ctx.error.musicQueueIsEmpty();
    if (pendingSkips.has(player)) return ctx.error.tooFast();

    const skipto = ctx.options.skipto ?? 0;
    if (skipto < 0 || skipto > player.queue.tracks.length) return ctx.error.invalidArgument();

    const embed = ui.embed({
      color: ui.randomColor(),
      title: ctx.t('command.skip.title'),
      description: currentTrack.info.title
    });
    pendingSkips.add(player);
    try {
      await performSkip(player, skipto);
      await ctx.editReply({ embeds: [embed] });
    } finally {
      pendingSkips.delete(player);
    }
  }
});
