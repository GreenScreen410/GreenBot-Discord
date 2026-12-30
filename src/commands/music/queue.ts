import { ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: { en: 'queue', ko: '재생목록' },
  description: { en: 'Check the music playlist.', ko: '음악 재생목록을 확인합니다.' },

  async execute(ctx) {
    if (!ctx.app.voiceStates.isInSameChannel(ctx.guildId, ctx.user.id, ctx.app.user.id)) return ctx.error.pleaseJoinSameVoiceChannel();
    await ctx.deferReply();
    const player = ctx.lavalink.players.get(ctx.guildId);
    const currentTrack = player?.queue.current;
    if (!currentTrack) return ctx.error.musicQueueIsEmpty();

    const { tracks } = player.queue;
    const { info } = currentTrack;
    const t = ctx.t;

    const fields = [
      { name: t('command.queue.author'), value: info.author, inline: true },
      { name: t('command.queue.source'), value: info.sourceName, inline: true }
    ];
    let footerText = t('command.queue.empty');

    if (tracks.length > 0) {
      const displayCount = Math.min(tracks.length, 10);
      let trackList = tracks
        .slice(0, displayCount)
        .map((track, i) => `\`${i + 1}.\` ${track.info.title} • ${track.info.author}`)
        .join('\n');
      if (trackList.length > 1000) trackList = `${trackList.slice(0, 1000)}...`;

      fields.push({ name: t('command.queue.queueTitle', { count: tracks.length }), value: trackList, inline: false });
      footerText = t('command.queue.footer', { shown: displayCount, total: tracks.length });
    }

    const embed = ui.embed({
      color: ui.randomColor(),
      title: info.title,
      ...(info.uri ? { url: info.uri } : {}),
      ...(info.artworkUrl ? { thumbnail: { url: info.artworkUrl } } : {}),
      fields,
      footer: { text: footerText },
      timestamp: new Date().toISOString()
    });

    await ctx.editReply({ embeds: [embed] });
  }
});
