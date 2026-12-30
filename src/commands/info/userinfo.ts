import os from 'node:os';
import { type APIRole, type APIUser, Routes, SeparatorSpacingSize } from 'discord-api-types/v10';
import { type ContainerChild, decodeUserFlags, opt, snowflakeToDate, time, ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';
import type { TranslationKey } from '@/shared/i18n.js';

const knownFlags = new Set([
  'Staff',
  'Partner',
  'Hypesquad',
  'HypeSquadOnlineHouse1',
  'HypeSquadOnlineHouse2',
  'HypeSquadOnlineHouse3',
  'BugHunterLevel1',
  'BugHunterLevel2',
  'PremiumEarlySupporter',
  'VerifiedDeveloper',
  'CertifiedModerator',
  'ActiveDeveloper'
]);

export default defineCommand({
  name: { en: 'userinfo', ko: '유저정보' },
  description: {
    en: 'Shows the information of the user.',
    ko: '해당 유저의 정보를 보여줍니다. 그린Bot의 정보를 요청할 경우 특별한 정보가 추가됩니다.'
  },
  options: {
    user: opt.user({
      name: { en: 'user', ko: '유저' },
      description: {
        en: 'Select the user to check the information.',
        ko: '정보를 확인할 유저를 선택해 주세요.'
      },
      required: true
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    const resolved = ctx.options.user;
    if (!resolved.member) return ctx.error.invalidArgument();

    const t = ctx.t;
    const [user, guildRoles] = await Promise.all([
      ctx.rest.get<APIUser>(Routes.user(resolved.user.id)),
      ctx.rest.get<APIRole[]>(Routes.guildRoles(ctx.guildId))
    ]);

    const roleSet = new Set(resolved.member.roles);
    const roles = guildRoles.filter((r) => roleSet.has(r.id) && r.id !== ctx.guildId).sort((a, b) => b.position - a.position);
    const displayColor = roles.find((r) => r.color !== 0)?.color;

    const avatarURL = ctx.rest.userAvatar(user, { extension: 'png', size: 4096 });

    const nickname = resolved.member.nick ? ` (${resolved.member.nick})` : '';
    const joinedAt = resolved.member.joined_at
      ? `${time(new Date(resolved.member.joined_at), 'D')} (${time(new Date(resolved.member.joined_at), 'R')})`
      : t('command.userinfo.unknown');

    const createdAt = snowflakeToDate(user.id);
    const lines = [
      `**${t('command.userinfo.name')}:** ${user.username}${nickname}${user.bot ? ' 🤖' : ''}`,
      `**${t('command.userinfo.id')}:** ${user.id}`,
      `**${t('command.userinfo.createdAt')}:** ${time(createdAt, 'D')} (${time(createdAt, 'R')})`,
      `**${t('command.userinfo.joinedAt')}:** ${joinedAt}`
    ];
    if (resolved.member.premium_since) {
      const since = new Date(resolved.member.premium_since);
      lines.push(`**${t('command.userinfo.premiumSince')}:** ${time(since, 'D')} (${time(since, 'R')})`);
    }

    const tag = user.discriminator === '0' ? user.username : `${user.username}#${user.discriminator}`;
    const children: ContainerChild[] = [ui.section([`## ${tag}`, lines.join('\n')], ui.thumbnail(avatarURL))];

    const badges = decodeUserFlags(user.public_flags)
      .filter((f) => knownFlags.has(f))
      .map((f) => t(`command.userinfo.flags.${f}` as TranslationKey));
    if (badges.length > 0) {
      children.push(ui.sep(true, SeparatorSpacingSize.Small), ui.text(`**${t('command.userinfo.badges')}:** ${badges.join(', ')}`));
    }

    if (roles.length > 0) {
      children.push(
        ui.sep(true, SeparatorSpacingSize.Small),
        ui.text(`**${t('command.userinfo.roles', { count: roles.length })}:** ${roles.map((r) => `<@&${r.id}>`).join(' ')}`)
      );
    }

    if (user.banner) {
      const bannerURL = ctx.rest.cdn.banner(user.id, user.banner, { extension: 'png', size: 4096 });
      children.push(ui.sep(true, SeparatorSpacingSize.Small), ui.gallery([bannerURL]));
    }

    if (user.id === ctx.app.user.id) {
      children.push(
        ui.sep(true, SeparatorSpacingSize.Small),
        ui.text(
          `### ${t('command.userinfo.botInfo')}\n` +
            `**${t('command.userinfo.botOs')}:** ${os.platform()} ${os.arch()} ${os.release()}\n` +
            `**${t('command.userinfo.botMemory')}:** ${(process.memoryUsage().rss / 1024 ** 3).toFixed(2)}GB / ${(os.totalmem() / 1024 ** 3).toFixed(2)}GB\n` +
            `💻 **CPU:** ${os.cpus()[0].model}\n` +
            `🥟 **Bun:** v${Bun.version}`
        )
      );
    }

    await ctx.editReply({ ...ui.v2([ui.container(children, displayColor)]), allowed_mentions: { parse: [] } });
  }
});
