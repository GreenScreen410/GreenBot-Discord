import { ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: { en: 'dog', ko: '강아지' },
  description: { en: 'Loads a random dog picture.', ko: '랜덤 강아지 사진을 불러옵니다.' },

  async execute(ctx) {
    await ctx.deferReply();
    const response = await fetch('https://api.thedogapi.com/v1/images/search', {
      headers: { 'x-api-key': process.env.THE_DOG_API_KEY },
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
            `${ctx.t('command.dog.description')}: [${data.id}](${data.url})\n${ctx.t('command.dog.width')}: ${data.width}px · ${ctx.t('command.dog.height')}: ${data.height}px`
          )
        ])
      ])
    );
  }
});
