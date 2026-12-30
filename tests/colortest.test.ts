import { afterEach, beforeEach, expect, jest, spyOn, test } from 'bun:test';
import {
  type APIChatInputApplicationCommandInteraction,
  type APIInteraction,
  type APIMessage,
  type APIModalSubmitInteraction,
  ApplicationCommandOptionType,
  ApplicationCommandType,
  ComponentType,
  InteractionResponseType,
  InteractionType,
  MessageFlags
} from 'discord-api-types/v10';
import colortest from '@/commands/activity/colortest.js';
import {
  COLOR_RESULT_TTL_MS,
  COLOR_REVEAL_MS,
  COLOR_ROUND_TTL_MS,
  colorTestLeaderboard,
  colorTestLeaderboardPayload,
  colorTestOpen,
  colorTestReplay,
  colorTestSubmit
} from '@/components/colortest.js';
import { createApp } from '@/core/app.js';
import { ModalContext } from '@/core/context.js';
import { colorScore } from '@/lib/color.js';
import * as colorScores from '@/lib/colorScores.js';
import { createTranslator } from '@/shared/i18n.js';

const T0 = 1_000_000;
const USER_A = '100';
const USER_B = '200';

type SaveScoreFn = (userId: string, score: number) => Promise<number>;
type TopScoresFn = () => Promise<{ id: string; score: number }[]>;

let saveScoreImpl: SaveScoreFn;
let topScoresImpl: TopScoresFn;
let restoreColorScores: (() => void) | undefined;
let selectedLanguage: 'ko' | 'en_US' = 'ko';
let sequence = 0;

function user(id: string) {
  return { id, username: `user-${id}`, discriminator: '0', avatar: null };
}

function commandRaw(userId: string, options: APIChatInputApplicationCommandInteraction['data']['options'] = []): APIInteraction {
  const id = `interaction-${++sequence}`;
  return {
    id,
    token: `token-${id}`,
    application_id: '1',
    version: 1,
    type: InteractionType.ApplicationCommand,
    guild_id: 'guild-1',
    channel: { id: 'channel-1' },
    channel_id: 'channel-1',
    user: user(userId),
    locale: 'ko',
    data: { id: 'command-1', name: 'colortest', type: ApplicationCommandType.ChatInput, options }
  } as APIInteraction;
}

function componentRaw(userId: string, customId: string, messageId = 'message-1'): APIInteraction {
  const id = `interaction-${++sequence}`;
  return {
    id,
    token: `token-${id}`,
    application_id: '1',
    version: 1,
    type: InteractionType.MessageComponent,
    guild_id: 'guild-1',
    channel: { id: 'channel-1' },
    channel_id: 'channel-1',
    user: user(userId),
    locale: 'ko',
    data: { component_type: ComponentType.Button, custom_id: customId },
    message: { id: messageId, attachments: [] }
  } as unknown as APIInteraction;
}

function modalRaw(userId: string, customId: string, components: unknown[]): APIInteraction {
  const id = `interaction-${++sequence}`;
  return {
    id,
    token: `token-${id}`,
    application_id: '1',
    version: 1,
    type: InteractionType.ModalSubmit,
    guild_id: 'guild-1',
    channel: { id: 'channel-1' },
    channel_id: 'channel-1',
    user: user(userId),
    locale: 'ko',
    data: { custom_id: customId, components }
  } as unknown as APIInteraction;
}

function colorModalRaw(userId: string, customId: string, value: number | null | undefined): APIInteraction {
  const components =
    value === undefined
      ? []
      : [
          {
            type: ComponentType.Label,
            id: 1,
            component: { type: ComponentType.ColorPicker, id: 2, custom_id: 'color', ...(value === null ? { value: null } : { value }) }
          }
        ];
  return modalRaw(userId, customId, components);
}

function createColorApp() {
  const app = createApp({
    applicationId: '1',
    token: 'test',
    intents: 0,
    onError: (error) => {
      throw error;
    },
    hooks: {
      prepare: async (ctx) => {
        const fastOpen = (ctx as { customId?: string }).customId?.startsWith('colortest:open:') ?? false;
        const language = fastOpen ? (ctx.locale === 'ko' ? 'ko' : 'en_US') : selectedLanguage;
        Object.assign(ctx, { t: createTranslator(language), userLocale: language });
        return true;
      },
      afterCommand: async () => {},
      onInteractionError: async (_ctx, error) => {
        throw error;
      }
    }
  });
  app.commands.set('colortest', colortest);
  app.components.push(colorTestOpen, colorTestSubmit, colorTestReplay, colorTestLeaderboard);
  return app;
}

function setup() {
  const app = createColorApp();
  const post = spyOn(app.rest, 'post').mockResolvedValue(undefined);
  const patch = spyOn(app.rest, 'patch').mockResolvedValue({ id: 'message-1', attachments: [] } as unknown as APIMessage);
  return { app, post, patch };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index++) await Promise.resolve();
}

function postRequestBody(post: ReturnType<typeof spyOn>, index = -1) {
  const call = post.mock.calls.at(index);
  return call?.[1]?.body as { type?: number; data?: Record<string, unknown> } | undefined;
}

function patchRequest(patch: ReturnType<typeof spyOn>, index = -1) {
  const call = patch.mock.calls.at(index);
  return call?.[1] as { body?: Record<string, unknown>; files?: unknown[] } | undefined;
}

function extractCustomIds(value: unknown, prefix: string, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) extractCustomIds(item, prefix, out);
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (typeof record.custom_id === 'string' && record.custom_id.startsWith(prefix)) out.push(record.custom_id);
    for (const child of Object.values(record)) extractCustomIds(child, prefix, out);
  }
  return out;
}

function extractText(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) extractText(item, out);
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.type === ComponentType.TextDisplay && typeof record.content === 'string') out.push(record.content);
    for (const child of Object.values(record)) extractText(child, out);
  }
  return out;
}

function extractAccentColors(value: unknown, out: number[] = []): number[] {
  if (Array.isArray(value)) {
    for (const item of value) extractAccentColors(item, out);
  } else if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (record.type === ComponentType.Container && typeof record.accent_color === 'number') out.push(record.accent_color);
    for (const child of Object.values(record)) extractAccentColors(child, out);
  }
  return out;
}

function saveCalls() {
  return (colorScores.saveColorScore as unknown as { mock: { calls: unknown[][] } }).mock.calls;
}

async function startRound(app: ReturnType<typeof createColorApp>, patch: ReturnType<typeof spyOn>, userId = USER_A): Promise<string> {
  const pending = app.handleInteraction(commandRaw(userId));
  await flush();
  jest.advanceTimersByTime(COLOR_REVEAL_MS);
  await pending;
  const ready = patchRequest(patch);
  const [openId] = extractCustomIds(ready?.body, 'colortest:open:');
  if (!openId) throw new Error('Expected an open button');
  return openId;
}

async function completeRound(app: ReturnType<typeof createColorApp>, patch: ReturnType<typeof spyOn>, userId = USER_A) {
  const openId = await startRound(app, patch, userId);
  const roundId = openId.slice('colortest:open:'.length);
  await app.handleInteraction(componentRaw(userId, openId));
  const modalId = `colortest:submit:${roundId}`;
  await app.handleInteraction(colorModalRaw(userId, modalId, 0x800000));
  return { roundId, openId, modalId };
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(T0);
  selectedLanguage = 'ko';
  saveScoreImpl = async (_userId, score) => score;
  topScoresImpl = async () => [];
  const save = spyOn(colorScores, 'saveColorScore').mockImplementation((userId, score) => saveScoreImpl(userId, score));
  const top = spyOn(colorScores, 'topColorScores').mockImplementation(() => topScoresImpl());
  restoreColorScores = () => {
    save.mockRestore();
    top.mockRestore();
  };
});

afterEach(() => {
  restoreColorScores?.();
  restoreColorScores = undefined;
  jest.clearAllTimers();
  jest.useRealTimers();
});

test('the command shows the swatch for 3 seconds, removes its attachment and opens a native color picker modal', async () => {
  const random = spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const { app, post, patch } = setup();
    const target = Math.floor(0.5 * 0x1000000);
    const running = app.handleInteraction(commandRaw(USER_A));
    await flush();

    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.DeferredChannelMessageWithSource);
    const first = patchRequest(patch);
    expect(first?.files).toHaveLength(1);
    const file = first?.files?.[0] as { name: string; data: Buffer; contentType: string };
    expect(file.name).toBe('swatch.png');
    expect(file.contentType).toBe('image/png');
    expect(file.data.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(first?.body?.attachments).toEqual([{ id: 0, filename: 'swatch.png' }]);
    expect(JSON.stringify(first?.body)).toContain('attachment://swatch.png');
    expect(JSON.stringify(first?.body)).not.toContain('#800000');
    expect(JSON.stringify(first?.body)).not.toContain(String(target));

    jest.advanceTimersByTime(COLOR_REVEAL_MS - 1);
    await flush();
    expect(patch.mock.calls).toHaveLength(1);

    jest.advanceTimersByTime(1);
    await running;
    expect(patch.mock.calls).toHaveLength(2);
    const second = patchRequest(patch);
    expect(second?.files).toBeUndefined();
    expect(second?.body?.attachments).toEqual([]);
    const [openId] = extractCustomIds(second?.body, 'colortest:open:');
    expect(openId).toBeDefined();
    expect(JSON.stringify(second?.body)).not.toContain('attachment://');
    expect(JSON.stringify(second?.body)).not.toContain('swatch.png');
    expect(JSON.stringify(second?.body)).not.toContain('#800000');
    expect(JSON.stringify(second?.body)).not.toContain(String(target));

    await app.handleInteraction(componentRaw(USER_A, openId ?? ''));
    const modal = postRequestBody(post);
    expect(modal?.type).toBe(InteractionResponseType.Modal);
    const modalData = modal?.data as { custom_id: string; components: Array<{ type: number; component?: { type: number; custom_id: string } }> };
    expect(modalData.custom_id).toBe(`colortest:submit:${openId?.split(':').at(-1)}`);
    expect(modalData.custom_id).not.toContain(String(target));
    expect(modalData.components[0]?.type).toBe(ComponentType.Label);
    expect(modalData.components[0]?.component).toMatchObject({ type: ComponentType.ColorPicker, custom_id: 'color' });
  } finally {
    random.mockRestore();
  }
});

test('the picker can reopen after closing without submission until the original round expires', async () => {
  const random = spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const { app, post, patch } = setup();
    const openId = await startRound(app, patch);

    await app.handleInteraction(componentRaw(USER_A, openId));
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.Modal);
    await app.handleInteraction(componentRaw(USER_A, openId));
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.Modal);

    jest.advanceTimersByTime(COLOR_ROUND_TTL_MS - 1);
    await app.handleInteraction(componentRaw(USER_A, openId));
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.Modal);

    jest.advanceTimersByTime(2);
    await flush();
    await app.handleInteraction(componentRaw(USER_A, openId));
    const expired = postRequestBody(post);
    expect(expired?.type).toBe(InteractionResponseType.ChannelMessageWithSource);
    expect((expired?.data?.flags as number) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(String(expired?.data?.content)).toContain('만료');
  } finally {
    random.mockRestore();
  }
});

test('the picker opens in the selected user language when the open button skips the database read', async () => {
  selectedLanguage = 'en_US';
  const random = spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const { app, post, patch } = setup();
    const openId = await startRound(app, patch);

    await app.handleInteraction(componentRaw(USER_A, openId));
    const modal = postRequestBody(post);
    expect(modal?.type).toBe(InteractionResponseType.Modal);
    expect((modal?.data as { title?: string } | undefined)?.title).toBe('Color Test');
  } finally {
    random.mockRestore();
  }
});

test('one valid submit defers the update before saving, shows both colors and rejects repeated or concurrent submits', async () => {
  const random = spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const target = Math.floor(0.5 * 0x1000000);
    const guess = 0x800001;
    const score = colorScore(target, guess);
    let resolveSave!: () => void;
    let calls = 0;
    saveScoreImpl = (_userId, value) => {
      calls++;
      return new Promise((resolve) => {
        resolveSave = () => resolve(Math.max(value, 900));
      });
    };
    const { app, post, patch } = setup();
    const openId = await startRound(app, patch);
    const roundId = openId.slice('colortest:open:'.length);
    const modalId = `colortest:submit:${roundId}`;
    await app.handleInteraction(componentRaw(USER_A, openId));

    const submitting = app.handleInteraction(colorModalRaw(USER_A, modalId, guess));
    await flush();
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.DeferredMessageUpdate);
    expect(calls).toBe(1);
    expect(patch.mock.calls).toHaveLength(2);

    const postCount = post.mock.calls.length;
    await app.handleInteraction(colorModalRaw(USER_A, modalId, guess));
    const concurrent = postRequestBody(post);
    expect(post.mock.calls).toHaveLength(postCount + 1);
    expect(concurrent?.type).toBe(InteractionResponseType.ChannelMessageWithSource);
    expect(String(concurrent?.data?.content)).toContain('만료');
    expect(calls).toBe(1);

    resolveSave();
    await submitting;
    expect(patch.mock.calls).toHaveLength(3);
    const body = patchRequest(patch)?.body ?? {};
    const text = extractText(body).join('\n');
    expect(text).toContain('#800000');
    expect(text).toContain('#800001');
    expect(text).toContain(`${(score / 10).toFixed(1)}%`);
    expect(text).toContain(`${(Math.max(score, 900) / 10).toFixed(1)}%`);
    expect(extractAccentColors(body)).toEqual([target, guess]);
    expect(body.allowed_mentions).toEqual({ parse: [] });
    expect(extractCustomIds(body, `colortest:replay:${roundId}`)).toEqual([`colortest:replay:${roundId}`]);
    expect(extractCustomIds(body, `colortest:leaderboard:${roundId}`)).toEqual([`colortest:leaderboard:${roundId}`]);
    expect(JSON.stringify(body)).not.toContain('₩');
    expect(saveCalls()).toEqual([[USER_A, score]]);

    const afterResult = post.mock.calls.length;
    await app.handleInteraction(colorModalRaw(USER_A, modalId, guess));
    const repeated = postRequestBody(post);
    expect(post.mock.calls).toHaveLength(afterResult + 1);
    expect(repeated?.type).toBe(InteractionResponseType.ChannelMessageWithSource);
    expect((repeated?.data?.flags as number) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(String(repeated?.data?.content)).toContain('이미 종료된');
    expect(saveCalls()).toHaveLength(1);
  } finally {
    random.mockRestore();
  }
});

test('zero RGB is valid while missing or out-of-range color values fail privately and allow retry', async () => {
  const random = spyOn(Math, 'random').mockReturnValue(0);
  try {
    const { app, post, patch } = setup();
    const openId = await startRound(app, patch);
    const roundId = openId.slice('colortest:open:'.length);
    const modalId = `colortest:submit:${roundId}`;

    await app.handleInteraction(componentRaw(USER_A, openId));
    await app.handleInteraction(colorModalRaw(USER_A, modalId, null));
    const invalid = postRequestBody(post);
    expect(invalid?.type).toBe(InteractionResponseType.ChannelMessageWithSource);
    expect((invalid?.data?.flags as number) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(String(invalid?.data?.content)).toContain('올바른 색상');
    expect(saveCalls()).toHaveLength(0);

    await app.handleInteraction(colorModalRaw(USER_A, modalId, 0));
    expect(String(postRequestBody(post)?.data?.content)).toContain('만료');
    await app.handleInteraction(componentRaw(USER_A, openId));
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.Modal);
    await app.handleInteraction(colorModalRaw(USER_A, modalId, 0x1000000));
    expect(String(postRequestBody(post)?.data?.content)).toContain('올바른 색상');

    await app.handleInteraction(componentRaw(USER_A, openId));
    await app.handleInteraction(colorModalRaw(USER_A, modalId, 0));
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.DeferredMessageUpdate);
    const result = patchRequest(patch)?.body ?? {};
    const text = extractText(result).join('\n');
    expect(text).toContain('#000000');
    expect(text).toContain('100.0%');
    expect(extractAccentColors(result)).toEqual([0, 0]);
    expect(saveCalls()).toEqual([[USER_A, 1000]]);
  } finally {
    random.mockRestore();
  }
});

test('wrong-user clicks and submits, expired rounds and missing rounds fail privately', async () => {
  const random = spyOn(Math, 'random').mockReturnValue(0.25);
  try {
    const { app, post, patch } = setup();
    const openId = await startRound(app, patch);
    const roundId = openId.slice('colortest:open:'.length);
    const modalId = `colortest:submit:${roundId}`;

    await app.handleInteraction(componentRaw(USER_B, openId));
    expect((postRequestBody(post)?.data?.flags as number) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(String(postRequestBody(post)?.data?.content)).toContain('시작한 사용자');
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.ChannelMessageWithSource);

    await app.handleInteraction(componentRaw(USER_A, openId));
    await app.handleInteraction(colorModalRaw(USER_B, modalId, 0x400000));
    expect(String(postRequestBody(post)?.data?.content)).toContain('시작한 사용자');
    expect(saveCalls()).toHaveLength(0);

    await app.handleInteraction(colorModalRaw(USER_A, modalId, 0x400000));
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.DeferredMessageUpdate);
    expect(extractText(patchRequest(patch)?.body).join('\n')).toContain('#400000');

    await app.handleInteraction(componentRaw(USER_A, 'colortest:open:missing-round'));
    await app.handleInteraction(colorModalRaw(USER_A, 'colortest:submit:missing-round', 0));
    expect(String(postRequestBody(post)?.data?.content)).toContain('만료');
    expect((postRequestBody(post)?.data?.flags as number) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);

    const openExpired = await startRound(app, patch);
    jest.advanceTimersByTime(COLOR_ROUND_TTL_MS + 1);
    await flush();
    await app.handleInteraction(componentRaw(USER_A, openExpired));
    const expired = postRequestBody(post);
    expect(expired?.type).toBe(InteractionResponseType.ChannelMessageWithSource);
    expect((expired?.data?.flags as number) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(String(expired?.data?.content)).toContain('만료');
  } finally {
    random.mockRestore();
  }
});

test('a failed submit acknowledgement or score save allows a clean retry without double scoring', async () => {
  const random = spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const guess = 0x800001;
    let failSave = true;
    saveScoreImpl = async (_userId, score) => {
      if (failSave) {
        failSave = false;
        throw new Error('database unavailable');
      }
      return score;
    };
    const { app, post, patch } = setup();
    const openId = await startRound(app, patch);
    const roundId = openId.slice('colortest:open:'.length);
    const modalId = `colortest:submit:${roundId}`;
    await app.handleInteraction(componentRaw(USER_A, openId));

    post.mockRejectedValueOnce(new Error('ack failed'));
    await expect(app.handleInteraction(colorModalRaw(USER_A, modalId, guess))).rejects.toThrow('ack failed');
    expect(saveCalls()).toHaveLength(0);

    await app.handleInteraction(componentRaw(USER_A, openId));
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.Modal);
    await app.handleInteraction(colorModalRaw(USER_A, modalId, guess));
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.DeferredMessageUpdate);
    expect(extractCustomIds(patchRequest(patch)?.body, 'colortest:open:')).toEqual([openId]);

    await app.handleInteraction(componentRaw(USER_A, openId));
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.Modal);
    await app.handleInteraction(colorModalRaw(USER_A, modalId, guess));
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.DeferredMessageUpdate);
    expect(extractText(patchRequest(patch)?.body).join('\n')).toContain(`#${guess.toString(16)}`);
    expect(saveCalls()).toHaveLength(2);
  } finally {
    random.mockRestore();
  }
});

test('result state is cleaned up after its timeout and replay fails privately', async () => {
  const random = spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const { app, post, patch } = setup();
    const { roundId } = await completeRound(app, patch);
    const postCount = post.mock.calls.length;
    jest.advanceTimersByTime(COLOR_RESULT_TTL_MS + 1);
    await flush();
    await app.handleInteraction(componentRaw(USER_A, `colortest:replay:${roundId}`));
    const reply = postRequestBody(post);
    expect(post.mock.calls).toHaveLength(postCount + 1);
    expect(reply?.type).toBe(InteractionResponseType.ChannelMessageWithSource);
    expect((reply?.data?.flags as number) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(String(reply?.data?.content)).toContain('만료');
    expect(patch.mock.calls).toHaveLength(3);
  } finally {
    random.mockRestore();
  }
});

test('replay guards double clicks and keeps the old result when its acknowledgement fails', async () => {
  const random = spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const { app, post, patch } = setup();
    const { roundId } = await completeRound(app, patch);
    const replayId = `colortest:replay:${roundId}`;

    post.mockRejectedValueOnce(new Error('ack failed'));
    await expect(app.handleInteraction(componentRaw(USER_A, replayId))).rejects.toThrow('ack failed');
    expect(patch.mock.calls).toHaveLength(3);

    let resolveAck!: () => void;
    const ack = new Promise<void>((resolve) => {
      resolveAck = resolve;
    });
    post.mockReturnValueOnce(ack as never);
    const replaying = app.handleInteraction(componentRaw(USER_A, replayId));
    await flush();
    expect(postRequestBody(post)?.type).toBe(InteractionResponseType.DeferredMessageUpdate);

    const postCount = post.mock.calls.length;
    await app.handleInteraction(componentRaw(USER_A, replayId));
    const blocked = postRequestBody(post);
    expect(post.mock.calls).toHaveLength(postCount + 1);
    expect(blocked?.type).toBe(InteractionResponseType.ChannelMessageWithSource);
    expect((blocked?.data?.flags as number) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(String(blocked?.data?.content)).toContain('만료');

    resolveAck();
    await flush();
    expect(patch.mock.calls).toHaveLength(4);
    expect(patchRequest(patch)?.files).toHaveLength(1);
    jest.advanceTimersByTime(COLOR_REVEAL_MS - 1);
    await flush();
    expect(patch.mock.calls).toHaveLength(4);
    jest.advanceTimersByTime(1);
    await replaying;
    expect(patch.mock.calls).toHaveLength(5);
    const [nextOpenId] = extractCustomIds(patchRequest(patch)?.body, 'colortest:open:');
    expect(nextOpenId).toBeDefined();
    expect(nextOpenId).not.toBe(`colortest:open:${roundId}`);

    await app.handleInteraction(componentRaw(USER_B, replayId));
    expect(String(postRequestBody(post)?.data?.content)).toContain('만료');
    await app.handleInteraction(componentRaw(USER_A, replayId));
    expect(String(postRequestBody(post)?.data?.content)).toContain('만료');
  } finally {
    random.mockRestore();
  }
});

test('the slash leaderboard choice shows ten ranked users with ties and allowed mentions disabled', async () => {
  const entries = [
    { id: '1', score: 963 },
    { id: '2', score: 963 },
    { id: '3', score: 850 },
    { id: '4', score: 800 },
    { id: '5', score: 700 },
    { id: '6', score: 600 },
    { id: '7', score: 500 },
    { id: '8', score: 400 },
    { id: '9', score: 300 },
    { id: '10', score: 200 }
  ];
  topScoresImpl = async () => entries;
  const { app, post, patch } = setup();
  await app.handleInteraction(commandRaw(USER_A, [{ name: 'action', type: ApplicationCommandOptionType.String, value: 'leaderboard' }]));
  expect(postRequestBody(post)?.type).toBe(InteractionResponseType.DeferredChannelMessageWithSource);
  const body = patchRequest(patch)?.body ?? {};
  const text = extractText(body).join('\n');
  expect(text).toContain('**1.** <@1> - 96.3%');
  expect(text).toContain('**1.** <@2> - 96.3%');
  expect(text).toContain('**3.** <@3> - 85.0%');
  expect(text).toContain('**10.** <@10> - 20.0%');
  expect(body.allowed_mentions).toEqual({ parse: [] });
  expect(JSON.stringify(body)).not.toContain('₩');
});

test('the leaderboard button defers privately before querying and rejects wrong users', async () => {
  let resolveTop!: (entries: { id: string; score: number }[]) => void;
  let topCalls = 0;
  topScoresImpl = () => {
    topCalls++;
    return new Promise((resolve) => {
      resolveTop = resolve;
    });
  };
  const random = spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const { app, post, patch } = setup();
    const { roundId } = await completeRound(app, patch);

    await app.handleInteraction(componentRaw(USER_B, `colortest:leaderboard:${roundId}`));
    const wrong = postRequestBody(post);
    expect(topCalls).toBe(0);
    expect((wrong?.data?.flags as number) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(String(wrong?.data?.content)).toContain('시작한 사용자');

    const postCount = post.mock.calls.length;
    const clicking = app.handleInteraction(componentRaw(USER_A, `colortest:leaderboard:${roundId}`));
    await flush();
    expect(topCalls).toBe(1);
    expect(post.mock.calls).toHaveLength(postCount + 1);
    const deferred = postRequestBody(post);
    expect(deferred?.type).toBe(InteractionResponseType.DeferredChannelMessageWithSource);
    expect((deferred?.data?.flags as number) & MessageFlags.Ephemeral).toBe(MessageFlags.Ephemeral);
    expect(patch.mock.calls).toHaveLength(3);

    resolveTop([{ id: USER_A, score: 963 }]);
    await clicking;
    expect(patch.mock.calls).toHaveLength(4);
    const data = patchRequest(patch)?.body ?? {};
    expect((data.flags as number) & MessageFlags.IsComponentsV2).toBe(MessageFlags.IsComponentsV2);
    const text = extractText(data).join('\n');
    expect(text).toContain(`<@${USER_A}>`);
    expect(text).toContain('96.3%');
    expect(data.allowed_mentions).toEqual({ parse: [] });
  } finally {
    random.mockRestore();
  }
});

test('the leaderboard payload handles an empty ranking', async () => {
  const payload = await colorTestLeaderboardPayload(createTranslator('en_US'));
  expect(extractText(payload).join('\n')).toContain('No scores yet.');
  expect(payload.allowed_mentions).toEqual({ parse: [] });
});

test('ModalContext preserves text fields and numeric color picker values including zero', () => {
  const app = createColorApp();
  const raw = modalRaw(USER_A, 'appeal:submit', [
    {
      type: ComponentType.Label,
      id: 1,
      component: { type: ComponentType.TextInput, id: 2, custom_id: 'reason', value: 'hello' }
    },
    {
      type: ComponentType.Label,
      id: 3,
      component: { type: ComponentType.ColorPicker, id: 4, custom_id: 'color', value: 0 }
    },
    {
      type: ComponentType.Label,
      id: 5,
      component: { type: ComponentType.ColorPicker, id: 6, custom_id: 'empty', value: null }
    }
  ]) as unknown as APIModalSubmitInteraction;
  const ctx = new ModalContext(app, raw);
  expect(ctx.fields.get('reason')).toBe('hello');
  expect(ctx.colors.get('color')).toBe(0);
  expect(ctx.colors.has('empty')).toBe(false);
});
