import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { type APICollapsibleComponent, type APIContainerComponent, type APITextDisplayComponent, ComponentType, MessageFlags } from 'discord-api-types/v10';
import problem from '@/commands/info/boj/problem.js';
import type { CommandContext } from '@/core/context.js';
import { ui } from '@/core/index.js';
import type { ReplyPayload } from '@/core/ui.js';
import { formatBojTags, formatBojTitle, resetBojTagCache, tierEmojis } from '@/lib/boj.js';
import { createTranslator } from '@/shared/i18n.js';

const originalClientId = process.env.SOLVED_AC_CLIENT_ID;
const originalClientSecret = process.env.SOLVED_AC_CLIENT_SECRET;

const problemData = {
  problemId: 1000,
  level: 5,
  solvedUserCount: 12345,
  votedUserCount: 683,
  titles: [
    { ojId: 'boj', language: 'en', title: 'A+B (EN)', isOriginal: true },
    { ojId: 'boj', language: 'ko', title: 'A+B', isOriginal: false }
  ],
  tags: [{ key: 'math' }, { key: 'impl' }],
  ojLinks: [{ ojId: 'boj', url: 'https://www.acmicpc.net/problem/1000' }]
};

const tagsResponse = {
  tags: [
    { key: 'math', names: { ko: '수학', en: 'mathematics' } },
    { key: 'impl', names: { ko: '구현', en: 'implementation' } }
  ]
};

beforeEach(() => {
  resetBojTagCache();
  process.env.SOLVED_AC_CLIENT_ID = 'test-client-id';
  process.env.SOLVED_AC_CLIENT_SECRET = 'test-client-secret';
});

afterEach(() => {
  resetBojTagCache();
  if (originalClientId === undefined) delete process.env.SOLVED_AC_CLIENT_ID;
  else process.env.SOLVED_AC_CLIENT_ID = originalClientId;
  if (originalClientSecret === undefined) delete process.env.SOLVED_AC_CLIENT_SECRET;
  else process.env.SOLVED_AC_CLIENT_SECRET = originalClientSecret;
});

function createContext(locale: 'ko' | 'en_US' = 'ko', id: number | null = problemData.problemId) {
  const deferReply = mock(async () => {});
  const editReply = mock(async (_payload: ReplyPayload) => ({}));
  const invalidArgument = mock(async () => {});
  const ctx = {
    options: { id: id ?? undefined },
    userLocale: locale,
    t: createTranslator(locale),
    deferReply,
    editReply,
    error: { invalidArgument }
  } as unknown as CommandContext;
  return { ctx, deferReply, editReply, invalidArgument };
}

function mockSolvedAcFetch(problemPayload: unknown = problemData, tagsPayload: unknown = tagsResponse) {
  return spyOn(globalThis, 'fetch').mockImplementation((async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith('https://solved.ac/api/v4/tags')) {
      return new Response(JSON.stringify(tagsPayload), { status: 200 });
    }
    if (url === 'https://solved.ac/api/v4/problems/1000') {
      return new Response(JSON.stringify(problemPayload), { status: 200 });
    }
    if (url.startsWith('https://solved.ac/api/v4/problems?')) {
      return new Response(JSON.stringify({ problems: [problemPayload] }), { status: 200 });
    }
    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND' } }), { status: 404 });
  }) as unknown as typeof fetch);
}

function textOf(components: ReadonlyArray<{ type: ComponentType; content?: string }>): string[] {
  return components
    .filter((component): component is APITextDisplayComponent => component.type === ComponentType.TextDisplay)
    .map((component) => component.content);
}

test('the BOJ problem reply keeps title and stats visible and hides tier and tags in a collapsed collapsible', async () => {
  const fetchSpy = mockSolvedAcFetch();
  try {
    const { ctx, deferReply, editReply, invalidArgument } = createContext('ko');
    await problem.execute(ctx);

    expect(deferReply).toHaveBeenCalledTimes(1);
    expect(invalidArgument).not.toHaveBeenCalled();
    expect(fetchSpy.mock.calls.some((call) => String(call[0]) === 'https://solved.ac/api/v4/problems/1000')).toBe(true);
    expect(editReply).toHaveBeenCalledTimes(1);

    const payload = editReply.mock.calls[0]?.[0];
    if (!payload || !('__v2' in payload)) throw new Error('Expected a Components V2 reply');
    expect(payload.flags).toBe(MessageFlags.IsComponentsV2);
    expect(payload.components).toHaveLength(2);

    const container = payload.components[0] as APIContainerComponent;
    expect(container.type).toBe(ComponentType.Container);
    expect(payload.components.some((component) => component.type === ComponentType.ActionRow)).toBe(false);
    expect(container.components.some((component) => component.type === ComponentType.ActionRow)).toBe(false);
    const visibleText = textOf(container.components).join('\n');
    expect(visibleText).toContain('## [1000 - A+B](https://www.acmicpc.net/problem/1000)');
    expect(visibleText).toContain('맞은 사람');
    expect(visibleText).toContain('12,345');
    expect(visibleText).toContain('난이도 기여자');
    expect(visibleText).toContain('683');
    expect(visibleText).not.toContain(tierEmojis[problemData.level]);
    expect(visibleText).not.toContain('수학');
    expect(visibleText).not.toContain('구현');

    const collapsible = payload.components[1] as APICollapsibleComponent;
    expect(collapsible.type).toBe(ComponentType.Collapsible);
    expect(collapsible.items).toHaveLength(1);
    const [item] = collapsible.items;
    expect(item.label).toBe(createTranslator('ko')('command.boj.revealButton'));
    expect(item.expanded).toBe(false);
    expect(item.components.some((component) => component.type === ComponentType.ActionRow)).toBe(false);

    const hiddenText = textOf(item.components).join('\n');
    expect(hiddenText).toContain(tierEmojis[problemData.level]);
    expect(hiddenText).toContain('수학\n구현');
    expect(hiddenText).not.toContain('맞은 사람');
    expect(hiddenText).not.toContain('난이도 기여자');

    const allText = [...textOf(container.components), ...textOf(item.components)];
    expect(allText.join('\n').match(/12,345/g)).toHaveLength(1);
    expect(JSON.stringify(payload.components)).not.toContain('boj:reveal');
  } finally {
    fetchSpy.mockRestore();
  }
});

test('the BOJ problem collapsible label, title, and tag names are localized in Korean and English', async () => {
  const fetchSpy = mockSolvedAcFetch();
  try {
    for (const [locale, expectedLabel, expectedTitle, expectedTags] of [
      ['ko', '난이도/태그 보기', '## [1000 - A+B](https://www.acmicpc.net/problem/1000)', '수학\n구현'],
      ['en_US', 'Show difficulty/tags', '## [1000 - A+B (EN)](https://www.acmicpc.net/problem/1000)', 'mathematics\nimplementation']
    ] as const) {
      const { ctx, editReply } = createContext(locale);
      await problem.execute(ctx);
      const payload = editReply.mock.calls[0]?.[0];
      if (!payload || !('__v2' in payload)) throw new Error('Expected a Components V2 reply');
      const container = payload.components[0] as APIContainerComponent;
      const collapsible = payload.components[1] as APICollapsibleComponent;
      expect(textOf(container.components).join('\n')).toContain(expectedTitle);
      expect(collapsible.items[0]?.label).toBe(expectedLabel);
      expect(textOf(collapsible.items[0].components).join('\n')).toContain(expectedTags);
    }
    // Tag catalog is cached after the first fetch.
    const tagCalls = fetchSpy.mock.calls.filter((call) => String(call[0]).startsWith('https://solved.ac/api/v4/tags'));
    expect(tagCalls).toHaveLength(1);
  } finally {
    fetchSpy.mockRestore();
  }
});

test('random BOJ problem queries solved.ac v4 with oj:boj and sort=random', async () => {
  const fetchSpy = mockSolvedAcFetch();
  try {
    const { ctx, editReply, invalidArgument } = createContext('ko', null);
    await problem.execute(ctx);
    expect(invalidArgument).not.toHaveBeenCalled();
    expect(editReply).toHaveBeenCalledTimes(1);
    const searchCall = fetchSpy.mock.calls.find((call) => String(call[0]).startsWith('https://solved.ac/api/v4/problems?'));
    expect(String(searchCall?.[0])).toContain('q=oj%3Aboj');
    expect(String(searchCall?.[0])).toContain('sort=random');
  } finally {
    fetchSpy.mockRestore();
  }
});

test('nonexistent BOJ problem responds with invalidArgument', async () => {
  const fetchSpy = mockSolvedAcFetch();
  try {
    const { ctx, editReply, invalidArgument } = createContext('ko', 99999999);
    await problem.execute(ctx);
    expect(invalidArgument).toHaveBeenCalledTimes(1);
    expect(editReply).not.toHaveBeenCalled();
  } finally {
    fetchSpy.mockRestore();
  }
});

test('formatBojTags keeps usable keys, resolves localized names, and skips empty entries', () => {
  const t = createTranslator('ko');
  const tagNames = new Map<string, Record<string, string>>([
    ['math', { ko: '수학', en: 'mathematics' }],
    ['impl', { ko: '구현', en: 'implementation' }]
  ]);
  const tags = [null, {}, { key: '' }, { key: ' math ' }, { key: 'impl' }, { key: 'unknown_tag' }, { key: '   ' }];
  expect(formatBojTags({ tags }, t, 'ko', tagNames)).toBe('수학\n구현\nunknown_tag');
  expect(formatBojTags({ tags }, t, 'en_US', tagNames)).toBe('mathematics\nimplementation\nunknown_tag');
});

test('formatBojTags falls back to localized noTags when tags are absent or unusable', () => {
  const t = createTranslator('ko');
  const noTags = t('command.boj.noTags');
  expect(formatBojTags({}, t)).toBe(noTags);
  expect(formatBojTags({ tags: [] }, t)).toBe(noTags);
  expect(formatBojTags({ tags: [null, { key: '' }, { key: '   ' }] }, t)).toBe(noTags);
});

test('formatBojTitle falls back gracefully across locales and missing titles', () => {
  expect(formatBojTitle({ problemId: 24774, titles: [{ ojId: 'boj', language: 'en', title: 'Cracker Barrel Game', isOriginal: true }] }, 'ko')).toBe(
    'Cracker Barrel Game'
  );
  expect(formatBojTitle({ problemId: 1000, titles: [] }, 'ko')).toBe('#1000');
});

test('the BOJ problem reply still shows the title when tags are malformed', async () => {
  const fetchSpy = mockSolvedAcFetch({ ...problemData, tags: [{ key: '' }, null] });
  try {
    const { ctx, editReply } = createContext('ko');
    await problem.execute(ctx);
    const payload = editReply.mock.calls[0]?.[0];
    if (!payload || !('__v2' in payload)) throw new Error('Expected a Components V2 reply');
    const container = payload.components[0] as APIContainerComponent;
    const collapsible = payload.components[1] as APICollapsibleComponent;
    expect(textOf(container.components).join('\n')).toContain('## [1000 - A+B](https://www.acmicpc.net/problem/1000)');
    expect(textOf(collapsible.items[0].components).join('\n')).toContain(createTranslator('ko')('command.boj.noTags'));
  } finally {
    fetchSpy.mockRestore();
  }
});

test('ui exposes the Collapsible and ColorPicker component payloads', () => {
  expect(ui.collapsible('Details', [ui.text('Hidden')])).toEqual({
    type: ComponentType.Collapsible,
    items: [{ label: 'Details', expanded: false, components: [{ type: ComponentType.TextDisplay, content: 'Hidden' }] }]
  });
  expect(ui.colorPicker('color')).toEqual({ type: ComponentType.ColorPicker, custom_id: 'color' });
});
