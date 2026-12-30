import { fetchSolvedAc } from '@/lib/solved-ac.js';
import type { SupportedLocale, TranslateFn } from '@/shared/i18n.js';
import { logger } from '@/shared/logger.js';

const tierData = {
  unranked: {
    color: '#000000',
    emoji: '<:notratable:1236286879918325811>'
  },
  bronze: {
    color: '#a95918',
    emoji: [
      '<:bronze5:1236286908229750845>',
      '<:bronze4:1236286906548097064>',
      '<:bronze3:1236286904606003210>',
      '<:bronze2:1236286902873751772>',
      '<:bronze1:1236286901225521152>'
    ]
  },
  silver: {
    color: '#455f78',
    emoji: [
      '<:silver5:1236286964576026664>',
      '<:silver4:1236286961212325949>',
      '<:silver3:1236286958582501436>',
      '<:silver2:1236286956011261952>',
      '<:silver1:1236287152040579082>'
    ]
  },
  gold: {
    color: '#e89c2b',
    emoji: [
      '<:gold5:1236286926802128896>',
      '<:gold4:1236287143463227482>',
      '<:gold3:1236286922502967358>',
      '<:gold2:1236286920284442766>',
      '<:gold1:1236287141886165043>'
    ]
  },
  platinum: {
    color: '#4ce0a7',
    emoji: [
      '<:platinum5:1236286938168950896>',
      '<:platinum4:1236287148139741285>',
      '<:platinum3:1236286933798223964>',
      '<:platinum2:1236287145682145331>',
      '<:platinum1:1236286929595535431>'
    ]
  },
  diamond: {
    color: '#2eb2f6',
    emoji: [
      '<:diamond5:1236286916257644574>',
      '<:diamond4:1236286914081067039>',
      '<:diamond3:1236286912956862534>',
      '<:diamond2:1236286911459491871>',
      '<:diamond1:1236286909836427408>'
    ]
  },
  ruby: {
    color: '#f72664',
    emoji: [
      '<:ruby5:1236286950626037791>',
      '<:ruby4:1236286947924774933>',
      '<:ruby3:1236286944913264731>',
      '<:ruby2:1236287150069125192>',
      '<:ruby1:1236286940102398002>'
    ]
  }
};

export const tierEmojis = [
  tierData.unranked.emoji,
  ...Object.values(tierData)
    .slice(1)
    .flatMap((t) => t.emoji)
];

export const tierColors = [
  tierData.unranked.color,
  ...Object.values(tierData)
    .slice(1)
    .flatMap((t) => Array(5).fill(t.color))
];

interface BojTitle {
  ojId?: string;
  language?: string;
  title?: unknown;
  isOriginal?: boolean;
}

interface BojTag {
  key?: unknown;
}

interface BojOjLink {
  ojId?: string;
  url?: string;
}

export interface BojProblem {
  problemId: number;
  level?: number | null;
  solvedUserCount?: number | null;
  votedUserCount?: number | null;
  titles?: Array<BojTitle | null> | null;
  tags?: Array<BojTag | null> | null;
  ojLinks?: Array<BojOjLink | null> | null;
}

interface SolvedTagEntry {
  key?: unknown;
  names?: Record<string, unknown> | null;
}

export type BojTagNameMap = ReadonlyMap<string, Readonly<Record<string, string>>>;

const TAG_CACHE_TTL_MS = 6 * 60 * 60 * 1_000;
let cachedTagNames: { map: BojTagNameMap; expiresAt: number } | undefined;
let tagNamesInFlight: Promise<BojTagNameMap> | undefined;

export function resetBojTagCache(): void {
  cachedTagNames = undefined;
  tagNamesInFlight = undefined;
}

function normalizeTagNames(raw: Record<string, unknown> | null | undefined): Record<string, string> {
  const names: Record<string, string> = {};
  if (!raw) return names;
  for (const [lang, value] of Object.entries(raw)) {
    if (typeof value !== 'string') continue;
    const trimmed = value.trim();
    if (trimmed) names[lang] = trimmed;
  }
  return names;
}

async function loadBojTagNames(): Promise<BojTagNameMap> {
  const response = await fetchSolvedAc<{ tags?: Array<SolvedTagEntry | null> }>('tags');
  const map = new Map<string, Record<string, string>>();
  for (const entry of response?.tags ?? []) {
    if (typeof entry?.key !== 'string') continue;
    const key = entry.key.trim();
    if (!key) continue;
    map.set(key, normalizeTagNames(entry.names));
  }
  if (map.size > 0) cachedTagNames = { map, expiresAt: Date.now() + TAG_CACHE_TTL_MS };
  return map;
}

export async function fetchBojTagNames(): Promise<BojTagNameMap> {
  if (cachedTagNames && cachedTagNames.expiresAt > Date.now()) return cachedTagNames.map;
  if (!tagNamesInFlight) {
    tagNamesInFlight = loadBojTagNames()
      .catch((error: unknown) => {
        logger.warn({ err: error }, 'Failed to fetch solved.ac tag names');
        return cachedTagNames?.map ?? new Map<string, Record<string, string>>();
      })
      .finally(() => {
        tagNamesInFlight = undefined;
      });
  }
  return tagNamesInFlight;
}

export async function fetchBojProblem(problemId?: number): Promise<BojProblem | null> {
  if (problemId !== undefined) {
    return fetchSolvedAc<BojProblem>(`problems/${problemId}`);
  }
  const data = await fetchSolvedAc<{ problems?: BojProblem[] }>('problems', new URLSearchParams({ q: 'oj:boj', sort: 'random' }));
  return data?.problems?.[0] ?? null;
}

function usableTitles(titles: BojProblem['titles']): Array<BojTitle & { title: string }> {
  if (!Array.isArray(titles)) return [];
  const valid: Array<BojTitle & { title: string }> = [];
  for (const entry of titles) {
    if (!entry || typeof entry.title !== 'string') continue;
    const trimmed = entry.title.trim();
    if (trimmed) valid.push({ ...entry, title: trimmed });
  }
  return valid;
}

export function formatBojTitle(problem: Pick<BojProblem, 'problemId' | 'titles'>, locale: SupportedLocale = 'ko'): string {
  const language = locale === 'en_US' ? 'en' : 'ko';
  const titles = usableTitles(problem.titles);
  const picked =
    titles.find((entry) => entry.language === language && entry.ojId === 'boj') ??
    titles.find((entry) => entry.language === language) ??
    titles.find((entry) => entry.language === 'ko') ??
    titles.find((entry) => entry.isOriginal) ??
    titles[0];
  return picked?.title ?? `#${problem.problemId}`;
}

export function bojProblemUrl(problem: Pick<BojProblem, 'problemId' | 'ojLinks'>): string {
  const link = problem.ojLinks?.find((entry) => entry?.ojId === 'boj' && typeof entry.url === 'string' && entry.url.trim());
  return link?.url?.trim() ?? `https://www.acmicpc.net/problem/${problem.problemId}`;
}

export function formatBojStats(problem: Pick<BojProblem, 'solvedUserCount' | 'votedUserCount'>, t: TranslateFn): string {
  const solved = (problem.solvedUserCount ?? 0).toLocaleString();
  const voted = (problem.votedUserCount ?? 0).toLocaleString();
  return `<:ac:1236283747045998675> ${t('command.boj.acceptedUsers')}: **${solved}**\n🗳️ ${t('command.boj.votedUsers')}: **${voted}**`;
}

function resolveTagLabel(tag: BojTag | null, language: 'ko' | 'en', tagNames?: BojTagNameMap): string | undefined {
  if (!tag || typeof tag.key !== 'string') return undefined;
  const key = tag.key.trim();
  if (!key) return undefined;
  const localized = tagNames?.get(key);
  return localized?.[language] ?? localized?.ko ?? localized?.en ?? key;
}

export function formatBojTags(problem: Pick<BojProblem, 'tags'>, t: TranslateFn, locale: SupportedLocale = 'ko', tagNames?: BojTagNameMap): string {
  const language = locale === 'en_US' ? 'en' : 'ko';
  const labels = Array.isArray(problem.tags)
    ? problem.tags.flatMap((tag) => {
        const label = resolveTagLabel(tag, language, tagNames);
        return label ? [label] : [];
      })
    : [];
  return labels.length > 0 ? labels.join('\n') : t('command.boj.noTags');
}
