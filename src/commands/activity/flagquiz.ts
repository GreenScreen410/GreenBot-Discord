import { SeparatorSpacingSize, type Snowflake } from 'discord-api-types/v10';
import { sql } from 'drizzle-orm';
import { type ButtonContext, ui } from '@/core/index.js';
import { COUNTRY_CODES } from '@/data/country-codes.js';
import { db } from '@/db/index.js';
import { activities } from '@/db/schema/users.js';
import { defineCommand, upsertUser } from '@/shared/bot.js';
import { createTranslator } from '@/shared/i18n.js';

export function createFlagQuizOptions(random: () => number = Math.random) {
  const codes = [...COUNTRY_CODES];
  for (let i = 0; i < 3; i++) {
    const j = i + Math.floor(random() * (codes.length - i));
    [codes[i], codes[j]] = [codes[j], codes[i]];
  }
  return { codes: codes.slice(0, 3), answerIndex: Math.floor(random() * 3) };
}

async function waitForAnswer(
  awaitComponent: (messageId: Snowflake, options: { timeoutMs: number }) => Promise<ButtonContext | null>,
  messageId: Snowflake
): Promise<ButtonContext | null> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    const candidate = await awaitComponent(messageId, { timeoutMs: deadline - Date.now() });
    if (!candidate) return null;

    const responder = await upsertUser(candidate);
    if (!responder.banned) return candidate;

    const t = createTranslator(responder.language === 'en_US' ? 'en_US' : 'ko');
    await candidate.reply({ content: t('error.youHaveBeenBanned'), ephemeral: true }).catch(() => null);
  }
  return null;
}

export default defineCommand({
  name: { en: 'flagquiz', ko: '국기퀴즈' },
  description: {
    en: 'Guess the flag of random countries! Some non-country flags are included.',
    ko: '랜덤한 국기를 맞춰보세요! 국가가 아닌 것도 일부 포함되어 있습니다.'
  },

  async execute(ctx) {
    await ctx.deferReply();
    const { codes, answerIndex } = createFlagQuizOptions();
    const answer = codes[answerIndex];
    const countryNames = new Intl.DisplayNames([ctx.locale], { type: 'region' });
    const answerName = countryNames.of(answer) || answer;

    const buttons = codes.map((code, index) => ui.button({ custom_id: `flagquiz:${index}`, label: countryNames.of(code) || code, style: 'primary' }));

    const flagUrl = `https://flagcdn.com/w320/${answer.toLowerCase()}.png`;
    const quizContainer = ui.container([ui.gallery([flagUrl])]);

    const reply = await ctx.editReply(ui.v2([ui.container([ui.gallery([flagUrl]), ui.sep(false, SeparatorSpacingSize.Small), ui.row(...buttons)])]));

    const clicked = await waitForAnswer((messageId, options) => ctx.awaitComponent(messageId, options), reply.id);

    if (!clicked) {
      const timeoutContainer = ui.container(
        [ui.text(`## ⏰ ${ctx.t('command.guesstheflag.timeout')}`), ui.text(ctx.t('command.guesstheflag.timeout_description', { country: answerName }))],
        0xffff00
      );
      await ctx.editReply(ui.v2([quizContainer, timeoutContainer]));
      return;
    }

    await clicked.deferUpdate();
    const isCorrect = clicked.customId === `flagquiz:${answerIndex}`;

    const [result] = isCorrect
      ? await db
          .insert(activities)
          .values({ id: clicked.user.id, flagquiz: 1n })
          .onConflictDoUpdate({
            target: activities.id,
            set: { flagquiz: sql`${activities.flagquiz} + 1` }
          })
          .returning({ flagquiz: activities.flagquiz })
      : await db.select({ flagquiz: activities.flagquiz }).from(activities).where(sql`${activities.id} = ${clicked.user.id}`);

    const resultContainer = ui.container(
      [
        ui.text(
          `## ${isCorrect ? '✅' : '❌'} ${ctx.t(isCorrect ? 'command.guesstheflag.correct' : 'command.guesstheflag.wrong', { user: `<@${clicked.user.id}>` })}`
        ),
        ui.text(ctx.t('command.guesstheflag.description', { country: answerName, score: (result?.flagquiz ?? 0n).toString() }))
      ],
      isCorrect ? 0x00ff00 : 0xff0000
    );

    await ctx.editReply(ui.v2([quizContainer, resultContainer]));
  }
});
