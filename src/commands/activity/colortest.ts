import { colorTestLeaderboardPayload, startColorTestRound } from '@/components/colortest.js';
import { opt } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: { en: 'colortest', ko: '색감테스트' },
  description: {
    en: 'Remember a color for 3 seconds and pick the closest color.',
    ko: '3초 동안 색을 기억하고 최대한 비슷한 색을 선택하세요.'
  },
  options: {
    action: opt.string({
      name: { en: 'action', ko: '동작' },
      description: {
        en: 'Play the color test or view the global leaderboard.',
        ko: '색감 테스트를 플레이하거나 글로벌 순위표를 확인합니다.'
      },
      choices: [
        { name: { en: 'Play', ko: '플레이' }, value: 'play' },
        { name: { en: 'Leaderboard', ko: '순위표' }, value: 'leaderboard' }
      ]
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    if (ctx.options.action === 'leaderboard') {
      await ctx.editReply(await colorTestLeaderboardPayload(ctx.t));
      return;
    }
    await startColorTestRound(ctx);
  }
});
