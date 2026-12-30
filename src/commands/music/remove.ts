import { opt, ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: { en: 'remove', ko: '제거' },
  description: { en: 'Remove a specific music from the playlist.', ko: '재생목록에서 특정 음악을 제거합니다.' },
  options: {
    number: opt.integer({
      name: { en: 'number', ko: '번호' },
      description: {
        en: 'You can check the music number with the playlist command.',
        ko: '제거할 음악 번호를 입력해주세요. 음악 번호는 재생목록 명령어에서 확인할 수 있습니다.'
      },
      required: true
    })
  },

  async execute(ctx) {
    if (!ctx.app.voiceStates.isInSameChannel(ctx.guildId, ctx.user.id, ctx.app.user.id)) return ctx.error.pleaseJoinSameVoiceChannel();
    await ctx.deferReply();
    const player = ctx.lavalink.getPlayer(ctx.guildId);
    if (!player?.queue.current) return ctx.error.musicQueueIsEmpty();

    const index = ctx.options.number - 1;
    const track = player.queue.tracks[index];
    if (!track) return ctx.error.invalidArgument();

    await player.queue.remove(index);

    const embed = ui.embed({
      color: ui.randomColor(),
      title: ctx.t('command.remove.title'),
      description: track.info.title
    });
    await ctx.editReply({ embeds: [embed] });
  }
});
