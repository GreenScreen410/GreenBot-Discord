import { eq } from 'drizzle-orm';
import { opt, ui } from '@/core/index.js';
import { db } from '@/db/index.js';
import { users } from '@/db/schema/users.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: { en: 'language', ko: '언어' },
  description: { en: 'Change your language.', ko: '언어를 변경합니다.' },
  options: {
    language: opt.string({
      name: { en: 'language', ko: '언어' },
      description: { en: 'Select a language.', ko: '언어를 선택해 주세요.' },
      choices: [
        { name: '한국어', value: 'ko' },
        { name: 'English', value: 'en_US' }
      ],
      required: true
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    const oldLanguage = ctx.userLocale;
    const newLanguage = ctx.options.language;

    await db.update(users).set({ language: newLanguage }).where(eq(users.id, ctx.user.id));

    await ctx.editReply({
      embeds: [
        ui.embed({
          color: ui.randomColor(),
          title: ctx.t('command.language.title'),
          description: ctx.t('command.language.description', { oldLanguage, newLanguage })
        })
      ]
    });
  }
});
