import type { RepeatMode } from 'lavalink-client';
import { opt, ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: { en: 'loop', ko: '반복' },
  description: { en: 'Loop the current track or the whole queue.', ko: '재생중인 음악을 반복합니다.' },
  options: {
    type: opt.string({
      name: { en: 'type', ko: '유형' },
      description: { en: 'Specify the target to repeat.', ko: '반복할 대상을 지정해 주세요.' },
      choices: [
        { name: { en: 'Off', ko: '끄기' }, value: 'off' },
        { name: { en: 'Track', ko: '트랙' }, value: 'track' },
        { name: { en: 'Queue', ko: '재생목록' }, value: 'queue' }
      ],
      required: true
    })
  },

  async execute(ctx) {
    if (!ctx.app.voiceStates.isInSameChannel(ctx.guildId, ctx.user.id, ctx.app.user.id)) return ctx.error.pleaseJoinSameVoiceChannel();
    await ctx.deferReply();
    const player = ctx.lavalink.getPlayer(ctx.guildId);
    const currentTrack = player?.queue.current;
    if (!currentTrack) return ctx.error.musicQueueIsEmpty();

    const option = ctx.options.type as RepeatMode;
    await player.setRepeatMode(option);

    const { info } = currentTrack;
    const embed = ui.embed({
      color: ui.randomColor(),
      title: ctx.t(`command.loop.${option}`),
      description: info.title,
      ...(info.uri ? { url: info.uri } : {}),
      ...(info.artworkUrl ? { thumbnail: { url: info.artworkUrl } } : {})
    });

    await ctx.editReply({ embeds: [embed] });
  }
});
