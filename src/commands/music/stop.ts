import { ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';
import { beginGuildStop, cancelPendingPlays, endGuildStop } from '@/shared/lavalink.js';

function getStopChannel(
  userChannelId: string | undefined,
  botChannelId: string | undefined,
  player: { voiceChannelId?: string | null } | undefined
): string | undefined {
  if (!userChannelId) return undefined;
  botChannelId ??= player?.voiceChannelId ?? undefined;
  if (botChannelId) return userChannelId === botChannelId ? userChannelId : undefined;
  return player ? undefined : userChannelId;
}

export default defineCommand({
  name: { en: 'stop', ko: '정지' },
  description: { en: 'Stop all music queue and exit.', ko: '모든 음악 대기열을 초기화하고, 종료합니다.' },

  async execute(ctx) {
    const player = ctx.lavalink.getPlayer(ctx.guildId);
    const userChannelId = getStopChannel(
      ctx.app.voiceStates.getChannelId(ctx.guildId, ctx.user.id),
      ctx.app.voiceStates.getChannelId(ctx.guildId, ctx.app.user.id),
      player
    );
    if (!userChannelId) return ctx.error.pleaseJoinSameVoiceChannel();
    const ownsStop = Boolean(player);
    if (ownsStop && !beginGuildStop(ctx.guildId)) return ctx.error.tooFast();

    try {
      const cancelled = cancelPendingPlays(ctx.guildId, userChannelId, player);
      await ctx.deferReply();
      if (!player && cancelled === 0) return ctx.error.musicQueueIsEmpty();

      const current = ctx.lavalink.getPlayer(ctx.guildId);
      if (current && current === player) await current.destroy();

      const embed = ui.embed({
        color: ui.randomColor(),
        title: ctx.t('command.stop.title'),
        description: ctx.t('command.stop.description')
      });
      await ctx.editReply({ embeds: [embed] });
    } finally {
      if (ownsStop) endGuildStop(ctx.guildId);
    }
  }
});
