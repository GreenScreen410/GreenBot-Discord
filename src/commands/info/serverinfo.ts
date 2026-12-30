import { type APIChannel, type APIGuild, GuildPremiumTier, GuildVerificationLevel, Routes } from 'discord-api-types/v10';
import { snowflakeToDate, time, ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';
import type { TranslationKey } from '@/shared/i18n.js';

const verificationKeys: Record<GuildVerificationLevel, TranslationKey> = {
  [GuildVerificationLevel.None]: 'command.serverinfo.verification.none',
  [GuildVerificationLevel.Low]: 'command.serverinfo.verification.low',
  [GuildVerificationLevel.Medium]: 'command.serverinfo.verification.medium',
  [GuildVerificationLevel.High]: 'command.serverinfo.verification.high',
  [GuildVerificationLevel.VeryHigh]: 'command.serverinfo.verification.veryHigh'
};

const boostTierLabels: Record<GuildPremiumTier, string> = {
  [GuildPremiumTier.None]: '0',
  [GuildPremiumTier.Tier1]: '1',
  [GuildPremiumTier.Tier2]: '2',
  [GuildPremiumTier.Tier3]: '3'
};

export default defineCommand({
  name: { en: 'serverinfo', ko: '서버정보' },
  description: { en: 'Shows the current server information.', ko: '현재 서버의 정보를 보여줍니다.' },

  async execute(ctx) {
    await ctx.deferReply();
    const [guild, channels] = await Promise.all([
      ctx.rest.get<APIGuild>(Routes.guild(ctx.guildId), { query: new URLSearchParams({ with_counts: 'true' }) }),
      ctx.rest.get<APIChannel[]>(Routes.guildChannels(ctx.guildId))
    ]);

    const t = ctx.t;
    const none = t('command.serverinfo.none');
    const channel = (id: string | null) => (id ? `<#${id}>` : none);
    const memberCount = ctx.cache.get(ctx.guildId)?.memberCount ?? guild.approximate_member_count ?? 0;
    const iconUrl = guild.icon ? ctx.rest.cdn.icon(guild.id, guild.icon, { size: 4096 }) : undefined;
    const bannerUrl = guild.banner ? ctx.rest.cdn.banner(guild.id, guild.banner, { size: 4096 }) : undefined;

    await ctx.editReply({
      embeds: [
        ui.embed({
          color: ui.randomColor(),
          title: t('command.serverinfo.title', { name: guild.name }),
          ...(iconUrl ? { thumbnail: { url: iconUrl } } : {}),
          ...(bannerUrl ? { image: { url: bannerUrl } } : {}),
          fields: [
            { name: t('command.serverinfo.name'), value: guild.name, inline: true },
            { name: t('command.serverinfo.description'), value: guild.description ?? none, inline: true },
            { name: t('command.serverinfo.id'), value: guild.id, inline: true },
            { name: t('command.serverinfo.owner'), value: `<@${guild.owner_id}>`, inline: true },
            { name: t('command.serverinfo.createdAt'), value: time(snowflakeToDate(guild.id)), inline: true },
            { name: t('command.serverinfo.memberCount'), value: t('command.serverinfo.memberCountValue', { count: memberCount }), inline: true },
            { name: t('command.serverinfo.roleCount'), value: t('command.serverinfo.countSuffix', { count: guild.roles.length }), inline: true },
            { name: t('command.serverinfo.channelCount'), value: t('command.serverinfo.countSuffix', { count: channels.length }), inline: true },
            { name: t('command.serverinfo.rulesChannel'), value: channel(guild.rules_channel_id), inline: true },
            { name: t('command.serverinfo.locale'), value: guild.preferred_locale, inline: true },
            { name: t('command.serverinfo.verification.label'), value: t(verificationKeys[guild.verification_level]), inline: true },
            { name: t('command.serverinfo.updatesChannel'), value: channel(guild.public_updates_channel_id), inline: true },
            { name: t('command.serverinfo.systemChannel'), value: channel(guild.system_channel_id), inline: true },
            { name: t('command.serverinfo.afkChannel'), value: channel(guild.afk_channel_id), inline: true },
            { name: t('command.serverinfo.afkTimeout'), value: t('command.serverinfo.minutes', { count: guild.afk_timeout / 60 }), inline: true },
            { name: t('command.serverinfo.boostLevel'), value: boostTierLabels[guild.premium_tier], inline: true },
            {
              name: t('command.serverinfo.boostCount'),
              value: t('command.serverinfo.countSuffix', { count: guild.premium_subscription_count ?? 0 }),
              inline: true
            }
          ]
        })
      ]
    });
  }
});
