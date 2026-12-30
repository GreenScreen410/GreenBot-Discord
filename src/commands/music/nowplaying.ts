import dayjs from 'dayjs';
import duration from 'dayjs/plugin/duration.js';
import { ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

dayjs.extend(duration);

function progressBar(current: number, total: number, size = 14): string {
  const position = Math.round((size * current) / total);
  const bar = `${'▬'.repeat(position)}🔘${'▬'.repeat(size - position)}`;

  const formatTime = (ms: number) => {
    const formatted = dayjs.duration(ms).format('HH:mm:ss');
    return formatted.startsWith('00:') ? formatted.substring(3) : formatted;
  };

  return `${formatTime(current)} ┃ ${bar} ┃ ${formatTime(total)}`;
}

export default defineCommand({
  name: { en: 'nowplaying', ko: '재생중' },
  description: { en: 'Shows the currently playing music information.', ko: '현재 재생중인 음악 정보를 알려줍니다.' },

  async execute(ctx) {
    if (!ctx.app.voiceStates.isInSameChannel(ctx.guildId, ctx.user.id, ctx.app.user.id)) return ctx.error.pleaseJoinSameVoiceChannel();
    await ctx.deferReply();
    const player = ctx.lavalink.getPlayer(ctx.guildId);
    const currentTrack = player?.queue.current;
    if (!currentTrack) return ctx.error.musicQueueIsEmpty();

    const { info } = currentTrack;
    const position = Math.max(0, Math.min(player.position, info.duration));
    const t = ctx.t;

    const embed = ui.embed({
      color: ui.randomColor(),
      title: t('command.nowplaying.title'),
      description: info.title,
      ...(info.uri ? { url: info.uri } : {}),
      ...(info.artworkUrl ? { thumbnail: { url: info.artworkUrl } } : {}),
      fields: [
        { name: t('command.nowplaying.author'), value: info.author, inline: true },
        { name: t('command.nowplaying.source'), value: info.sourceName, inline: true },
        info.isStream || info.duration <= 0
          ? { name: t('command.nowplaying.progress'), value: t('command.nowplaying.live') }
          : { name: `${t('command.nowplaying.progress')}: ${Math.round((position / info.duration) * 100)}%`, value: progressBar(position, info.duration) }
      ]
    });

    await ctx.editReply({ embeds: [embed] });
  }
});
