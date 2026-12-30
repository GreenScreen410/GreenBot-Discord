import { ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: { en: 'cat', ko: '고양이' },
  description: { en: 'Loads a random cat picture.', ko: '랜덤 고양이 사진을 불러옵니다.' },

  async execute(ctx) {
    await ctx.deferReply();
    const response = await fetch('https://api.thecatapi.com/v1/images/search', {
      headers: { 'x-api-key': process.env.THE_CAT_API_KEY },
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) return ctx.error.unknownError();

    const [data] = (await response.json()) as Array<{ id: string; url: string; width: number; height: number }>;
    if (!data) return ctx.error.unknownError();

    await ctx.editReply(
      ui.v2([
        ui.container([
          ui.gallery([data.url]),
          ui.sep(true),
          ui.text(
            `${ctx.t('command.cat.description')}: [${data.id}](${data.url})\n${ctx.t('command.cat.width')}: ${data.width}px · ${ctx.t('command.cat.height')}: ${data.height}px`
          )
        ])
      ])
    );
  }
});
