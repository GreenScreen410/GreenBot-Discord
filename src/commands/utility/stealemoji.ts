import { type APIEmoji, PermissionFlagsBits, Routes } from 'discord-api-types/v10';
import { opt, parseEmoji, ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

export default defineCommand({
  name: { en: 'stealemoji', ko: '이모지훔치기' },
  description: { en: 'Steals the emoji from another server.', ko: '다른 서버의 이모지를 훔쳐옵니다.' },
  defaultMemberPermissions: PermissionFlagsBits.ManageGuildExpressions,
  options: {
    emoji: opt.string({
      name: { en: 'emoji', ko: '이모지' },
      description: {
        en: 'Please enter an emoji. Default emojis cannot be used.',
        ko: '이모지를 입력해주세요. 기본 이모지는 사용할 수 없습니다.'
      },
      required: true
    }),
    name: opt.string({
      name: { en: 'name', ko: '이름' },
      description: {
        en: 'Enter a custom name for the emoji. If not provided, the original name will be used.',
        ko: '이모지의 이름을 입력해 주세요. 입력하지 않으면 원래 이름이 사용됩니다.'
      }
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    const emoji = parseEmoji(ctx.options.emoji);
    if (!emoji) return ctx.error.invalidArgument();

    const name = ctx.options.name ?? emoji.name;
    const extension = emoji.animated ? 'gif' : 'png';
    const url = `https://cdn.discordapp.com/emojis/${emoji.id}.${extension}?quality=lossless`;

    let created: APIEmoji;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) return ctx.error.unknownError();
      const base64 = Buffer.from(await res.arrayBuffer()).toString('base64');
      const image = `data:image/${extension};base64,${base64}`;
      created = await ctx.rest.post<APIEmoji>(Routes.guildEmojis(ctx.guildId), { body: { name, image } });
    } catch {
      return ctx.error.unknownError();
    }

    const emojiMention = `<${created.animated ? 'a' : ''}:${created.name}:${created.id}>`;
    await ctx.editReply(
      ui.v2([
        ui.container([
          ui.text(`## ${ctx.t('command.stealemoji.title')}`),
          ui.text(`${ctx.t('command.stealemoji.description')}\n\n${emojiMention} \`:${created.name}:\``),
          ui.gallery([url])
        ])
      ])
    );
  }
});
