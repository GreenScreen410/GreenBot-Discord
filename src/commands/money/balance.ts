import { eq } from 'drizzle-orm';
import { ui } from '@/core/index.js';
import { db } from '@/db/index.js';
import { activities } from '@/db/schema/users.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: { en: 'balance', ko: '잔액' },
  description: { en: 'Check the current balance.', ko: '현재 잔액을 확인합니다.' },

  async execute(ctx) {
    await ctx.deferReply();
    const [activity] = await db
      .select({ money: activities.money, winMoney: activities.winMoney, loseMoney: activities.loseMoney })
      .from(activities)
      .where(eq(activities.id, ctx.user.id));

    await ctx.editReply({
      embeds: [
        ui.embed({
          color: ui.randomColor(),
          title: '💰 잔액',
          description: `현재 잔액: ${(activity?.money ?? 0n).toLocaleString()}₩`,
          fields: [
            { name: '💰 얻은 돈', value: `${(activity?.winMoney ?? 0n).toLocaleString()}₩`, inline: true },
            { name: '💸 잃은 돈', value: `${(activity?.loseMoney ?? 0n).toLocaleString()}₩`, inline: true }
          ]
        })
      ]
    });
  }
});
