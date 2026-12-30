import { escapeMarkdown, opt, ui } from '@/core/index.js';
import { tierColors, tierEmojis } from '@/lib/boj.js';
import { fetchSolvedAc } from '@/lib/solved-ac.js';
import { defineSubcommand } from '@/shared/bot.js';
import { logger } from '@/shared/logger.js';

interface SolvedUser {
  handle: string;
  bio: string | null;
  profileImageUrl: string | null;
  tier: number | null;
  rating: number;
  class: number;
  solvedCount: number;
  noRatingSolvedCount: number;
  reputation: number;
  currentStreak: number;
  maxStreak: number;
  background: {
    backgroundImageUrl: string;
    fallbackBackgroundImageUrl: string | null;
  } | null;
}

async function getProfile(handle: string, language: string) {
  if (!handle || handle === '.' || handle === '..') return null;

  const encodedHandle = encodeURIComponent(handle);
  const query = new URLSearchParams({ lang: language });
  let user = await fetchSolvedAc<SolvedUser>(`users/${encodedHandle}`, query);
  if (!user) {
    const linked = await fetchSolvedAc<{ handle: string }>(`users/by-judge/boj/${encodedHandle}`);
    if (linked) user = await fetchSolvedAc<SolvedUser>(`users/${encodeURIComponent(linked.handle)}`, query);
  }
  if (!user) return null;

  const ranking = await fetchSolvedAc<{ exact: { rank: number } | null }>('rankings/users/search', new URLSearchParams({ q: user.handle })).catch(
    (error: unknown) => {
      logger.warn({ err: error }, 'Failed to fetch solved.ac user rank');
      return null;
    }
  );
  return { user, rank: ranking?.exact?.rank ?? 0 };
}

function formatBio(bio: string | null) {
  const characters = Array.from(bio?.trim().replace(/\s+/g, ' ') ?? '');
  const text = escapeMarkdown(characters.slice(0, 240).join(''));
  return characters.length > 240 ? `${text}…` : text;
}

function resolveTierDisplay(tier: number, t: (key: 'command.boj.user.master') => string) {
  if (tier === 31) return { color: 0x824bdc, label: `👑 ${t('command.boj.user.master')} ·` };
  return {
    color: Number.parseInt((tierColors[tier] ?? tierColors[0]).replace('#', ''), 16),
    label: tierEmojis[tier] ?? tierEmojis[0]
  };
}

export default defineSubcommand({
  name: { en: 'user', ko: '유저' },
  description: {
    en: 'Looks up a solved.ac profile by handle or linked Baekjoon ID.',
    ko: 'solved.ac 핸들이나 연동된 백준 아이디로 프로필을 조회합니다.'
  },
  options: {
    handle: opt.string({
      name: { en: 'handle', ko: '핸들' },
      description: {
        en: 'Enter a solved.ac handle or linked Baekjoon ID.',
        ko: 'solved.ac 핸들이나 연동된 백준 아이디를 입력해 주세요.'
      },
      maxLength: 64,
      required: true
    })
  },

  async execute(ctx) {
    await ctx.deferReply();
    const handle = ctx.options.handle.trim();
    const language = ctx.userLocale === 'en_US' ? 'en' : 'ko';
    const profile = await getProfile(handle, language);
    if (!profile) return ctx.error.invalidArgument();

    const { user, rank } = profile;
    const t = ctx.t;
    const formatDays = new Intl.NumberFormat(language, { style: 'unit', unit: 'day', unitDisplay: 'long' });
    const { color, label: tierLabel } = resolveTierDisplay(user.tier ?? 0, t);

    const rating = `${t('command.boj.user.rating')} **${user.rating.toLocaleString(language)}**`;
    const description = [rating, formatBio(user.bio)].filter(Boolean).join('\n');
    const solved = [
      user.solvedCount.toLocaleString(language),
      ...(user.noRatingSolvedCount > 0 ? [`${t('command.boj.user.unratedSolved')} ${user.noRatingSolvedCount.toLocaleString(language)}`] : [])
    ];

    const fields = [
      { name: `🔢 ${t('command.boj.user.class')}`, value: user.class.toLocaleString(language), inline: true },
      { name: `✏️ ${t('command.boj.user.solvedCount')}`, value: solved.join(' · '), inline: true },
      { name: `🤝 ${t('command.boj.user.reputation')}`, value: user.reputation.toLocaleString(language), inline: true },
      ...(rank > 0 ? [{ name: `🏆 ${t('command.boj.user.rank')}`, value: rank.toLocaleString(language), inline: true }] : []),
      { name: `🔥 ${t('command.boj.user.currentStreak')}`, value: formatDays.format(user.currentStreak), inline: true },
      { name: `⏱️ ${t('command.boj.user.maxStreak')}`, value: formatDays.format(user.maxStreak), inline: true }
    ];

    const imageUrl = user.background?.fallbackBackgroundImageUrl ?? user.background?.backgroundImageUrl;
    const embed = ui.embed({
      url: `https://solved.ac/u/${encodeURIComponent(user.handle)}`,
      thumbnail: { url: user.profileImageUrl ?? 'https://static.solved.ac/misc/360x360/default_profile.png' },
      color,
      title: `${tierLabel} ${user.handle}`,
      description,
      ...(imageUrl ? { image: { url: imageUrl } } : {}),
      fields
    });

    await ctx.editReply({ embeds: [embed], allowed_mentions: { parse: [] } });
  }
});
