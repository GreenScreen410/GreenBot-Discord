import { opt, ui } from '@/core/index.js';
import { exactReward, formatChange, MAX_MONEY, settleBetWithFailure } from '@/lib/money.js';
import { defineCommand } from '@/shared/bot.js';

const MULTIPLIERS: Record<number, { tenths: number; chance: number }> = {
  1: { tenths: 3, chance: 0.75 },
  2: { tenths: 5, chance: 0.65 },
  3: { tenths: 8, chance: 0.5 },
  4: { tenths: 13, chance: 0.4 },
  5: { tenths: 20, chance: 0.3 },
  6: { tenths: 30, chance: 0.2 }
};

export default defineCommand({
  name: { en: 'ladder', ko: '사다리' },
  description: { en: 'Play ladder game with different multipliers.', ko: '다양한 배율의 사다리 게임을 플레이합니다.' },
  options: {
    money: opt.integer({
      name: { en: 'money', ko: '금액' },
      description: { en: 'The amount of money you want to bet (minimum 10).', ko: '베팅할 금액을 입력하세요 (최소 10원).' },
      minValue: 10,
      required: true
    }),
    level: opt.integer({
      name: { en: 'level', ko: '단계' },
      description: { en: 'Choose ladder level (1-6)', ko: '사다리 단계를 선택하세요 (1-6)' },
      minValue: 1,
      maxValue: 6,
      required: true
    })
  },

  async execute(ctx) {
    const betting = BigInt(ctx.options.money);
    const level = ctx.options.level;
    const multiplier = MULTIPLIERS[level];
    const reward = exactReward(betting, multiplier.tenths);
    if (betting > MAX_MONEY || reward > MAX_MONEY) return ctx.error.moneyLimitExceeded();

    await ctx.deferReply();

    const isWin = Math.random() < multiplier.chance;
    const delta = isWin ? reward : -betting;

    const settlement = await settleBetWithFailure(ctx.user.id, { wager: betting, reward, delta });
    if ('error' in settlement) return ctx.error[settlement.error]();
    const newBalance = settlement.balance;

    const ladderVisualization = Array.from({ length: 6 }, (_, index) => {
      const currentLevel = 6 - index;
      const m = MULTIPLIERS[currentLevel];
      if (currentLevel === level) return `${currentLevel}번째 사다리에서 ${isWin ? '성공' : '실패'}! (${m.tenths / 10}배)`;
      return `${currentLevel}번째 사다리 (${m.chance * 100}%, ${m.tenths / 10}배)`;
    }).join('\n');

    await ctx.editReply({
      embeds: [
        ui.embed({
          title: '🪜 사다리 게임 결과',
          description: ladderVisualization,
          color: isWin ? 0x57f287 : 0xed4245,
          fields: [
            { name: '베팅 금액', value: `${betting.toLocaleString()}₩`, inline: true },
            { name: '선택한 단계', value: `${level}단계 (${multiplier.tenths / 10}배)`, inline: true },
            { name: '결과', value: isWin ? '✅ 성공!' : '❌ 실패...', inline: true },
            { name: isWin ? '획득 금액' : '손실 금액', value: `${(isWin ? reward : betting).toLocaleString()}₩`, inline: true },
            { name: '현재 잔액', value: `${newBalance.toLocaleString()}₩ (${formatChange(delta)})`, inline: true }
          ],
          footer: { text: '높은 단계일수록 성공 확률이 낮아지지만 배율이 높아집니다!' }
        })
      ]
    });
  }
});
