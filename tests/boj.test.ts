import { expect, mock, spyOn, test } from 'bun:test';
import { type APICollapsibleComponent, type APIContainerComponent, type APITextDisplayComponent, ComponentType, MessageFlags } from 'discord-api-types/v10';
import problem from '@/commands/info/boj/problem.js';
import type { CommandContext } from '@/core/context.js';
import { ui } from '@/core/index.js';
import type { ReplyPayload } from '@/core/ui.js';
import { formatBojTags, tierEmojis } from '@/lib/boj.js';
import { createTranslator } from '@/shared/i18n.js';

const problemData = {
  problemId: 1000,
  titleKo: 'A+B',
  level: 5,
  acceptedUserCount: 12345,
  averageTries: 2.5,
  tags: [{ displayNames: [{ name: '수학' }, { name: 'Math' }] }, { displayNames: [{ name: '구현' }, { name: 'Implementation' }] }]
};

function createContext(locale: 'ko' | 'en_US' = 'ko') {
  const deferReply = mock(async () => {});
  const editReply = mock(async (_payload: ReplyPayload) => ({}));
  const invalidArgument = mock(async () => {});
  const ctx = {
    options: { id: problemData.problemId },
    t: createTranslator(locale),
    deferReply,
    editReply,
    error: { invalidArgument }
  } as unknown as CommandContext;
  return { ctx, deferReply, editReply, invalidArgument };
}

function textOf(components: ReadonlyArray<{ type: ComponentType; content?: string }>): string[] {
  return components
    .filter((component): component is APITextDisplayComponent => component.type === ComponentType.TextDisplay)
    .map((component) => component.content);
}

test('the BOJ problem reply keeps title and stats visible and hides tier and tags in a collapsed collapsible', async () => {
  const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify(problemData), { status: 200 }));
  try {
    const { ctx, deferReply, editReply, invalidArgument } = createContext('ko');
    await problem.execute(ctx);

    expect(deferReply).toHaveBeenCalledTimes(1);
    expect(invalidArgument).not.toHaveBeenCalled();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('https://solved.ac/api/v3/problem/show?problemId=1000');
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
    expect(visibleText).toContain('평균 시도 횟수');
    expect(visibleText).toContain('2.5');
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
    expect(hiddenText).not.toContain('평균 시도 횟수');

    const allText = [...textOf(container.components), ...textOf(item.components)];
    expect(allText.join('\n').match(/12,345/g)).toHaveLength(1);
    expect(JSON.stringify(payload.components)).not.toContain('boj:reveal');
  } finally {
    fetchSpy.mockRestore();
  }
});

test('the BOJ problem collapsible label is localized in Korean and English', async () => {
  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    (async () => new Response(JSON.stringify(problemData), { status: 200 })) as unknown as typeof fetch
  );
  try {
    for (const [locale, expected] of [
      ['ko', '난이도/태그 보기'],
      ['en_US', 'Show difficulty/tags']
    ] as const) {
      const { ctx, editReply } = createContext(locale);
      await problem.execute(ctx);
      const payload = editReply.mock.calls[0]?.[0];
      if (!payload || !('__v2' in payload)) throw new Error('Expected a Components V2 reply');
      const collapsible = payload.components.find((component) => component.type === ComponentType.Collapsible) as APICollapsibleComponent | undefined;
      expect(collapsible?.items[0]?.label).toBe(expected);
    }
  } finally {
    fetchSpy.mockRestore();
  }
});

test('formatBojTags keeps usable labels and skips empty or missing tag data', () => {
  const t = createTranslator('ko');
  const tags: Parameters<typeof formatBojTags>[0]['tags'] = [
    { displayNames: [] },
    null,
    {},
    { displayNames: [{ name: '' }, { name: ' 수학 ' }] },
    { displayNames: [{ name: '구현' }] },
    { displayNames: [{ name: '   ' }] }
  ];
  expect(formatBojTags({ tags }, t)).toBe('수학\n구현');
});

test('formatBojTags falls back to localized noTags when tags are absent or unusable', () => {
  const t = createTranslator('ko');
  const noTags = t('command.boj.noTags');
  expect(formatBojTags({}, t)).toBe(noTags);
  expect(formatBojTags({ tags: [] }, t)).toBe(noTags);
  expect(formatBojTags({ tags: [{ displayNames: [] }, null, { displayNames: [{ name: '  ' }] }] }, t)).toBe(noTags);
});

test('the BOJ problem reply still shows the title when tags are malformed', async () => {
  const fetchSpy = spyOn(globalThis, 'fetch').mockResolvedValue(
    new Response(JSON.stringify({ ...problemData, tags: [{ displayNames: [] }] }), { status: 200 })
  );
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
