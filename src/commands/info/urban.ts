import { opt, time, ui } from '@/core/index.js';
import { defineCommand } from '@/shared/bot.js';

interface UrbanEntry {
  word: string;
  permalink: string;
  definition: string;
  example: string;
  author: string;
  written_on: string;
}

export default defineCommand({
  name: { en: 'urban', ko: '어반사전' },
  description: {
    en: 'Searches for a word in the Urban Dictionary.',
    ko: '인터넷 영어 오픈사전인 어반사전에서 단어를 검색합니다.'
  },
  options: {
    word: opt.string({
      name: { en: 'word', ko: '단어' },
      description: { en: 'Please enter a word.', ko: '단어를 입력해 주세요.' },
      required: true
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    const res = await fetch(`https://api.urbandictionary.com/v0/define?term=${encodeURIComponent(ctx.options.word)}`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return ctx.error.unknownError();

    const response = (await res.json()) as { list?: UrbanEntry[] };
    const data = response.list?.[0];
    if (!data) return ctx.error.invalidArgument();

    const t = ctx.t;
    const truncate = (s: string | undefined, fallback: string) => (s ? (s.length > 1024 ? `${s.slice(0, 1021)}...` : s) : fallback);
    const definition = truncate(data.definition, t('command.urban.noDefinition'));
    const example = truncate(data.example, t('command.urban.noExample'));

    await ctx.editReply(
      ui.v2([
        ui.container([
          ui.text(`## [${data.word}](${data.permalink})`),
          ui.text(definition),
          ui.text(t('command.urban.example')),
          ui.text(example),
          ui.text(`-# ${t('command.urban.author')}: ${data.author} · ${t('command.urban.writtenOn')}: ${time(new Date(data.written_on))}`)
        ])
      ])
    );
  }
});
