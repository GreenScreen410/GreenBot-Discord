import { type APIUser, Routes, SeparatorSpacingSize } from 'discord-api-types/v10';
import { count, desc, eq } from 'drizzle-orm';
import { time, ui } from '@/core/index.js';
import { db } from '@/db/index.js';
import { statistics, users } from '@/db/schema/users.js';
import { defineCommand } from '@/shared/bot.js';
import { countActivePlayers } from '@/shared/playback.js';

export default defineCommand({
  name: { en: 'status', ko: '상태' },
  description: { en: 'Shows the bot status.', ko: '봇의 상태를 보여줍니다.' },

  async execute(ctx) {
    await ctx.deferReply();
    const app = ctx.app;
    const startedAt = new Date(Date.now() - process.uptime() * 1000);

    const [uniqueUsers, bannedUsers, totalExecutions, topUsers] = await Promise.all([
      db.select({ value: count() }).from(users),
      db.select({ value: count() }).from(users).where(eq(users.banned, true)),
      db.select({ value: statistics.count }).from(statistics).where(eq(statistics.command, 'total_command')),
      db.select({ id: users.id, count: users.count }).from(users).orderBy(desc(users.count)).limit(1)
    ]);

    const topUser = topUsers[0];
    const topUserDisplay = topUser
      ? await ctx.rest
          .get<APIUser>(Routes.user(topUser.id))
          .then((u) => `${u.global_name ?? u.username} (${u.username}): **${topUser.count.toLocaleString()}**`)
          .catch(() => `<@${topUser.id}>: **${topUser.count.toLocaleString()}**`)
      : '-';

    const t = ctx.t;
    const fields = [
      `⏱️ **${t('command.status.uptime')}:** ${time(startedAt, 'R')}`,
      `🕒 **${t('command.status.startedAt')}:** ${time(startedAt)}`,
      `📊 **${t('command.status.server')}:** ${app.cache.totalGuilds.toLocaleString()}`,
      `👥 **${t('command.status.user')}:** ${app.cache.totalMembers.toLocaleString()}`,
      `🪪 **${t('command.status.unique_user')}:** ${uniqueUsers[0].value.toLocaleString()}`,
      `🚫 **${t('command.status.banned')}:** ${bannedUsers[0].value.toLocaleString()}`,
      `📜 **${t('command.status.channel')}:** ${app.cache.totalChannels.toLocaleString()}`,
      `🔧 **${t('command.status.command')}:** ${app.commands.size.toLocaleString()}`,
      `⚡ **${t('command.status.execute')}:** ${(totalExecutions[0]?.value ?? 0n).toLocaleString()}`,
      `🎵 **${t('command.status.music')}:** ${countActivePlayers(app).toLocaleString()}`
    ].join('\n');

    await ctx.editReply(
      ui.v2([
        ui.container([
          ui.text(`## 📊 ${t('command.status.title')}`),
          ui.sep(true, SeparatorSpacingSize.Small),
          ui.text(fields),
          ui.sep(true, SeparatorSpacingSize.Small),
          ui.text(`🏆 **${t('command.status.most_command_user')}:** ${topUserDisplay}`),
          ui.sep(false, SeparatorSpacingSize.Small),
          ui.text(
            `-# 📄 [${t('command.status.terms')}](https://github.com/GreenScreen410/GreenBot-Discord/blob/main/TERMS.md) · [${t('command.status.privacy')}](https://github.com/GreenScreen410/GreenBot-Discord/blob/main/PRIVACY.md) · [${t('command.status.support')}](https://discord.gg/7znkdKNxm8)`
          )
        ])
      ])
    );
  }
});
