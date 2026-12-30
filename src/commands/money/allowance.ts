import { eq, sql } from 'drizzle-orm';
import { ui } from '@/core/index.js';
import { db } from '@/db/index.js';
import { activities } from '@/db/schema/users.js';
import { fitsMoneyLimit, MAX_MONEY } from '@/lib/money.js';
import { defineCommand } from '@/shared/bot.js';

const ALLOWANCE = 200000n;

export default defineCommand({
  name: { en: 'allowance', ko: '용돈' },
  description: {
    en: 'Receive an allowance. You can receive it once a day.',
    ko: '용돈을 받습니다. 하루에 한 번 받을 수 있습니다.'
  },

  async execute(ctx) {
    await ctx.deferReply();
    const [updated] = await db
      .insert(activities)
      .values({ id: ctx.user.id, money: ALLOWANCE, lastClaim: sql`NOW()` })
      .onConflictDoUpdate({
        target: activities.id,
        set: {
          money: sql`${activities.money} + ${ALLOWANCE}`,
          lastClaim: sql`NOW()`
        },
        setWhere: sql`(${activities.lastClaim} IS NULL OR ${activities.lastClaim} <= NOW() - INTERVAL '24 hours') AND ${activities.money} <= ${MAX_MONEY - ALLOWANCE}`
      })
      .returning({ money: activities.money });

    if (!updated) {
      const [state] = await db
        .select({
          money: activities.money,
          onCooldown: sql<boolean>`${activities.lastClaim} IS NOT NULL AND ${activities.lastClaim} > NOW() - INTERVAL '24 hours'`
        })
        .from(activities)
        .where(eq(activities.id, ctx.user.id));
      if (state?.onCooldown) return ctx.error.allowanceOnceADay();
      if (state && !fitsMoneyLimit(state.money, ALLOWANCE)) return ctx.error.allowanceLimitExceeded();
      return ctx.error.tooFast();
    }

    await ctx.editReply({
      embeds: [
        ui.embed({
          color: ui.randomColor(),
          title: '🏦 용돈',
          description: `200,000₩을 받았습니다.\n현재 잔액: ${updated.money.toLocaleString()}₩`
        })
      ]
    });
  }
});
