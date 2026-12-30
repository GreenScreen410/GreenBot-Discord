import { opt, ui } from '@/core/index.js';
import { bojProblemUrl, fetchBojProblem, fetchBojTagNames, formatBojStats, formatBojTags, formatBojTitle, tierEmojis } from '@/lib/boj.js';
import { defineSubcommand } from '@/shared/bot.js';

export default defineSubcommand({
  name: { en: 'problem', ko: '문제' },
  description: {
    en: 'Loads information about a Baekjoon Online Judge problem.',
    ko: '백준 문제 정보를 불러옵니다.'
  },
  options: {
    id: opt.integer({
      name: { en: 'id', ko: '문제' },
      description: {
        en: 'Enter the problem ID. If you do not enter a problem ID, a problem will be loaded randomly.',
        ko: '문제 ID를 입력해 주세요. 문제 ID를 입력하지 않을 시, 랜덤으로 문제를 불러옵니다.'
      },
      minValue: 1000
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    const [problem, tagNames] = await Promise.all([fetchBojProblem(ctx.options.id), fetchBojTagNames()]);
    if (!problem) return ctx.error.invalidArgument();

    const titleText = formatBojTitle(problem, ctx.userLocale);
    const title = `## [${problem.problemId} - ${titleText}](${bojProblemUrl(problem)})`;
    const stats = formatBojStats(problem, ctx.t);
    const details = ui.collapsible(ctx.t('command.boj.revealButton'), [
      ui.text(tierEmojis[problem.level ?? 0] ?? tierEmojis[0]),
      ui.sep(true),
      ui.text(formatBojTags(problem, ctx.t, ctx.userLocale, tagNames))
    ]);

    await ctx.editReply(ui.v2([ui.container([ui.text(title), ui.text(stats)]), details]));
  }
});
