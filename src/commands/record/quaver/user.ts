import { opt, time, ui } from '@/core/index.js';
import { defineSubcommand } from '@/shared/bot.js';
import type { TranslateFn } from '@/shared/i18n.js';

interface QuaverStats {
  ranks: { global: number; country: number };
  total_score: number;
  ranked_score: number;
  overall_accuracy: number;
  overall_performance_rating: number;
  play_count: number;
  fail_count: number;
  max_combo: number;
  count_grade_x: number;
  count_grade_ss: number;
  count_grade_s: number;
  count_grade_a: number;
  count_grade_b: number;
  count_grade_c: number;
  count_grade_d: number;
}

interface QuaverUser {
  id: number;
  username: string;
  time_registered: string;
  latest_activity: string;
  country: string;
  avatar_url: string;
  stats_keys4: QuaverStats;
}

interface QuaverQPVMUser {
  rating: number;
  sigma: number;
  wins: number;
  matchesPlayed: number;
  rank: number;
  letterRank: string;
}

function getCountryName(code: string, locale: string, fallback: string): string {
  if (!code) return fallback;
  return new Intl.DisplayNames([locale], { type: 'region' }).of(code.toUpperCase()) || code;
}

async function fetchQpvmFields(userId: number, t: TranslateFn) {
  let tierDisplay = 'Unranked';
  let ratingDisplay = '-';
  let winRateDisplay = '-';
  let unavailable: string | null = null;

  try {
    const res = await fetch(`https://qpvmapi.icedynamix.moe/user?id=${userId}`, { signal: AbortSignal.timeout(10_000) });
    const text = await res.text();
    if (!res.ok) {
      unavailable = t('command.quaver.user.qpvmUnavailable');
    } else if (text.trim() !== 'null') {
      const rankData = JSON.parse(text) as QuaverQPVMUser;
      const winRate = rankData.matchesPlayed > 0 ? ((rankData.wins / rankData.matchesPlayed) * 100).toFixed(1) : '0.0';
      winRateDisplay = t('command.quaver.user.winRateValue', { rate: winRate, played: rankData.matchesPlayed, wins: rankData.wins });
      tierDisplay = `**${rankData.letterRank.toUpperCase()}** (#${rankData.rank})`;
      ratingDisplay = `**${rankData.rating.toFixed(2)}** ± ${rankData.sigma.toFixed(2)}`;
    }
  } catch {
    unavailable = t('command.quaver.user.qpvmUnavailable');
  }

  return unavailable
    ? [
        { name: '\u200b', value: t('command.quaver.user.qpvmHeader'), inline: false },
        { name: t('command.quaver.user.errorTitle'), value: unavailable, inline: false }
      ]
    : [
        { name: '\u200b', value: t('command.quaver.user.qpvmHeader'), inline: false },
        { name: t('command.quaver.user.tier'), value: tierDisplay, inline: true },
        { name: t('command.quaver.user.tierRating'), value: ratingDisplay, inline: true },
        { name: t('command.quaver.user.winRate'), value: winRateDisplay, inline: true }
      ];
}

export default defineSubcommand({
  name: { en: 'user', ko: '유저' },
  description: {
    en: 'Search for a Quaver user by nickname.',
    ko: '닉네임으로 퀘이버 유저 정보를 검색합니다.'
  },
  options: {
    nickname: opt.string({
      name: { en: 'nickname', ko: '닉네임' },
      description: { en: 'The nickname to search for.', ko: '검색할 닉네임을 입력해 주세요.' },
      required: true
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    const t = ctx.t;
    const response = await fetch(`https://api.quavergame.com/v2/user/search/${encodeURIComponent(ctx.options.nickname)}`, {
      signal: AbortSignal.timeout(10_000)
    });
    if (!response.ok) return ctx.error.unknownError();

    let data: { users?: QuaverUser[] };
    try {
      data = (await response.json()) as { users?: QuaverUser[] };
    } catch {
      return ctx.error.unknownError();
    }
    if (!Array.isArray(data.users)) return ctx.error.unknownError();
    if (data.users.length === 0) return ctx.error.invalidArgument();

    const user = data.users[0];
    const s4 = user.stats_keys4;
    const grades = [
      `**X:** ${s4.count_grade_x}`,
      `**SS:** ${s4.count_grade_ss}`,
      `**S:** ${s4.count_grade_s}`,
      `**A:** ${s4.count_grade_a}`,
      `**B:** ${s4.count_grade_b}`,
      `**C:** ${s4.count_grade_c}`,
      `**D:** ${s4.count_grade_d}`
    ].join(' | ');

    const qpvmFields = await fetchQpvmFields(user.id, t);
    const country = getCountryName(user.country, ctx.locale, t('command.quaver.user.unknown'));

    await ctx.editReply({
      embeds: [
        ui.embed({
          color: 0x3498db,
          title: t('command.quaver.user.title', { username: user.username }),
          url: `https://quavergame.com/user/${user.id}`,
          thumbnail: { url: user.avatar_url },
          fields: [
            { name: t('command.quaver.user.userId'), value: user.id.toString(), inline: true },
            { name: t('command.quaver.user.globalRanking'), value: `#${s4.ranks.global.toLocaleString()}`, inline: true },
            { name: t('command.quaver.user.countryRanking', { country }), value: `#${s4.ranks.country.toLocaleString()}`, inline: true },
            { name: t('command.quaver.user.rating'), value: `${s4.overall_performance_rating.toFixed(2)}`, inline: true },
            { name: t('command.quaver.user.accuracy'), value: `${s4.overall_accuracy.toFixed(2)}%`, inline: true },
            { name: t('command.quaver.user.rankedScore'), value: s4.ranked_score.toLocaleString(), inline: true },
            { name: t('command.quaver.user.totalScore'), value: s4.total_score.toLocaleString(), inline: true },
            {
              name: t('command.quaver.user.playCount'),
              value: t('command.quaver.user.playCountValue', { count: s4.play_count.toLocaleString() }),
              inline: true
            },
            { name: t('command.quaver.user.maxCombo'), value: `${s4.max_combo.toLocaleString()}x`, inline: true },
            {
              name: t('command.quaver.user.failCount'),
              value: t('command.quaver.user.playCountValue', { count: s4.fail_count.toLocaleString() }),
              inline: true
            },
            { name: t('command.quaver.user.registeredAt'), value: time(new Date(user.time_registered), 'R'), inline: true },
            { name: t('command.quaver.user.latestActivity'), value: time(new Date(user.latest_activity), 'R'), inline: true },
            { name: t('command.quaver.user.grades'), value: grades, inline: false },
            ...qpvmFields
          ]
        })
      ]
    });
  }
});
